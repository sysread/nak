// Rules-capture work unit. After a conversation has been idle for 24
// hours, mine it for the user's standing preferences and corrections,
// and land each usable one as a PENDING candidate rule for the user's
// drawer approval. The chat model's live capture path (the `rules`
// tool, venice/tools/rules.ts) stays the first-class capture; this
// worker is the belt-and-suspenders pass over conversations the model
// never captured from (feedback report 401c6821).
//
// Single driver: runRulesCaptureSweepTick, called by the venice
// function's /rules-capture-sweep route, which pg_cron hits hourly at
// minute 21 (schema.sql, nak_trigger_rules_capture_sweep). All
// eligibility - 24h wall-clock idle, the >=2-user-message floor, the
// not-mined cursor, the rulesCaptureEnabled toggle, oldest-first
// order - lives in the claim_next_thread_for_rules_capture RPC; this
// module only mines what the claim hands it.
//
// Trust model: the worker never ACTIVATES a candidate directly -
// candidates insert with status='pending' and land in the judging
// worker's queue (agents/rules_judgment.ts). The one autonomous
// status change it makes is the D3 re-mint promote: a dedup hit on a
// PENDING row is a second independent earning of the same preference,
// so the branch promotes it (unpinned and uncontradicted only - the
// miner must not override the judge). The dedup is the SHARED bar
// (RULES_NEAR_DUP_COSINE via rules_nearest_by_statement): a candidate
// whose situation matches an existing rule - active, pending, or
// declined - is skipped, which is also what makes a declined verdict
// permanent.
//
// Normalization: the prompt demands written rule-statement style -
// correct spelling, capitalization, punctuation, never the user's
// typos - because candidates are rules Nak reads every turn, not
// transcript quotes (D2).
//
// Failure posture (the digest/wiki-records shape): a failed pass
// (bad JSON, truncated completion, embed or transport error) reports
// through record_rules_capture_failure_or_skip, which releases the
// claim for a fast retry below the cap; at the cap it advances the
// cursor and stamps a skip marker so a persistently-failing thread
// can neither pin the queue nor hot-loop. Partial passes are safe:
// candidates that already inserted dedup-hit on the retry, so only
// the failed candidate is re-attempted.

import type { SupabaseClient } from '@supabase/supabase-js';
import { createEdgeLogger } from '../../_shared/edge-log.ts';
import { readVeniceKey } from '../tools/_venice_key.ts';
import {
  completeJsonObjectWithMeta,
  completeOverThreadSlice,
} from './_curation_helpers.ts';
import { loadThreadSliceUpTo } from './_agent_tools.ts';
import { localEmbed } from '../../_shared/local-embed.ts';
import { padEmbeddingForStorage } from '../../_shared/backfill.ts';
import {
  MAX_RULE_STATEMENT_CHARS,
  MAX_RULE_SITUATION_CHARS,
  MAX_RULE_RATIONALE_CHARS,
  MAX_RULE_CHANGELOG_MESSAGE_CHARS,
  RULES_NEAR_DUP_COSINE,
} from '../../_shared/rules-limits.ts';
import { RULES_CAPTURE_MODEL } from '../../_shared/agent-models.ts';
import { ATTEMPT_BUDGET } from './rules_judgment.ts';

// Claim TTL. One pass is one fetch plus one completion - minutes - so
// the digest's ten minutes of headroom covers a slow completion
// without letting a crashed run block the thread for long.
const RULES_CAPTURE_CLAIM_TTL_SECONDS = 600;

// Threads processed per tick. Each is one Venice completion; the
// hourly cadence drains a longer backlog across ticks (the digest's
// scale).
const DEFAULT_SWEEP_MAX_THREADS = 2;

// Consecutive failures on one thread before the failure RPC advances
// the cursor and stamps the skip marker. Matches the wiki-records
// caller's retry budget.
const MAX_FAILURES_PER_THREAD = 3;

// Output budget. The reply is a few hundred tokens of JSON, but on a
// reasoning model max_completion_tokens pays for the thinking pass
// too, and thinking burn scales with the INPUT (a whole settled
// conversation) - a budget sized to the output shape dies with
// finish_reason='length' on exactly the longest threads (see
// CLAUDE.md, Venice sub-completions on reasoning models). The
// fail-closed length check below is the guard for the runaway case.
const RULES_CAPTURE_MAX_TOKENS = 65536;

// Hard cap on candidates one pass may insert, whatever the model
// returns - the prompt asks for at most three, and the validator
// enforces it so a chatty reply cannot flood the drawer.
export const MAX_CANDIDATES_PER_PASS = 3;

interface MinedCandidate {
  statement: string;
  situation: string;
  rationale: string | null;
}

export interface RulesCaptureSweepOptions {
  /** Threads to process this invocation; defaults to DEFAULT_SWEEP_MAX_THREADS. */
  maxThreads?: number;
  /** Test seam: the completion call. Defaults to completeJsonObjectWithMeta. */
  complete?: CompleteFn;
  /**
   * Test seam: the candidate embed. Defaults to localEmbed - which
   * pins a module-level Supabase.ai session on first call, so tests
   * that inject this seam must NEVER let the real one run (the
   * rules_tool.test.ts file owns that global fake; a second install
   * here would race it).
   */
  embed?: (input: string) => Promise<number[]>;
}

type CompleteFn = (opts: {
  apiKey: string;
  model: string;
  messages: Array<{ role: string; content: string }>;
  maxTokens: number;
  reasoningEffort: 'low';
}) => Promise<{ content: string; finishReason: string | null }>;

/** Per-tick counters returned to the /rules-capture-sweep caller. */
export interface RulesCaptureSweepSummary {
  claimed: number;
  /** Threads that completed a pass and advanced their cursor. */
  processed: number;
  /** Threads whose pass found nothing usable (cursor still advanced). */
  empty: number;
  /** Candidates inserted as pending rows. */
  candidates: number;
  /** Candidates skipped by the dedup (a matching rule already exists). */
  dedupSkipped: number;
  /** Pending matches promoted by the re-mint (the D3 branch). */
  promoted: number;
  claimLost: number;
  /** Failures released for a retry (below the cap). */
  released: number;
  /** Threads skipped with a marker after hitting the failure cap. */
  skipped: number;
  errors: number;
}

// The extraction instruction. The WINDOWING contract lives in
// completeOverThreadSlice (complete-turn trim to a token budget with
// reactive halving - Venice 400s on overflow rather than truncating);
// this prompt only states the JOB and the reply shape. Normalization
// is explicit: candidates are written rules Nak will read every turn,
// never transcript quotes - the user's typos do not propagate.
const MINING_INSTRUCTION = `You are mining a settled conversation for the user's STANDING preferences about how the AI assistant should treat them - tone, length, format, what to include or avoid, how to address them. The conversation is over; extract what generalizes beyond it.

Reply with a single JSON object, nothing else:
{"candidates": [
  {"statement": "<the rule, imperative, one line>",
   "situation": "<where it applies, phrased as the user would re-state it>",
   "rationale": "<the specific exchange that earned it>"}
]}

Rules:
- At most 3 candidates. Fewer is normal; an empty list is a fine answer.
- Only generalizable conduct. A one-off stylistic ask ("make this one shorter") is NOT a candidate; a preference the user stated as standing, a correction of how the assistant behaved, or the same steer given twice IS.
- Written rules, not quotes: correct spelling, capitalization, and punctuation throughout. Never copy the user's typos or transcription artifacts.
- "statement" is imperative and behavior-shaped ("lead with the diff when I ask for code").
- "situation" is the match surface: phrase it as the user would re-state it ("when I ask for code").
- "rationale" names the concrete exchange that earned the candidate. Drop any candidate you cannot ground in a specific exchange.
- Facts about the user's life, and how a task is executed, are NOT conduct - leave them out.`;

/**
 * Parse and clamp the model's JSON reply. Throws on any shape
 * violation - the caller treats a throw as "leave the claim to its
 * TTL and retry next tick" rather than persisting garbage.
 */
export function parseMiningReply(raw: string): MinedCandidate[] {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('mining reply is not an object');
  }
  const rawList = Array.isArray(parsed.candidates) ? parsed.candidates : [];
  const out: MinedCandidate[] = [];
  for (const item of rawList as Array<Record<string, unknown>>) {
    if (typeof item !== 'object' || item === null) continue;
    const statement = typeof item.statement === 'string' ? item.statement.trim() : '';
    const situation = typeof item.situation === 'string' ? item.situation.trim() : '';
    const rationale = typeof item.rationale === 'string' ? item.rationale.trim() : '';
    if (statement.length === 0 || situation.length === 0) continue;
    out.push({
      statement: statement.slice(0, MAX_RULE_STATEMENT_CHARS),
      situation: situation.slice(0, MAX_RULE_SITUATION_CHARS),
      rationale: rationale.length > 0 ? rationale.slice(0, MAX_RULE_RATIONALE_CHARS) : null,
    });
    if (out.length >= MAX_CANDIDATES_PER_PASS) break;
  }
  return out;
}

/**
 * One cron tick: claim up to maxThreads eligible threads and mine
 * each. NON-throwing by contract - per-thread failures route through
 * the failure RPC and the loop moves on; an infrastructure failure
 * (claim RPC down) stops the tick.
 */
export async function runRulesCaptureSweepTick(
  adminClient: SupabaseClient,
  opts: RulesCaptureSweepOptions = {},
): Promise<RulesCaptureSweepSummary> {
  const maxThreads = opts.maxThreads ?? DEFAULT_SWEEP_MAX_THREADS;
  const summary: RulesCaptureSweepSummary = {
    claimed: 0,
    processed: 0,
    empty: 0,
    candidates: 0,
    dedupSkipped: 0,
    promoted: 0,
    claimLost: 0,
    released: 0,
    skipped: 0,
    errors: 0,
  };

  for (let i = 0; i < maxThreads; i += 1) {
    const holderId = crypto.randomUUID();
    const { data: claimRows, error: claimErr } = await adminClient.rpc(
      'claim_next_thread_for_rules_capture',
      { p_holder_id: holderId, p_ttl_seconds: RULES_CAPTURE_CLAIM_TTL_SECONDS },
    );
    if (claimErr) {
      console.error(`[rules-capture] claim failed: ${claimErr.message}`);
      summary.errors += 1;
      break;
    }
    const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
    if (!claim || typeof claim.thread_id !== 'string') break; // queue empty

    summary.claimed += 1;
    const threadId = claim.thread_id as string;
    const userId = claim.user_id as string;
    const terminalMsgId = claim.terminal_msg_id as string;
    const title = typeof claim.title === 'string' ? claim.title : '';
    // The changelog message assembles "Mined from conversation: "<title>"
    // - pending review"; slice the title so the assembled line fits the
    // changelog's char_length check (the tool paths slice for the same
    // reason).
    const titleTag = title ? `"${title.slice(0, 150)}"` : '[untitled]';
    const log = createEdgeLogger(userId, 'rules-capture');

    try {
      log.info(`mining thread ${threadId} @ msg ${terminalMsgId} ${titleTag}`);

      // The full resolved transcript up to the claimed terminal message
      // (thread_transcript handles fork ancestry; rows arrive in
      // transcript order).
      const slice = await loadThreadSliceUpTo(adminClient, threadId, terminalMsgId);
      if (slice.length === 0) {
        // Nothing readable left (messages deleted since the claim).
        // Advance the cursor so the thread stops being re-claimed.
        const marked = await adminClient.rpc(
          'mark_thread_rules_capture_processed_if_claimed',
          { p_thread_id: threadId, p_holder_id: holderId, p_msg_id: terminalMsgId, p_user_id: userId },
        );
        if (marked.error) throw new Error(marked.error.message);
        if (marked.data === true) summary.empty += 1;
        else summary.claimLost += 1;
        continue;
      }

      const apiKey = await readVeniceKey(adminClient);
      if (!apiKey) throw new Error('no Venice key configured (app_config unseeded)');

      const complete = opts.complete ?? completeJsonObjectWithMeta;
      const { result: miningRun } = await completeOverThreadSlice(
        slice,
        MINING_INSTRUCTION,
        // The send wrapper: fail closed on a truncated completion rather
        // than parsing whatever half-JSON survived. A plain throw
        // propagates through completeOverThreadSlice (only context-length
        // errors halve the budget), which is the digest's fail-closed
        // contract.
        async (messages) => {
          const meta = await complete({
            apiKey,
            model: RULES_CAPTURE_MODEL,
            messages,
            maxTokens: RULES_CAPTURE_MAX_TOKENS,
            reasoningEffort: 'low',
          });
          if (meta.finishReason === 'length') {
            throw new Error('mining completion truncated (finish_reason=length)');
          }
          return meta;
        },
      );
      const { content, finishReason } = miningRun;

      const candidates = parseMiningReply(content);

      if (candidates.length === 0) {
        // The empty-slice rule: a no-op run advances the cursor so the
        // thread is not re-mined every tick.
        const marked = await adminClient.rpc(
          'mark_thread_rules_capture_processed_if_claimed',
          { p_thread_id: threadId, p_holder_id: holderId, p_msg_id: terminalMsgId, p_user_id: userId },
        );
        if (marked.error) throw new Error(marked.error.message);
        if (marked.data === true) summary.empty += 1;
        else summary.claimLost += 1;
        log.info(`mined nothing usable from ${titleTag}`);
        continue;
      }

      // Per-candidate gate: the SHARED dedup (chat save's bar). A hit
      // skips the candidate - the rule already exists, in any status;
      // matching a DECLINED row is what makes a reject verdict
      // permanent. The check-then-insert race (a live chat save landing
      // between check and insert) is accepted - the drawer's reject
      // absorbs it (docs/dev/plans/rules-capture-plan.md, D3).
      let inserted = 0;
      let dedupSkipped = 0;
      const embed = opts.embed ?? localEmbed;
      for (const candidate of candidates) {
        const rawEmbedding = await embed(candidate.situation);
        if (!rawEmbedding || rawEmbedding.length === 0) {
          // No embedding = no dedup check, and the worker never inserts
          // an unchecked candidate: a silent skip would lose it forever
          // (the cursor is about to advance) while inserting-unchecked
          // would mint twins the dedup cannot see. Treat it as a thread
          // failure - the retry re-mines, and the failure cap abandons
          // a persistently-unembeddable candidate.
          throw new Error('candidate embed returned empty vector');
        }
        const padded = padEmbeddingForStorage(rawEmbedding);
        const { data: nearRows, error: nearErr } = await adminClient.rpc(
          'rules_nearest_by_statement',
          { p_query_embedding: padded, p_user_id: userId },
        );
        if (nearErr) throw new Error(`dedup lookup failed: ${nearErr.message}`);
        const rows = (nearRows ?? []) as Array<{ id: string; cosine: number }>;
        if (rows.length > 0 && rows[0].cosine >= RULES_NEAR_DUP_COSINE) {
          // A hit on a PENDING row is a second independent earning of
          // the same preference - promote it (D3). Active, declined,
          // pinned, or contradicted matches skip exactly as before.
          const promotedNow = await promotePendingDedupHit(
            adminClient,
            userId,
            rows[0].id,
            titleTag,
          );
          if (promotedNow) summary.promoted += 1;
          else dedupSkipped += 1;
          continue;
        }

        const { data: rule, error: insertErr } = await adminClient
          .from('rules')
          .insert({
            user_id: userId,
            statement: candidate.statement,
            situation: candidate.situation,
            rationale: candidate.rationale,
            status: 'pending',
            last_author: 'assistant',
          })
          .select('id, statement')
          .single();
        if (insertErr) throw new Error(`candidate insert failed: ${insertErr.message}`);
        inserted += 1;

        // Best-effort changelog row (the tool paths' contract): the
        // candidate already landed, so a failed audit insert is logged,
        // never re-thrown.
        try {
          const { error: changeErr } = await adminClient
            .from('rules_changelog')
            .insert({
              user_id: userId,
              rule_id: (rule as Record<string, unknown>).id,
              kind: 'create',
              statement_at_change: candidate.statement,
              message: `Mined from conversation: ${titleTag} - pending review`.slice(
                0,
                MAX_RULE_CHANGELOG_MESSAGE_CHARS,
              ),
              // A create has nothing before it - known-empty, not
              // unknown (the memory/wiki size-delta contract).
              chars_before: 0,
              chars_after: candidate.statement.length,
            });
          if (changeErr) throw new Error(changeErr.message);
        } catch (err) {
          console.warn(`rules-capture changelog insert failed:`, err);
        }
      }

      const marked = await adminClient.rpc(
        'mark_thread_rules_capture_processed_if_claimed',
        { p_thread_id: threadId, p_holder_id: holderId, p_msg_id: terminalMsgId, p_user_id: userId },
      );
      if (marked.error) throw new Error(marked.error.message);
      if (marked.data !== true) {
        log.debug(`claim lost while marking ${titleTag} - another run took over`);
        summary.claimLost += 1;
        continue;
      }
      summary.processed += 1;
      summary.candidates += inserted;
      summary.dedupSkipped += dedupSkipped;
      log.info(
        `mined ${inserted} candidate(s) from ${titleTag}` +
          (dedupSkipped > 0 ? ` (${dedupSkipped} dedup-skipped)` : ''),
      );
    } catch (err) {
      const failureMsg = err instanceof Error ? err.message : String(err);
      try {
        const failed = await adminClient.rpc('record_rules_capture_failure_or_skip', {
          p_thread_id: threadId,
          p_holder_id: holderId,
          p_msg_id: terminalMsgId,
          p_max_failures: MAX_FAILURES_PER_THREAD,
          p_reason: failureMsg,
          p_user_id: userId,
        });
        if (failed.error) throw new Error(failed.error.message);
        const outcome = typeof failed.data === 'string' ? failed.data : 'released';
        if (outcome === 'skipped') {
          log.warn(
            `mining thread ${titleTag} failed: ${failureMsg} ` +
              '(reached failure cap; cursor advanced to unblock the queue)',
          );
          summary.skipped += 1;
        } else if (outcome === 'claim-lost') {
          log.debug(
            `mining thread ${titleTag} failed: ${failureMsg} ` +
              '(claim already gone; another run will retry)',
          );
          summary.claimLost += 1;
        } else {
          log.warn(
            `mining thread ${titleTag} failed: ${failureMsg} (claim released; retried next tick)`,
          );
          summary.released += 1;
        }
      } catch (rpcErr) {
        // Bookkeeping failed on top of the original error. The claim
        // TTL still releases the row, so progress continues on the
        // slower fallback path; surface both for correlation.
        log.warn(
          `mining thread ${titleTag} failed: ${failureMsg} ` +
            `(failure RPC also threw: ${rpcErr instanceof Error ? rpcErr.message : String(rpcErr)})`,
        );
        summary.errors += 1;
      }
    } finally {
      await log.flush();
    }
  }
  return summary;
}

/**
 * The D3 re-mint promote: the dedup hit a PENDING rule. Two settled
 * conversations each passed the mining grounding bar for the same
 * preference, so the candidate activates (the chat-save promote's
 * trust semantics, with mining replacing the live statement as the
 * corroborating evidence). The judge's own gate requires zero
 * contradictions and an unspent budget - a re-mint arriving after a
 * pin or a contradicted fold carries no new exculpatory evidence, so
 * the miner must not override the judge. Returns whether the promote
 * landed; everything else reads as a plain dedup skip.
 */
async function promotePendingDedupHit(
  adminClient: SupabaseClient,
  userId: string,
  ruleId: string,
  titleTag: string,
): Promise<boolean> {
  const { data, error } = await adminClient
    .from('rules')
    .select('id, status, judged_attempts, contradicted_count, statement')
    .eq('id', ruleId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`dedup match read failed: ${error.message}`);
  const row = data as {
    id: string;
    status: string;
    judged_attempts: number;
    contradicted_count: number;
    statement: string;
  } | null;
  if (
    !row ||
    row.status !== 'pending' ||
    row.judged_attempts >= ATTEMPT_BUDGET ||
    row.contradicted_count !== 0
  ) {
    return false;
  }
  // The UPDATE re-guards on status='pending': a human verdict landing
  // between the read and the write outranks the re-mint (the drawer's
  // decline absorbs the race).
  const { data: promoted, error: upErr } = await adminClient
    .from('rules')
    .update({ status: 'active' })
    .eq('id', ruleId)
    .eq('user_id', userId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (upErr) throw new Error(`candidate promote failed: ${upErr.message}`);
  if (!promoted) return false;
  // Best-effort changelog row (the insert path's contract): the
  // promote already landed, so a failed audit insert is logged, never
  // re-thrown.
  try {
    const { error: changeErr } = await adminClient.from('rules_changelog').insert({
      user_id: userId,
      rule_id: ruleId,
      kind: 'update',
      statement_at_change: row.statement,
      message: `Auto-promoted: re-mined from ${titleTag}`.slice(
        0,
        MAX_RULE_CHANGELOG_MESSAGE_CHARS,
      ),
      // A promotion changes service status, not text: the candidate's
      // length stamps both sides (known size, zero delta).
      chars_before: row.statement.length,
      chars_after: row.statement.length,
    });
    if (changeErr) throw new Error(changeErr.message);
  } catch (err) {
    console.warn(`rules-capture promote changelog insert failed:`, err);
  }
  return true;
}
