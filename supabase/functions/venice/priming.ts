// priming ---------------------------------------------------------------------
//
// Server-side turn-entry priming - the opening stage of
// getStreamingResponse. It runs under the same EdgeRuntime.waitUntil
// that keeps streaming alive across a browser disconnect, so "come back
// to a finished answer" holds for the whole turn rather than just the
// streaming half (the reason priming lives here rather than in the
// browser before the /stream POST).
//
// Four pipelines feed the priming chain: bias renders a system-prompt
// appendix (no per-turn UI wire event); intuition, context-recall, and
// samskara each contribute a synthetic <think> row and publish their
// PrimingEvents on the stream channel.
//
// Admin-client scoping: the orchestrator holds a service-role client
// with no auth.uid(), so every read/write here scopes by the explicit
// opts.userId rather than leaning on RLS.
import { type SupabaseClient } from '@supabase/supabase-js';
import { isBiasKey } from '../_shared/bias-catalog.ts';
import {
  type BiasSummaryRow,
  formatBiasProfileBlock,
  pickRenderable,
} from '../_shared/bias-format.ts';
import {
  formatIntentsBlock,
  pickRenderable as pickRenderableIntents,
  INTENT_RENDER_CAP,
  COMBINED_APPENDIX_CEILING,
  type IntentRenderRow,
} from '../_shared/intent-format.ts';
import { createEdgeLogger, type EdgeLogger } from '../_shared/edge-log.ts';
import {
  countUserRounds,
  evaluatePreRoundTrigger,
  type IntuitionTrigger,
  isPayloadFreshForInjection,
  type RoundCacheSnapshot,
} from '../_shared/priming-triggers.ts';
import { type BroadcastPublisher } from './broadcast.ts';
import { composeTrigger, runPivotGate } from './priming/pivot-gate.ts';
import {
  fireSamskaras,
  getCompoundSummary,
  queryFiredSamskaras,
} from './priming/samskara.ts';
import {
  formatPrimingThinks,
  formatRefinementFireThink,
  SAMSKARA_COMPOUND_THINK_MARKER,
  SAMSKARA_FIRE_THINK_MARKER,
} from './priming/samskara-format.ts';
import {
  type IntuitionPayload,
  buildIntuitionThinkMessage,
  coerceIntuitionPayload,
} from './priming/intuition-payload.ts';
import { runIntuitionPipeline } from './priming/intuition.ts';
import { fireRules, type FiredRules } from './priming/rules.ts';
import { localEmbed } from '../_shared/local-embed.ts';
import {
  type ContextRecallPayload,
  buildContextRecallThinkMessage,
  coerceContextRecallPayload,
} from './priming/context-recall-payload.ts';
import { runContextRecallPipeline } from './priming/context-recall.ts';

// The shared pregame window: every fired pipeline (the samskara
// bundle, intuition, context recall) races ONE deadline instant,
// captured when the window opens in runThinkChain (right after
// trigger evaluation). A timed-out pipeline keeps running DETACHED;
// intuition and recall persist their payload for the next turn (see
// the late-persist registration in runThinkChain - samskara has no
// payload to persist, its fire's cohort recording is detached
// already), and this turn falls back to the cached payload if fresh,
// else to the generic pulse below. Injectable
// per-call so tests do not burn real clock.
export const PRIME_WINDOW_MS = 12000;

// The refinement turn's doubt-keyed samskara probe keeps its own
// bound: the refinement short-circuits past the shared window (no
// intuition / recall / gate run there), and a slow probe must not
// delay a user-triggered streaming turn's first token. A timed-out
// probe keeps running detached; its result is simply not spliced.
const SAMSKARA_PRIMING_TIMEOUT_MS = 1500;

// The fallback pulse's synthesis line - the phrasing shape the
// pipeline's own synthesis always produces ("i need to ..."). Used
// when the pipeline cannot deliver inside the deadline (or fails) and
// no fresh cache exists: the turn still gets an intuition think block,
// but a content-free one that cannot steer the model wrong. Never
// persisted, never published as a payload event (see the splice-time
// guards below).
const FALLBACK_SYNTHESIS =
  'i need to focus on clear writing and what i know about the user.';

// Minimal structural shape of a wire message the priming step mutates.
// Matches getStreamingResponse's local VeniceMessage without importing
// its private interface.
interface PrimingMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
}

export interface BiasPrimingOpts {
  adminClient: SupabaseClient;
  userId: string;
  threadId: string;
  /** Mutated in place: the bias block is appended to the row-0 system
   *  message when present. */
  history: PrimingMessage[];
  log: EdgeLogger;
}

/**
 * Read the user's cached bias aggregates, render the "observed
 * cognitive patterns" block, append it to the baseline system prompt,
 * and fire the two best-effort bias-sweep writes (active-set snapshot
 * and new-user-message clear).
 *
 * Swallow contract: bias plumbing never throws and never fails a turn.
 * A read failure or cold-start cache leaves the system prompt
 * unchanged.
 */
export async function applyBiasPriming(opts: BiasPrimingOpts): Promise<void> {
  const { adminClient, userId, threadId, history, log } = opts;

  let rows: BiasSummaryRow[];
  try {
    rows = await readBiasSummary(adminClient, userId);
  } catch (err) {
    log.debug('bias priming: summary read failed', err);
    rows = [];
  }

  const block = formatBiasProfileBlock(rows);
  // activeBiases is the set that actually rendered (post tier filter,
  // post render cap) - the same rule the formatter applies internally,
  // lifted out here so the snapshot write below records exactly what
  // landed in the prompt. Empty when nothing cleared soft.
  const activeBiases = pickRenderable(rows).map((r) => r.bias);

  if (block && block.length > 0) {
    // Bias rides at the end of the baseline system prompt (row 0),
    // joined with the same blank-line separator buildSystemPrompt uses,
    // so the wire bytes match what the browser used to bake in. The
    // trailing metadata system row is a SEPARATE message at the tail of
    // history; the bias block must not land there.
    const systemRow = history[0];
    if (systemRow && systemRow.role === 'system') {
      const base = systemRow.content ?? '';
      systemRow.content = base.length > 0 ? `${base}\n\n${block}` : block;
    } else {
      // Defensive: the browser always ships a role:system message
      // first. If that ever changes, skip injection rather than
      // corrupt an unexpected row - the turn proceeds unprimed.
      log.debug('bias priming: no leading system row; skipped injection');
    }
  }

  // Snapshot the active set so the bias sweep's reactor pass knows
  // which biases the user's messages this turn could have been
  // reacting to. Empty array is a valid write ("no compensation
  // active"). Detached + swallowed - never blocks or fails the turn.
  void snapshotBiasActiveBiases(adminClient, threadId, userId, activeBiases).catch(
    (err) => log.debug('bias priming: snapshot failed', err),
  );

  // Each turn is one new user message on this thread; clear the sweep's
  // processed state so a previously-analyzed thread gets re-observed
  // against the fresh conversation. No-op when never processed.
  // Detached + swallowed.
  void clearBiasThread(adminClient, threadId, userId).catch((err) =>
    log.debug('bias priming: clear thread failed', err),
  );
}

export interface IntentPrimingOpts {
  adminClient: SupabaseClient;
  userId: string;
  threadId: string;
  /** Mutated in place: the intents block is appended to the row-0
   *  system message AFTER the bias block. */
  history: PrimingMessage[];
  log: EdgeLogger;
}

/**
 * Gated on the per-user intents toggle (off by default). When enabled,
 * read the active intents, render the "Working intentions" block under
 * a bias-aware combined cap, and append it to the row-0 system message
 * AFTER the bias block - so the block's precedence note ("any
 * compensation guidance above") resolves correctly. Also snapshot the
 * rendered intent ids into threads.intent_active_at_turn for the
 * employment-classification half of evaluation (not yet built).
 *
 * MUST run sequenced after applyBiasPriming: both mutate the row-0
 * system message, so running them concurrently would race and lose one
 * block. runServerPriming chains them in one closure for this reason.
 *
 * Swallow contract: never throws, never fails a turn. Toggle off,
 * cold-start, or any read failure leaves the prompt unchanged.
 */
export async function applyIntentPriming(opts: IntentPrimingOpts): Promise<void> {
  const { adminClient, userId, threadId, history, log } = opts;

  // Toggle gate: a missing or false flag is a hard no-op - no intents
  // read, no injection, no snapshot.
  let enabled = false;
  try {
    const { data } = await adminClient
      .from('profiles')
      .select('settings')
      .eq('user_id', userId)
      .maybeSingle();
    enabled =
      (data?.settings as { intentsEnabled?: unknown } | null)?.intentsEnabled === true;
  } catch (err) {
    log.debug('intent priming: settings read failed', err);
  }
  if (!enabled) return;

  let rows: Array<{ id: string; statement: string }>;
  try {
    const { data, error } = await adminClient
      .from('intents')
      .select('id, statement')
      .eq('user_id', userId)
      .eq('status', 'active')
      .order('last_minted_at', { ascending: false });
    if (error) throw new Error(error.message);
    rows = (data ?? []) as Array<{ id: string; statement: string }>;
  } catch (err) {
    log.debug('intent priming: active intents read failed', err);
    return;
  }
  if (rows.length === 0) return;

  // Bias-aware combined cap: the bias appendix and this block share one
  // ceiling so two features cannot together crowd the instruction
  // surface. Count what bias actually rendered (cheap cached read) and
  // give intents the remainder, capped at their own ceiling.
  let biasRendered = 0;
  try {
    biasRendered = pickRenderable(await readBiasSummary(adminClient, userId)).length;
  } catch (err) {
    log.debug('intent priming: bias-count read failed; assuming 0', err);
  }
  const cap = Math.min(INTENT_RENDER_CAP, COMBINED_APPENDIX_CEILING - biasRendered);

  const renderRows: IntentRenderRow[] = rows.map((r) => ({
    statement: r.statement,
    status: 'active',
  }));
  const picked = pickRenderableIntents(renderRows, cap);
  // The rendered set is the first picked.length rows in the order the
  // renderer kept (active-filter is a no-op here - all are active - and
  // the cap is a head slice), so map those ids back for the snapshot.
  const renderedIds = rows.slice(0, picked.length).map((r) => r.id);

  const block = formatIntentsBlock(renderRows, { cap });
  if (block && block.length > 0) {
    const systemRow = history[0];
    if (systemRow && systemRow.role === 'system') {
      const base = systemRow.content ?? '';
      systemRow.content = base.length > 0 ? `${base}\n\n${block}` : block;
    } else {
      log.debug('intent priming: no leading system row; skipped injection');
    }
  }

  // Snapshot which intents were live in the prompt this turn. Empty is a
  // valid write ("none rendered"). Detached + swallowed - never blocks
  // or fails the turn.
  void snapshotIntentActive(adminClient, threadId, userId, renderedIds).catch((err) =>
    log.debug('intent priming: snapshot failed', err),
  );
}

async function snapshotIntentActive(
  adminClient: SupabaseClient,
  threadId: string,
  userId: string,
  intentIds: string[],
): Promise<void> {
  await adminClient
    .from('threads')
    .update({ intent_active_at_turn: intentIds })
    .eq('id', threadId)
    .eq('user_id', userId);
}

/**
 * Read every cached aggregate for the user from bias_summary, scoped
 * by explicit user_id (admin client has no auth.uid()). Unknown-key
 * rows are dropped - a key not in the catalog means the catalog was
 * edited but the cache is stale; safer to skip than to render an entry
 * whose guidance we cannot resolve.
 */
async function readBiasSummary(
  adminClient: SupabaseClient,
  userId: string,
): Promise<BiasSummaryRow[]> {
  const { data, error } = await adminClient
    .from('bias_summary')
    .select(
      'bias, effective_n, posterior_alpha, posterior_beta, posterior_mean, ci_lower, feedback_score, tier, computed_at',
    )
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
  const raw = (data ?? []) as Array<{
    bias: string;
    effective_n: number;
    posterior_alpha: number;
    posterior_beta: number;
    posterior_mean: number;
    ci_lower: number;
    feedback_score: number | null;
    tier: 'elided' | 'soft' | 'strong';
    computed_at: string;
  }>;
  const rows: BiasSummaryRow[] = [];
  for (const r of raw) {
    if (!isBiasKey(r.bias)) continue;
    rows.push({
      bias: r.bias,
      effectiveN: r.effective_n,
      posteriorAlpha: r.posterior_alpha,
      posteriorBeta: r.posterior_beta,
      posteriorMean: r.posterior_mean,
      ciLower: r.ci_lower,
      // feedback_score was added in v2; pre-v2 rows return null which
      // we treat as the neutral 0.
      feedbackScore: r.feedback_score ?? 0,
      tier: r.tier,
      computedAt: r.computed_at,
    });
  }
  return rows;
}

/**
 * Persist the rendered bias keys into threads.bias_active_at_turn,
 * scoped by user_id (admin client).
 */
async function snapshotBiasActiveBiases(
  adminClient: SupabaseClient,
  threadId: string,
  userId: string,
  biases: readonly string[],
): Promise<void> {
  const { error } = await adminClient
    .from('threads')
    .update({ bias_active_at_turn: Array.from(biases) })
    .eq('id', threadId)
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
}

/**
 * Clear the sweep's processed state for a thread on a new user
 * message. Passes p_user_id because the admin client has no auth.uid()
 * for the RPC's internal ownership scoping.
 */
async function clearBiasThread(
  adminClient: SupabaseClient,
  threadId: string,
  userId: string,
): Promise<void> {
  const { error } = await adminClient.rpc('bias_clear_thread', {
    p_thread_id: threadId,
    p_user_id: userId,
  });
  if (error) throw new Error(error.message);
}

// --- The <think>-chain priming stage ----------------------------------------
//
// Ports src/lib/chat/preturn-priming.ts: the samskara compound+fire
// bundle (raced against a timeout), plus the intuition and
// context-recall pipelines (each gated by the shared trigger
// evaluator), spliced as a synthetic <think> chain onto the history
// baton in the contracted order. Each pipeline's liveness + payload
// refresh is published over the stream channel so the browser drives
// the same spinner + modal feedback the local callbacks used to.

/** Turn-entry priming inputs forwarded from the /stream request body. */
export interface PrimingInputs {
  intuitionModelId?: string;
  /**
   * Model id for the perception stage only - the one stage that reads
   * the entire transcript. Falls back to `intuitionModelId` when
   * absent. See ChatLoopOptions.intuitionPerceptionModelId for the
   * full rationale.
   */
  intuitionPerceptionModelId?: string;
  intuitionMood?: { band: number; column: 'confident' | 'tentative' } | null;
  contextRecallEnabled?: boolean;
  /**
   * The active chat model profile's context window (tokens), passed by
   * the browser - the model registry lives browser-side and is
   * unimportable from the served runtime. Drives the context-recall
   * dedup's re-report threshold (attention distance); absent falls
   * back to a conservative default that fails toward re-exposure.
   */
  recallContextWindowTokens?: number;
  /**
   * Skip the STANDARD priming stage (bias appendix + the whole
   * `<think>` chain). Set by the second-thoughts refinement turn: it is
   * the model reconsidering its own answer, not a new user round, so
   * re-running the user-round-keyed priming would double-fire the
   * samskara situational cohort and bury the refinement's own `<think>`
   * doubt. The refinement instead gets the targeted samskara probe
   * below when `refinementDoubtNote` is present. See the field docs on
   * `ChatLoopOptions.skipPriming` (src/lib/chat/types.ts).
   */
  skipPriming?: boolean;
  /**
   * The second-thoughts doubt note driving this refinement turn (the
   * reviewer's first-person twinge). When present alongside
   * `skipPriming`, the stage runs ONE targeted samskara probe - a
   * read-only cosine query keyed to the doubt + the original user text,
   * spliced as a single `<think>` block - so the full-context
   * deliberation can weigh the twinge against what the model has
   * learned about this user across threads. Read-only on purpose: no
   * cohort is recorded, so the original turn's fire stays the round's
   * only samskara bookkeeping.
   */
  refinementDoubtNote?: string;
}

/**
 * The Venice/RPC-coupled pipeline functions the orchestration calls.
 * Injectable so the orchestration's pure logic (splice order, the
 * liveness/payload event sequence, the timeout race, freshness
 * suppression) can be unit-tested with stubs, without standing up
 * Venice. Production passes DEFAULT_PRIMING_DEPS.
 */
export interface ServerPrimingDeps {
  applyBiasPriming: typeof applyBiasPriming;
  applyIntentPriming: typeof applyIntentPriming;
  getCompoundSummary: typeof getCompoundSummary;
  fireSamskaras: typeof fireSamskaras;
  fireRules: typeof fireRules;
  queryFiredSamskaras: typeof queryFiredSamskaras;
  runIntuitionPipeline: typeof runIntuitionPipeline;
  runContextRecallPipeline: typeof runContextRecallPipeline;
  runPivotGate: typeof runPivotGate;
}

const DEFAULT_PRIMING_DEPS: ServerPrimingDeps = {
  applyBiasPriming,
  applyIntentPriming,
  getCompoundSummary,
  fireSamskaras,
  fireRules,
  queryFiredSamskaras,
  runIntuitionPipeline,
  runContextRecallPipeline,
  runPivotGate,
};

export interface ServerPrimingOpts {
  adminClient: SupabaseClient;
  userId: string;
  threadId: string;
  apiKey: string;
  /** Mutated in place: bias appends to row 0, the <think> chain splices
   *  in before the trailing metadata system row. */
  history: PrimingMessage[];
  /** Publishes priming liveness + payload events on the stream channel. */
  publisher: BroadcastPublisher;
  priming?: PrimingInputs;
  signal?: AbortSignal;
  /**
   * Registers a promise with the edge runtime's waitUntil so the
   * DETACHED late-persist continuations (a pipeline that outlived the
   * pipeline deadline) survive even when the turn completes normally
   * while they are still running. The /stream handler passes the same
   * wrapper it gives the orchestrator. Omitted in tests - the default
   * keeps a reference and swallows rejection, matching local dev.
   */
  edgeWaitUntil?: (promise: Promise<unknown>) => void;
  /** Test injection for PRIME_WINDOW_MS. */
  pregameWindowMs?: number;
  /** The orchestrator's per-turn correlator, for log lines. */
  runId: string;
  /** Test-only pipeline overrides. Omitted in production. */
  deps?: ServerPrimingDeps;
}

/**
 * Run the full turn-entry priming stage: bias appendix + the <think>
 * chain (samskara, context-recall, intuition). Bias and the chain are
 * independent (bias appends to the row-0 system message; the chain
 * splices before the trailing metadata row), so they run concurrently.
 * Never throws - every pipeline swallows its own errors so a priming
 * hiccup degrades to "less context this turn," never a broken or
 * delayed turn. Three source-tagged edge loggers (samskara, intuition,
 * context-recall) plus the bias logger round-trip to the drawer; all
 * are flushed before this resolves so the waitUntil budget does not
 * cut their broadcasts off.
 */
export async function runServerPriming(opts: ServerPrimingOpts): Promise<void> {
  const { adminClient, userId, threadId, apiKey, history, publisher, signal } =
    opts;
  // The waitUntil registrar. Omitted (tests / local dev): keep a
  // reference so a rejection isn't lost, mirroring index.ts's local
  // fallback branch.
  const waitUntil =
    opts.edgeWaitUntil ??
    ((promise: Promise<unknown>) => {
      promise.catch(() => {
        /* rejections surface through the logger flush */
      });
    });
  // Refinement turns (second-thoughts "Let me ..." button) carry their
  // own `<think>` doubt and are not a new user round, so they opt out of
  // the standard stage entirely - running it would double-fire samskara
  // for the round and bury the doubt. They get the targeted
  // doubt-keyed samskara probe instead (a no-op for old clients that
  // send skipPriming without a note).
  if (opts.priming?.skipPriming) {
    await runRefinementPriming(opts);
    return;
  }
  const deps = opts.deps ?? DEFAULT_PRIMING_DEPS;
  const biasLog = createEdgeLogger(userId, 'bias');
  const intentLog = createEdgeLogger(userId, 'intent');
  const samskaraLog = createEdgeLogger(userId, 'samskara');
  const intuitionLog = createEdgeLogger(userId, 'intuition');
  const recallLog = createEdgeLogger(userId, 'context-recall');
  const rulesLog = createEdgeLogger(userId, 'rules');

  try {
    await Promise.all([
      // Bias then intents, SEQUENCED: both append to the row-0 system
      // message, so running them concurrently would race and drop a
      // block. Intents render after bias so the precedence note's
      // "guidance above" resolves. This pair runs concurrently with the
      // <think> chain, which touches a different part of history.
      (async () => {
        await deps.applyBiasPriming({ adminClient, userId, threadId, history, log: biasLog });
        await deps.applyIntentPriming({ adminClient, userId, threadId, history, log: intentLog });
      })(),
      runThinkChain({
        adminClient,
        userId,
        threadId,
        apiKey,
        history,
        publisher,
        priming: opts.priming ?? {},
        signal,
        waitUntil,
        pregameWindowMs: opts.pregameWindowMs ?? PRIME_WINDOW_MS,
        samskaraLog,
        intuitionLog,
        recallLog,
        rulesLog,
        deps,
      }),
    ]);
  } finally {
    // Flush the drawer broadcasts before the caller's waitUntil budget
    // can reclaim the isolate. allSettled inside each flush; this never
    // throws.
    await Promise.allSettled([
      biasLog.flush(),
      intentLog.flush(),
      samskaraLog.flush(),
      intuitionLog.flush(),
      recallLog.flush(),
      rulesLog.flush(),
    ]);
  }
}

/**
 * The refinement turn's priming: one read-only samskara probe keyed to
 * the doubt note plus the original user text, spliced as a single
 * `<think>` block before the trailing metadata row. This is the
 * "deliberation gets the context" half of the second-thoughts design:
 * the low-context reviewer twinged, and the full-context refinement
 * adjudicates that twinge - so it is the refinement, not the reflex,
 * that gets to see what the model has learned about this user across
 * threads. The probe records no cohort (queryFiredSamskaras, not
 * fireSamskaras): the original turn's fire remains the round's only
 * samskara bookkeeping, so fire_count, co-fire detection, and the
 * evaluation judge see one fire per user round as before.
 *
 * Same never-throws / never-delays posture as the standard stage: the
 * probe races the shared samskara timeout and any failure degrades to
 * "no probe block this turn."
 */
async function runRefinementPriming(opts: ServerPrimingOpts): Promise<void> {
  // Runtime typeof guard: the note crosses the /stream body boundary,
  // and it feeds an embed call - coerce anything non-string to absent
  // rather than serializing garbage into the query.
  const rawNote = opts.priming?.refinementDoubtNote;
  const note = typeof rawNote === 'string' ? rawNote.trim() : '';
  if (note.length === 0) return;
  const deps = opts.deps ?? DEFAULT_PRIMING_DEPS;
  const samskaraLog = createEdgeLogger(opts.userId, 'samskara');
  const rulesLog = createEdgeLogger(opts.userId, 'rules');
  try {
    const userText = extractUserText(opts.history);
    // Key the probe to doubt + question: the doubt names what feels
    // off, the user text names the topic, and predictions relevant to
    // either can bear on whether the twinge holds. The note is capped
    // defensively - reviewer notes run a sentence or two, so a huge
    // value here is a hostile body, not a real verdict.
    const queryText = [userText, note.slice(0, 2000)]
      .filter((s) => s.length > 0)
      .join('\n\n');
    // D3 on the probe path: ONE embed of the composite query serves
    // both the samskara probe and the rules fire (the rules block is a
    // standing-instruction surface and the refinement still produces
    // the user's answer - the original turn's block is not persisted,
    // so without this the refinement turn would answer unruled).
    const probeEmbed: Promise<number[] | null> = localEmbed(queryText).catch(
      () => null
    );
    void opts.publisher.publish({ type: 'priming_start', op: 'samskara' });
    const probe = deps
      .queryFiredSamskaras({
        admin: opts.adminClient,
        userId: opts.userId,
        apiKey: opts.apiKey,
        queryText,
        signal: opts.signal,
        log: samskaraLog,
        queryEmbedding: probeEmbed,
      })
      .finally(() => {
        void opts.publisher.publish({ type: 'priming_end', op: 'samskara' });
      });
    // Rules fire on the SAME probe embed. Stamping is deliberate here
    // (unlike the samskara probe's read-only contract, rules have no
    // cohort machinery to protect); the settings gate is the same
    // default-on read the standard stage uses.
    const rulesEnabled = await readRulesEnabled(opts.adminClient, opts.userId, rulesLog);
    const rulesWork: Promise<FiredRules | null> = rulesEnabled
      ? deps.fireRules({
          admin: opts.adminClient,
          userId: opts.userId,
          queryEmbedding: probeEmbed,
          log: rulesLog,
        })
      : Promise.resolve(null);
    // Same cap as the standard stage, same cleanup: the refinement is a
    // user-triggered streaming turn, so a slow probe must not delay its
    // first token. A timed-out probe keeps running detached; its result
    // is simply not spliced.
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const [fired, rulesResult] = await Promise.all([
      Promise.race([
        probe,
        new Promise<null>((resolve) => {
          timeoutHandle = setTimeout(() => resolve(null), SAMSKARA_PRIMING_TIMEOUT_MS);
        }),
      ]),
      rulesWork,
    ]);
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);

    // Rules block first, then the probe's doubt think block - both
    // insert at history.length - 1 (the trailing metadata row's
    // index), so splice order gives the same contracted arrangement as
    // the standard stage: [..., user, RULES, doubt-think, metadata].
    if (rulesResult !== null && rulesResult.body) {
      const insertAt = Math.max(0, opts.history.length - 1);
      opts.history.splice(insertAt, 0, { role: 'system', content: rulesResult.body });
      void opts.publisher.publish({ type: 'rules_fired', payload: { rules: rulesResult.rules } });
    }

    const body = formatRefinementFireThink(fired);
    if (body !== null) {
      // Before the trailing metadata system row, same as the standard
      // chain. The acted-doubt <think> rides inside the original
      // assistant row earlier in history, so the model reads doubt
      // first, then these patterns, then generates.
      const insertAt = Math.max(0, opts.history.length - 1);
      opts.history.splice(insertAt, 0, {
        role: 'assistant',
        content: `<think>\n${SAMSKARA_FIRE_THINK_MARKER}\n${body}\n</think>`,
      });
      samskaraLog.info('refinement probe: spliced', {
        fired: fired?.length ?? 0,
      });
    } else {
      samskaraLog.debug('refinement probe: nothing fired');
    }
  } finally {
    await Promise.allSettled([samskaraLog.flush(), rulesLog.flush()]);
  }
}

interface ThinkChainOpts {
  adminClient: SupabaseClient;
  userId: string;
  threadId: string;
  apiKey: string;
  history: PrimingMessage[];
  publisher: BroadcastPublisher;
  priming: PrimingInputs;
  signal?: AbortSignal;
  /** Registers detached late-persist continuations (see
   *  ServerPrimingOpts.edgeWaitUntil). */
  waitUntil: (promise: Promise<unknown>) => void;
  /** The shared pregame window, from window-open to deadline
   *  (test-injectable). */
  pregameWindowMs: number;
  samskaraLog: EdgeLogger;
  intuitionLog: EdgeLogger;
  recallLog: EdgeLogger;
  rulesLog: EdgeLogger;
  deps: ServerPrimingDeps;
}

/**
 * The rulesEnabled settings gate - DEFAULT-ON, so `!== false`. Not the
 * intents comparator's `=== true`: that suits intents' default-off
 * toggle and would read every existing profile (no key set) as off. A
 * failed read fires (fail-open to the default-on posture).
 */
async function readRulesEnabled(
  adminClient: SupabaseClient,
  userId: string,
  log: EdgeLogger
): Promise<boolean> {
  try {
    const { data } = await adminClient
      .from('profiles')
      .select('settings')
      .eq('user_id', userId)
      .maybeSingle();
    return (
      (data?.settings as { rulesEnabled?: unknown } | null)?.rulesEnabled !==
      false
    );
  } catch (err) {
    log.debug('rules: settings read failed; firing', err);
    return true;
  }
}

async function runThinkChain(opts: ThinkChainOpts): Promise<void> {
  const {
    adminClient,
    userId,
    threadId,
    apiKey,
    history,
    publisher,
    priming,
    signal,
    waitUntil,
    pregameWindowMs,
    samskaraLog,
    intuitionLog,
    recallLog,
    rulesLog,
    deps,
  } = opts;

  const userText = extractUserText(history);
  const currentUserRound = countUserRounds(history);
  // The D3 shared-embed hoist: ONE localEmbed call per turn, started
  // the instant this stage begins, shared by the samskara fire and the
  // rules fire (both match against the same user text). A failure
  // resolves null - both fires handle that as "no block this turn".
  const userEmbedPromise: Promise<number[] | null> = localEmbed(userText).catch(
    () => null
  );
  // One wall-clock snapshot shared by both pipelines' staleness fuse and
  // the injection guard, so "should we refresh" and "is the cache fresh
  // enough to inject" judge against the same instant.
  const nowMs = Date.now();
  const mood = priming.intuitionMood ?? null;
  const intuitionModelId = priming.intuitionModelId;
  const intuitionPerceptionModelId = priming.intuitionPerceptionModelId ?? intuitionModelId;
  const contextRecallEnabled = priming.contextRecallEnabled ?? false;

  let { intuition: intuitionCache, contextRecall: contextRecallCache } =
    await readThreadCaches(adminClient, userId, threadId, recallLog);

  // The deterministic trigger evaluation, hoisted ABOVE the samskara
  // race. It is pure, so evaluating before the race is
  // behavior-identical - and hoisted, the pivot gate (started with the
  // samskara fire, below) knows whether its verdict is consumable
  // before spending its call. Per-cache computed_at_round, so the same
  // turn can refresh one pipeline and debounce the other.
  const intuitionTrigger: IntuitionTrigger | null = intuitionModelId
    ? evaluatePreRoundTrigger({ cache: intuitionCache, round: currentUserRound, mood, nowMs })
    : null;
  const recallTrigger: IntuitionTrigger | null = contextRecallEnabled
    ? evaluatePreRoundTrigger({ cache: contextRecallCache, round: currentUserRound, mood, nowMs })
    : null;

  // The pivot gate (see pivot-gate.ts): one decision-model call that
  // can fire a refresh ahead of the fuses ('pivot') or veto a
  // round-fuse 'stale' verdict. Started HERE - the instant the shared
  // pregame window opens - so its PRIME_GATE_TIMEOUT_MS cap is spent
  // inside the window, never added to it. Skipped entirely when no
  // enabled pipeline's verdict is consumable:
  // cold/mood refresh unconditionally, a wall-clock-stale cache cannot
  // be vetoed, a debounced or absent cache has nothing to judge, and
  // with both pipelines disabled no refresh can happen at all
  // (plan D2b).
  const gateEligible = (
    verdict: IntuitionTrigger | null,
    cache: RoundCacheSnapshot | null
  ): boolean =>
    (verdict === null &&
      cache !== null &&
      cache.computed_at_round < currentUserRound) ||
    (verdict === 'stale' &&
      cache !== null &&
      isPayloadFreshForInjection(cache, nowMs));
  const gateEligibleForIntuition =
    intuitionModelId && gateEligible(intuitionTrigger, intuitionCache);
  const gateEligibleForRecall =
    contextRecallEnabled && gateEligible(recallTrigger, contextRecallCache);
  const gatePromise =
    gateEligibleForIntuition || gateEligibleForRecall
      ? deps.runPivotGate({
          apiKey,
          userText,
          intuitionCache,
          recallCache: contextRecallCache,
          round: currentUserRound,
          mood,
          nowMs,
          signal,
          log: intuitionLog,
        })
      : null;

  // The shared pregame window opens HERE - the instant the gate and
  // the samskara bundle start. Every pipeline's race budget is the
  // time remaining to this one deadline instant, so a pipeline that
  // starts later (after the gate settles) gets the remainder, not a
  // fresh window.
  const deadlineAt = Date.now() + pregameWindowMs;

  // Samskara priming bundle: compound summary (always-on across turns)
  // + situational fire (top-k for THIS user text). Raced against the
  // shared pregame window like every other pipeline - it has no
  // trigger or gate dependency, so it starts the instant the window
  // opens. The fire's start/end liveness brackets the underlying fire
  // promise (not the raced one), so the spinner end fires when the
  // fire actually settles - which may be after the race resolved with
  // null; the detached fire still records its cohort under the
  // orchestrator's waitUntil. Mirrors preturn-priming's
  // trackSubconscious('samskara').
  const trackSamskara = <T>(work: Promise<T>): Promise<T> => {
    void publisher.publish({ type: 'priming_start', op: 'samskara' });
    return work.finally(() => {
      void publisher.publish({ type: 'priming_end', op: 'samskara' });
    });
  };
  const samskaraWork = (async () => {
    const [compoundSummary, fire] = await Promise.all([
      deps.getCompoundSummary(adminClient, userId, samskaraLog),
      trackSamskara(
        deps.fireSamskaras({
          admin: adminClient,
          userId,
          apiKey,
          threadId,
          userRound: currentUserRound,
          userText,
          signal,
          log: samskaraLog,
          queryEmbedding: userEmbedPromise,
        }),
      ),
    ]);
    return formatPrimingThinks({ compoundSummary, fire });
  })();
  // No await here - the raced samskara promise joins the pipelines'
  // races below, so the bundle runs in tandem with the gate and both
  // pipelines instead of serializing ahead of them.
  const samskaraRace = racePipeline(
    samskaraWork,
    deadlineAt - Date.now(),
    waitUntil,
    samskaraLog,
    'samskara',
  );

  // Rules arm: the shared-embed promise (D3), settings-gated. The
  // toggle is DEFAULT-ON, so the gate reads `!== false` - deliberately
  // NOT the intents comparator's `=== true`, which suits intents'
  // default-off toggle and would read every existing profile (no key
  // set) as off. A failed settings read fires (fail-open to the
  // default-on posture).
  const rulesWork = (async (): Promise<FiredRules | null> => {
    if (!(await readRulesEnabled(adminClient, userId, rulesLog))) return null;
    return deps.fireRules({
      admin: adminClient,
      userId,
      queryEmbedding: userEmbedPromise,
      log: rulesLog,
    });
  })();
  const rulesRace = racePipeline(
    rulesWork,
    deadlineAt - Date.now(),
    waitUntil,
    rulesLog,
    'rules',
  );

  // Consume the gate (capped - PRIME_GATE_TIMEOUT_MS from the instant
  // the window opened, so this await spends the gate's cap inside the
  // shared window, never past it) and compose each pipeline's final
  // trigger. A null
  // gate answer (timeout/transport/malformed) fails open: the
  // deterministic verdict stands untouched.
  const gatePivot = gatePromise ? await gatePromise : null;
  if (gatePromise) {
    intuitionLog.info('pivot gate consumed', { pivot: gatePivot });
  }
  const intuitionFinalTrigger = gatePromise
    ? composeTrigger({
        verdict: intuitionTrigger,
        cache: intuitionCache,
        round: currentUserRound,
        nowMs,
        gatePivot,
      })
    : intuitionTrigger;
  const recallFinalTrigger = gatePromise
    ? composeTrigger({
        verdict: recallTrigger,
        cache: contextRecallCache,
        round: currentUserRound,
        nowMs,
        gatePivot,
      })
    : recallTrigger;
  if (gatePivot !== null) {
    if (intuitionFinalTrigger !== intuitionTrigger) {
      intuitionLog.info('pivot gate: intuition trigger recomputed', {
        deterministic: intuitionTrigger,
        final: intuitionFinalTrigger,
        pivot: gatePivot,
      });
    }
    if (recallFinalTrigger !== recallTrigger) {
      recallLog.info('pivot gate: recall trigger recomputed', {
        deterministic: recallTrigger,
        final: recallFinalTrigger,
        pivot: gatePivot,
      });
    }
  }

  // Subconscious-priming pipelines. Each is gated by its feature
  // switch and its COMPOSED trigger (deterministic verdict composed
  // with the pivot gate, above). The onWillRun-equivalent liveness
  // publish fires only when a pipeline commits to running, so a
  // no-trigger turn never flashes a spinner. Each is raced against
  // the SHARED window instant, so a slow recall cannot mask an
  // intuition payload that finished in time (and vice versa); the
  // stage's wall-clock stays bounded by the one window.
  const intuitionWork = (async (): Promise<IntuitionPayload | null> => {
    if (!intuitionModelId || !intuitionFinalTrigger) return null;
    void publisher.publish({ type: 'priming_start', op: 'intuition' });
    try {
      return await deps.runIntuitionPipeline({
        admin: adminClient,
        userId,
        apiKey,
        threadId,
        modelId: intuitionModelId,
        perceptionModelId: intuitionPerceptionModelId,
        history,
        round: currentUserRound,
        mood,
        nowMs,
        trigger: intuitionFinalTrigger,
        signal,
        log: intuitionLog,
      });
    } catch (err) {
      intuitionLog.debug('intuition pipeline failed', err);
      return null;
    } finally {
      void publisher.publish({ type: 'priming_end', op: 'intuition' });
    }
  })();
  const recallWork = (async (): Promise<ContextRecallPayload | null> => {
    if (!contextRecallEnabled || !recallFinalTrigger) return null;
    void publisher.publish({ type: 'priming_start', op: 'recall' });
    try {
      return await deps.runContextRecallPipeline({
        admin: adminClient,
        userId,
        threadId,
        history,
        round: currentUserRound,
        mood,
        nowMs,
        trigger: recallFinalTrigger,
        contextWindowTokens: priming.recallContextWindowTokens,
        signal,
        log: recallLog,
      });
    } catch (err) {
      recallLog.debug('context-recall pipeline failed', err);
      return null;
    } finally {
      void publisher.publish({ type: 'priming_end', op: 'recall' });
    }
  })();

  const [samskaraRaced, freshIntuition, freshRecall, rulesRaced] =
    await Promise.all([
      samskaraRace,
      racePipeline(
        intuitionWork,
        deadlineAt - Date.now(),
        waitUntil,
        intuitionLog,
        'intuition',
        (payload) =>
          persistLatePayload({
            adminClient,
            userId,
            threadId,
            column: 'intuition_payload',
            eventName: 'intuition_payload',
            payload,
            readLog: intuitionLog,
            publisher,
          }),
      ),
      racePipeline(
        recallWork,
        deadlineAt - Date.now(),
        waitUntil,
        recallLog,
        'context-recall',
        (payload) =>
          persistLatePayload({
            adminClient,
            userId,
            threadId,
            column: 'context_recall_payload',
            eventName: 'context_recall_payload',
            payload,
            readLog: recallLog,
            publisher,
          }),
      ),
      rulesRace,
    ]);
  // A window loser resolved null; the splice guards below read the
  // bundle's fields directly, so coalesce to the timeout shape.
  const samskaraThinks = samskaraRaced ?? { compound: null, fire: null };

  // Persist the fresh payloads before publishing their refresh events -
  // same ordering preturn-priming enforced: a realtime echo that arrives
  // between the patch and the write must see the persisted payload, not
  // a transient null.
  if (freshIntuition) {
    intuitionCache = freshIntuition;
    await persistThreadCache(adminClient, userId, threadId, 'intuition_payload', freshIntuition, intuitionLog);
  }
  if (freshRecall) {
    contextRecallCache = freshRecall;
    await persistThreadCache(adminClient, userId, threadId, 'context_recall_payload', freshRecall, recallLog);
  }
  if (freshIntuition) {
    void publisher.publish({ type: 'intuition_payload', payload: freshIntuition });
  }
  if (freshRecall) {
    void publisher.publish({ type: 'context_recall_payload', payload: freshRecall });
  }

  // Rules block spliced FIRST: both this splice and the think chain's
  // target history.length - 1 (the trailing metadata system row's
  // index), so splicing rules first yields the contracted wire order
  // [..., user, RULES, thinks..., metadata] - the think chain keeps its
  // documented "closest to the generation point" position.
  if (rulesRaced !== null && rulesRaced.body) {
    const insertAt = Math.max(0, history.length - 1);
    history.splice(insertAt, 0, { role: 'system', content: rulesRaced.body });
    void publisher.publish({ type: 'rules_fired', payload: { rules: rulesRaced.rules } });
  }

  // Splice the synthetic <think> chain in the contracted order (broadest
  // to most turn-specific): context-recall, samskara compound, samskara
  // fire, intuition. The injection guard suppresses a payload older than
  // the staleness fuse even as a <think> block - a stale prime steers
  // the model wrong, worse than no prime. Insert before the trailing
  // metadata system row (the last element); an empty chain is a no-op.
  const thinks: PrimingMessage[] = [];
  if (contextRecallCache && isPayloadFreshForInjection(contextRecallCache, nowMs)) {
    const msg = buildContextRecallThinkMessage(contextRecallCache);
    if (msg !== null) thinks.push(msg);
  }
  if (samskaraThinks.compound !== null) {
    thinks.push({
      role: 'assistant',
      content: `<think>\n${SAMSKARA_COMPOUND_THINK_MARKER}\n${samskaraThinks.compound}\n</think>`,
    });
  }
  if (samskaraThinks.fire !== null) {
    thinks.push({
      role: 'assistant',
      content: `<think>\n${SAMSKARA_FIRE_THINK_MARKER}\n${samskaraThinks.fire}\n</think>`,
    });
  }
  // Intuition splice, three-way: a fresh payload or a fresh-enough
  // cache injects; otherwise the FALLBACK PULSE injects when the
  // pipeline actually committed to running this turn (same condition
  // the intuitionWork IIFE gates on) - the model still sees its own
  // intuition <think> block, but a content-free one that cannot steer.
  // The cache branch keys on the model id like every other intuition
  // branch: an id-absent turn means the feature is OFF this turn (the
  // browser's intuition toggle or a refinement/quick send), and a
  // disabled feature must not inject its dormant cache - the same
  // principle the pulse branch records. The else-if is keyed to the
  // SAME injection guard the cache branch reads, not to the trigger
  // verdict: the pivot gate can veto a round-fuse 'stale' while the
  // cache is still wall-fresh, and keying on 'stale' there would
  // double-splice (cached think + pulse).
  if (
    intuitionModelId &&
    intuitionCache &&
    isPayloadFreshForInjection(intuitionCache, nowMs)
  ) {
    thinks.push(buildIntuitionThinkMessage(intuitionCache, currentUserRound));
  } else if (intuitionModelId && intuitionFinalTrigger) {
    thinks.push(
      buildIntuitionThinkMessage(
        fallbackIntuitionPayload(currentUserRound, nowMs, intuitionFinalTrigger),
        currentUserRound,
      ),
    );
  }
  if (thinks.length > 0) {
    const insertAt = Math.max(0, history.length - 1);
    history.splice(insertAt, 0, ...thinks);
  }
}

// Race one pipeline against the pregame window. When the pipeline
// wins, its payload resolves normally and the caller persists inline.
// When the deadline wins, null resolves NOW and the pipeline keeps
// running detached: its late payload (if any) lands through onLate -
// a round-guarded cache write + payload event + logger flush,
// registered under the orchestrator's waitUntil so a turn that
// completes normally while the pipeline is still retrying cannot take
// the isolate down mid-persist. Callers without a late payload
// (samskara) omit onLate - the loser registration still applies, so
// the detached promise can never surface an unhandled rejection. An
// aborted turn kills the pipeline's fetches with the shared signal
// (nothing to persist); a genuine failure resolves null inside the
// pipeline itself (same).
async function racePipeline<T>(
  work: Promise<T | null>,
  timeoutMs: number,
  waitUntil: (promise: Promise<unknown>) => void,
  log: EdgeLogger,
  label: string,
  onLate?: (payload: T) => Promise<void>,
): Promise<T | null> {
  let workSettled = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const tracked = work.then((payload) => {
    workSettled = true;
    return payload;
  });
  const deadline = new Promise<null>((resolve) => {
    timeoutHandle = setTimeout(() => resolve(null), timeoutMs);
  });
  const result = await Promise.race([tracked, deadline]);
  if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
  if (workSettled) return result;
  log.info(
    `priming timeout: ${label} pipeline still running; ` +
      `proceeding without its payload`,
  );
  waitUntil(
    tracked.then((payload) => {
      if (payload !== null && onLate) return onLate(payload);
    }),
  );
  return null;
}

// The late-persist landing for a pipeline that beat its deadline's
// replacement: round-guarded write, then the payload event, then the
// logger flush (drawer delivery needs an explicit flush, and the
// orchestrator's flush block has already run by the time this lands).
// The guard re-reads the stored round so turn N's detached pipeline
// cannot regress turn N+1's fresher cache; the read-then-write window
// that remains is milliseconds wide and self-heals on the next
// refresh.
async function persistLatePayload<T extends IntuitionPayload | ContextRecallPayload>(opts: {
  adminClient: SupabaseClient;
  userId: string;
  threadId: string;
  column: 'intuition_payload' | 'context_recall_payload';
  eventName: 'intuition_payload' | 'context_recall_payload';
  payload: T;
  readLog: EdgeLogger;
  publisher: BroadcastPublisher;
}): Promise<void> {
  const { adminClient, userId, threadId, column, eventName, payload, readLog, publisher } =
    opts;
  try {
    const current = await readThreadCaches(adminClient, userId, threadId, readLog);
    const storedRound =
      column === 'intuition_payload'
        ? current.intuition?.computed_at_round ?? -1
        : current.contextRecall?.computed_at_round ?? -1;
    if (storedRound >= payload.computed_at_round) {
      readLog.info(`late ${eventName} skipped (newer cache present)`);
      await readLog.flush();
      return;
    }
    await persistThreadCache(adminClient, userId, threadId, column, payload, readLog);
    void publisher.publish({ type: eventName, payload });
    await readLog.flush();
  } catch (err) {
    readLog.debug(`late ${eventName} persist failed`, err);
    await readLog.flush().catch(() => {});
  }
}

// The fallback pulse payload: a content-free intuition read for turns
// whose pipeline could not deliver inside the deadline. The phrasing
// matches the synthesis model's own register (FALLBACK_SYNTHESIS); the
// perception filler reuses the ambiguous marker the pipeline itself
// normalizes to. computed_at_round pins to the CURRENT round so the
// think-block renderer does not append its "formed a few exchanges
// ago" age note to a this-turn pulse. Never persisted (see the
// splice-time guards).
function fallbackIntuitionPayload(
  round: number,
  nowMs: number,
  trigger: IntuitionTrigger,
): IntuitionPayload {
  return {
    v: 1,
    perception: 'Classification: ambiguous',
    drives: {},
    synthesis: FALLBACK_SYNTHESIS,
    computed_at_round: round,
    computed_at_band: null,
    computed_at_column: null,
    computed_at_at: nowMs,
    trigger,
  };
}

// Extract the plain text of the latest user message, flattening a
// multimodal content-part array to its text parts. Seeds the samskara
// fire embed with the turn's user text. Scans from the tail because the
// trailing metadata system row sits after the latest user turn.
function extractUserText(history: PrimingMessage[]): string {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i].role !== 'user') continue;
    const c = history[i].content as unknown;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) {
      return c
        .filter(
          (p): p is { type: 'text'; text: string } =>
            !!p && typeof p === 'object' && (p as { type?: unknown }).type === 'text',
        )
        .map((p) => p.text)
        .join('\n');
    }
    return '';
  }
  return '';
}

async function readThreadCaches(
  adminClient: SupabaseClient,
  userId: string,
  threadId: string,
  log: EdgeLogger,
): Promise<{
  intuition: IntuitionPayload | null;
  contextRecall: ContextRecallPayload | null;
}> {
  try {
    const { data, error } = await adminClient
      .from('threads')
      .select('intuition_payload, context_recall_payload')
      .eq('id', threadId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const row = data as {
      intuition_payload?: unknown;
      context_recall_payload?: unknown;
    } | null;
    return {
      intuition: coerceIntuitionPayload(row?.intuition_payload),
      contextRecall: coerceContextRecallPayload(row?.context_recall_payload),
    };
  } catch (err) {
    log.debug('priming: thread cache read failed', err);
    return { intuition: null, contextRecall: null };
  }
}

async function persistThreadCache(
  adminClient: SupabaseClient,
  userId: string,
  threadId: string,
  column: 'intuition_payload' | 'context_recall_payload',
  payload: IntuitionPayload | ContextRecallPayload,
  log: EdgeLogger,
): Promise<void> {
  try {
    const { error } = await adminClient
      .from('threads')
      .update({ [column]: payload })
      .eq('id', threadId)
      .eq('user_id', userId);
    if (error) throw new Error(error.message);
  } catch (err) {
    log.debug(`priming: ${column} write failed`, err);
  }
}
