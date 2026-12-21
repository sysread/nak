// Rules judgment worker - the autonomous triage of pending candidates.
//
// The capture worker mints pending candidates and the human drawer
// reviews them; in practice the drawer never reviews (the pile grows
// forever and skews the centering mean). This worker gives rules the
// samskara lifecycle shape: for each eligible pending rule it
// retrieves the historical exchanges that would have fired it (the
// evidence-backfill's retrieval, pointed at rules), judges each
// exchange in its OWN completion (never batched - separate
// completions minimize cross-conversation pollution), and folds the
// verdicts through rules_apply_judgment - which ACTIVATEs on grounded
// evidence, hard-DELETEs on contradiction, and PINs anything thinner.
// Pinned rows are collected by the never-evidenced reaper after the
// 30-day grace. See docs/dev/plans/rules-autonomous-promotion-plan.md
// for the full contract.
//
// Trust model: the machine's verdicts are evidence-weighted and
// retractable (a promoted rule is drawer-declinable; a deleted one can
// re-mine); the human's are permanent. The fold's status/author guards
// make any human write landing mid-judgment void the machine's verdict.
//
// Single driver: runRulesJudgmentTick, called by the venice function's
// rules sweep AFTER the capture tick (one cron entry, two work units -
// the reap cron's packed-statement precedent). The judgment queue
// exists independent of new mining, so the tick drains whether or not
// capture found work (plan D9).

import type { SupabaseClient } from '@supabase/supabase-js';
import { createEdgeLogger } from '../../_shared/edge-log.ts';
import { readVeniceKey } from '../tools/_venice_key.ts';
import { completeJsonObjectWithMeta } from './_curation_helpers.ts';
import { messageToVenice, type StoredMessage, type VeniceWireMessage } from './_recall_helpers.ts';
import { EVALUATION_MODEL } from '../../_shared/agent-models.ts';
import { exchangeSliceBounds } from './samskara_backfill.ts';

// Verdicts needed to ACTIVATE. Two grounded exchanges with zero
// contradictions - deliberately stricter than samskara's >= 1 floor
// because rules are directive (binding per-turn instructions) while
// samskaras are hedged inner voice; a wrong rule is a stronger live
// behavior change than a wrong hunch.
export const MIN_GROUNDED = 2;

// Exchanges judged per rule before the gate runs (the pin). The fold
// RPC's gate (>= 8), this constant, and the claim RPC's p_budget
// default MUST stay identical - tests/rules-judgment-schema.test.ts
// pins the parity.
export const ATTEMPT_BUDGET = 8;

// Rules judged per hourly tick. Drains ~96/day against the measured
// ~55/day mining rate - the confirmed ~a-week pace for clearing the
// December pile (plan D4). Knobs beyond this are the pile's size
// divided by spare capacity; never add a backlog special case.
export const CLAIMS_PER_TICK = 4;

// A rule younger than this is never claimable: the human drawer gets
// a two-day first crack before the machine disposes the candidate,
// and unsettled history judges as noise (the samskara donor's <48h
// exclusion). MUST stay identical to the claim RPC's interval literal
// and the retrieval/pool-state age gates - parity-pinned.
export const MIN_AGE_HOURS = 48;

// Must outlive one claim's worst case (8 judge completions); a
// concurrent tick can never claim a row mid-batch, and a crashed run
// releases the row within this window.
const CLAIM_TTL_SECONDS = 900;

// Centered-cosine floor for candidate retrieval (rules-centering
// register - the fire path's). LOW on purpose: this is a noise gate,
// not a relevance bar - selection is top-k by rank (the donor's
// CANDIDATE_FLOOR).
export const CANDIDATE_FLOOR = 0.05;

// Per-completion budget. Single-rule verdict over a ~3-exchange
// slice: the verdict JSON is tiny, but max_completion_tokens covers
// the reasoning pass too, so this leaves reasoning headroom over the
// input (the CLAUDE.md sub-completion rule). reasoningEffort 'low'
// below is the other half of that clamp.
const MAX_TOKENS = 2048;

export type RuleVerdict = 'grounded' | 'contradicted' | 'not-engaged';

// No provenance disclosure (the donor's rule): whether the rule is
// pending, mined, or machine-judged is context the judge does not
// need - a provenance hint risks a leniency or harshness anchor.
const JUDGE_SYSTEM_PROMPT = [
  'You evaluate standing conduct rules - how an AI assistant should',
  'treat its user - against one of their past conversations. Each rule',
  'pairs a behavior with the situation it applies to. For the rule',
  'given, decide how THIS conversation bears on it, using only',
  'evidence visible in the transcript. Be skeptical: when the',
  'conversation does not clearly test the rule, say so rather than',
  'guessing.',
].join('\n');

export const JUDGE_FRAMING =
  'Below is a standing rule about how the AI assistant should treat the user. Judge how the conversation above bears on it, using only evidence visible in the transcript.';

/**
 * The judge's user turn: the rule plus the skeptical two-step
 * contract (engagement gate, then evidence). Rules' own verdict scale
 * - grounding of a conduct rule, not samskara's "did the prediction
 * hold" - so this is deliberately NOT the shared buildVerdictRequest.
 */
export function buildJudgmentRequest(rule: { statement: string; situation: string }): string {
  return [
    JUDGE_FRAMING,
    '',
    `RULE: ${rule.statement}`,
    `SITUATION: ${rule.situation}`,
    '',
    'Judge in two steps.',
    '',
    'STEP 1 - engagement: does the situation the rule is about actually',
    'come up in this conversation? Matching vocabulary or general topic',
    'is not enough - the situation itself must have arisen. If it did',
    'not, the verdict is "not-engaged" and you are done. DEFAULT to',
    '"not-engaged" when you are unsure whether the situation genuinely',
    'arose.',
    '',
    'STEP 2 - evidence, ONLY for a conversation whose situation arose:',
    '- "grounded": the transcript shows a SPECIFIC moment of the user',
    '  expressing, enforcing, or relying on this preference - something',
    '  you could quote or point to. Mere consistency is NOT grounding:',
    '  ask "would this transcript look any different if the rule were',
    '  false?" If nothing would change, the rule was not really tested.',
    '- "contradicted": the user explicitly steers OPPOSITE to the rule',
    '  (a correction or instruction against the rule\'s behavior).',
    '- "not-engaged": the situation arose but the transcript shows',
    '  neither pointable grounding nor contradiction. Once you have',
    '  decided the situation arose, do NOT fall back to "not-engaged" -',
    '  pick one of the three verdicts.',
    '',
    'Reply with a single JSON object, nothing else:',
    '{"verdict": "grounded" | "contradicted" | "not-engaged"}',
  ].join('\n');
}

/**
 * Parse the judge's reply. Fail-closed: anything that is not exactly
 * one of the three verdicts (bad JSON, an array, a foreign verdict
 * word from samskara's scale, a truncation) parses as null - the
 * exchange is skipped rather than judged from a guess.
 */
export function parseRuleVerdict(raw: string): RuleVerdict | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const verdict = (parsed as Record<string, unknown>).verdict;
  if (verdict === 'grounded' || verdict === 'contradicted' || verdict === 'not-engaged') {
    return verdict;
  }
  return null;
}

type JudgeCompleteFn = (opts: {
  apiKey: string;
  model: string;
  messages: Array<{ role: string; content: string }>;
  maxTokens: number;
  reasoningEffort: 'low';
}) => Promise<{ content: string; finishReason: string | null }>;

export interface RulesJudgmentOptions {
  /** Test seam: the judge completion. Defaults to completeJsonObjectWithMeta. */
  complete?: JudgeCompleteFn;
}

export interface RulesJudgmentSweepSummary {
  claimed: number;
  /** Exchanges judged this tick. */
  judged: number;
  activated: number;
  deleted: number;
  pinned: number;
  /** Folds that landed without the gate firing (budget not yet spent). */
  folded: number;
  /** Wait-releases on embedding lag (no attempts advanced). */
  waited: number;
  /** Folds the row's state voided (a human write landed mid-judgment). */
  voided: number;
  /** Rows collected by the never-evidenced reaper. */
  reaped: number;
  errors: number;
}

export async function runRulesJudgmentTick(
  adminClient: SupabaseClient,
  opts: RulesJudgmentOptions = {},
): Promise<RulesJudgmentSweepSummary> {
  const summary: RulesJudgmentSweepSummary = {
    claimed: 0,
    judged: 0,
    activated: 0,
    deleted: 0,
    pinned: 0,
    folded: 0,
    waited: 0,
    voided: 0,
    reaped: 0,
    errors: 0,
  };

  for (let i = 0; i < CLAIMS_PER_TICK; i += 1) {
    try {
      const progressed = await tickOneRule(adminClient, opts, summary);
      if (!progressed) break; // queue empty (or transient claim miss)
    } catch (err) {
      // One rule's failure must not burn the tick: log and stop the
      // loop; the claim TTL releases the row for the next hour.
      console.error(
        '[rules-judgment] claim tick failed:',
        err instanceof Error ? err.message : String(err),
      );
      summary.errors += 1;
      break;
    }
  }

  // The never-evidenced reaper: one service-role pass after the
  // claim loop, every tick (the plan's same-tick ride-along). Runs
  // even when the claim loop broke early - the reaper is
  // independent, and the pile it collects never shrinks on its own.
  try {
    const { data, error } = await adminClient.rpc('rules_reap_never_evidenced');
    if (error) throw new Error(error.message);
    summary.reaped = typeof data === 'number' ? data : 0;
    if (summary.reaped > 0) {
      console.info(`[rules-judgment] reaped ${summary.reaped} never-evidenced pending rule(s)`);
    }
  } catch (err) {
    console.error(
      '[rules-judgment] reaper pass failed:',
      err instanceof Error ? err.message : String(err),
    );
  }

  if (summary.claimed > 0 || summary.judged > 0 || summary.reaped > 0) {
    console.info(
      `[rules-judgment] tick done: claimed=${summary.claimed} judged=${summary.judged} ` +
        `activated=${summary.activated} deleted=${summary.deleted} pinned=${summary.pinned} ` +
        `waited=${summary.waited} voided=${summary.voided} reaped=${summary.reaped}`,
    );
  }
  return summary;
}

// Process one claimed rule. Returns false when the queue was empty
// (the caller stops the loop); true when a claim was picked up and
// driven to its disposition.
async function tickOneRule(
  adminClient: SupabaseClient,
  opts: RulesJudgmentOptions,
  summary: RulesJudgmentSweepSummary,
): Promise<boolean> {
  const holderId = crypto.randomUUID();
  const { data: claimRows, error: claimErr } = await adminClient.rpc(
    'rules_claim_next_pending_judgment',
    { p_holder_id: holderId, p_ttl_seconds: CLAIM_TTL_SECONDS, p_budget: ATTEMPT_BUDGET },
  );
  if (claimErr) {
    console.error(`[rules-judgment] claim rpc failed: ${claimErr.message}`);
    return false;
  }
  const row = (Array.isArray(claimRows) ? claimRows[0] : claimRows) as {
    id: string;
    user_id: string;
    statement: string;
    situation: string;
    rationale: string | null;
    judged_attempts: number;
  } | null;
  if (!row) return false;
  summary.claimed += 1;
  const log = createEdgeLogger(row.user_id, 'rules-judgment');
  log.debug(`claimed pending rule ${row.id} for judgment (attempts ${row.judged_attempts})`);

  const apiKey = await readVeniceKey(adminClient);
  if (!apiKey) throw new Error('no Venice key configured (app_config unseeded)');

  const requested = Math.max(ATTEMPT_BUDGET - row.judged_attempts, 1);
  const { data: candData, error: candErr } = await adminClient.rpc('rules_judgment_candidates', {
    p_rule_id: row.id,
    p_k: requested,
    p_user_id: row.user_id,
    p_floor: CANDIDATE_FLOOR,
  });
  if (candErr) throw new Error(`candidates rpc failed: ${candErr.message}`);
  const candidates = (candData ?? []) as {
    thread_id: string;
    user_message_id: string;
    assistant_message_id: string;
    cosine: number;
  }[];

  // Empty fetch: the candidates RPC cannot distinguish the states, so
  // ask the pool-state RPC (the donor's discriminator, rules' own
  // dispositions - nothing here auto-activates: empty history is not
  // promotion evidence).
  if (candidates.length === 0) {
    const { data: poolData, error: poolErr } = await adminClient.rpc(
      'rules_judgment_pool_state',
      { p_user_id: row.user_id },
    );
    if (poolErr) throw new Error(`pool state rpc failed: ${poolErr.message}`);
    const pool = (Array.isArray(poolData) ? poolData[0] : poolData) as {
      rounds_total: number;
      rounds_embedded: number;
    };
    if ((pool?.rounds_total ?? 0) > 0 && (pool?.rounds_embedded ?? 0) === 0) {
      // Embedding lag: judging-age rounds exist but the embed
      // backfill has not drained them yet. The pool re-opens as they
      // drain - WAIT this tick (release without folding; pinning
      // here would strand rules minted into a still-draining
      // corpus). Release the claim pair explicitly: a stamp left to
      // age out reads as a stuck worker for the rest of the hour.
      const { error: waitErr } = await adminClient
        .from('rules')
        .update({ judgment_claim_holder: null, judgment_claim_expires: null })
        .eq('id', row.id)
        .eq('judgment_claim_holder', holderId);
      if (waitErr) throw new Error(`wait release failed: ${waitErr.message}`);
      summary.waited += 1;
      log.debug(`judgment: rule ${row.id} waits on embedding drain`);
      return true;
    }
    // True exhaustion: no judging-age rounds at all, or embedded ones
    // all below the floor. Fold with the exhausted flag - the RPC's
    // gate pins (never activates), and the 30-day reaper collects.
    const outcome = await fold(adminClient, row.id, holderId, 0, 0, 0, true);
    countOutcome(outcome, summary);
    log.debug(`judgment: rule ${row.id} pool exhausted (pinned)`);
    return true;
  }

  // Judge each candidate in its own completion. No ledger: a Venice
  // error or truncated completion on one candidate skips that
  // exchange (unjudged - attempts do not advance for it) and
  // continues with the rest. A crash before the fold loses the pass's
  // verdicts and the retry re-judges (a few wasted completions, no
  // double-count possible - the fold either lands once or never).
  let grounded = 0;
  let contradicted = 0;
  let notEngaged = 0;
  for (const cand of candidates) {
    const slice = await loadExchangeSlice(adminClient, cand.thread_id, cand.user_message_id);
    if (!slice) continue; // message deleted since retrieval; skip
    const verdict = await judgeExchange(apiKey, opts, row, slice);
    if (!verdict) continue;
    if (verdict === 'grounded') grounded += 1;
    else if (verdict === 'contradicted') contradicted += 1;
    else notEngaged += 1;
  }
  summary.judged += grounded + contradicted + notEngaged;
  log.info(
    `judged rule ${row.id}: grounded=${grounded} contradicted=${contradicted} not-engaged=${notEngaged}`,
  );

  const outcome = await fold(
    adminClient,
    row.id,
    holderId,
    grounded,
    contradicted,
    notEngaged,
    candidates.length < requested,
  );
  countOutcome(outcome, summary);
  return true;
}

// The fold: one atomic RPC that releases the claim, adds the counts,
// and - when the gate fires - activates, deletes, or pins. The gate
// lives HERE (in the SQL), so the worker only counts its outcome.
async function fold(
  adminClient: SupabaseClient,
  ruleId: string,
  holderId: string,
  grounded: number,
  contradicted: number,
  notEngaged: number,
  exhausted: boolean,
): Promise<string> {
  const { data, error } = await adminClient.rpc('rules_apply_judgment', {
    p_rule_id: ruleId,
    p_holder_id: holderId,
    p_grounded: grounded,
    p_contradicted: contradicted,
    p_not_engaged: notEngaged,
    p_pool_exhausted: exhausted,
  });
  if (error) throw new Error(`fold rpc failed: ${error.message}`);
  return typeof data === 'string' ? data : 'void';
}

function countOutcome(outcome: string, summary: RulesJudgmentSweepSummary): void {
  if (outcome === 'activated') summary.activated += 1;
  else if (outcome === 'deleted') summary.deleted += 1;
  else if (outcome === 'pinned') summary.pinned += 1;
  else if (outcome === 'folded') summary.folded += 1;
  else summary.voided += 1; // 'void': a human write landed mid-judgment
}

// The exchange slice: the target round's user message + assistant
// reply, plus the adjacent exchange on each side for context - the
// donor's loader shape, with the calibrated boundary math shared via
// exchangeSliceBounds. Returns null when the target user message is
// gone (deleted between retrieval and fetch).
async function loadExchangeSlice(
  adminClient: SupabaseClient,
  threadId: string,
  userMessageId: string,
): Promise<StoredMessage[] | null> {
  // thread_transcript: position-ordered and fork-resolving - never
  // re-sort by created_at (position restarts per fork segment).
  const { data, error } = await adminClient
    .rpc('thread_transcript', { p_thread_id: threadId })
    .select('id, thread_id, role, content, tool_calls, tool_call_id, name');
  if (error) throw new Error(`thread transcript read failed: ${error.message}`);
  const msgs = (data ?? []) as StoredMessage[];
  const bounds = exchangeSliceBounds(msgs, userMessageId);
  if (!bounds) return null;
  return msgs.slice(bounds.start, bounds.end);
}

// One structured completion over the slice. Returns null on transport
// failure or truncation - the exchange is skipped rather than judged
// from a cut-off or failed completion.
async function judgeExchange(
  apiKey: string,
  opts: RulesJudgmentOptions,
  rule: { statement: string; situation: string },
  slice: StoredMessage[],
): Promise<RuleVerdict | null> {
  const messages: VeniceWireMessage[] = [
    { role: 'system', content: JUDGE_SYSTEM_PROMPT },
    ...slice.map(messageToVenice),
    { role: 'user', content: buildJudgmentRequest(rule) },
  ];
  try {
    const complete = opts.complete ?? completeJsonObjectWithMeta;
    const { content, finishReason } = await complete({
      apiKey,
      model: EVALUATION_MODEL,
      messages,
      maxTokens: MAX_TOKENS,
      reasoningEffort: 'low',
    });
    if (finishReason === 'length') {
      console.error('[rules-judgment] judge completion truncated (finish_reason=length)');
      return null;
    }
    return parseRuleVerdict(content);
  } catch (err) {
    console.error(
      '[rules-judgment] judge completion failed:',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

// Test-only surface: the prompt contract (no provenance disclosure)
// is pinned in supabase/functions/tests/rules_judgment.test.ts
// without a database. The pure pieces are exported directly.
export const __test = { JUDGE_SYSTEM_PROMPT };
