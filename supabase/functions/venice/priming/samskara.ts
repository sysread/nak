// The samskara turn-entry priming IO half: getCompoundSummary +
// fireSamskaras, run inside the venice edge function so pre-turn priming
// rides the durable streaming function rather than the browser. This is
// the canonical implementation (extracted from the browser during the
// priming relocation). The pure formatter and the tunables live in
// ./samskara-format.ts; this file owns the Supabase + Venice IO.
//
// Adjacent server-side modules this leans on:
//   - ../../_shared/local-embed.ts   localEmbed (Supabase.ai.Session)
//   - ../../_shared/backfill.ts      EMBEDDING_MODEL + the
//                                    zero-extension padding helper
//   - ../../_shared/edge-log.ts      the drawer-mirroring EdgeLogger
//
// Both exports return null on ANY failure and never throw, because a
// priming failure must never fail the user's chat turn. The orchestrator
// continues with no compound block / no fire appendix when either
// returns null.
//
// Two service-side specifics:
//   - The service-role admin client has no auth.uid(), so both RPCs are
//     called with the explicit p_user_id the orchestrator passes
//     through (the b-strict overload the schema added).
//   - Embedding goes through localEmbed (Supabase.ai.Session).

import { type SupabaseClient } from '@supabase/supabase-js';
import { type EdgeLogger } from '../../_shared/edge-log.ts';
import { localEmbed } from '../../_shared/local-embed.ts';
import {
  padEmbeddingForStorage,
} from '../../_shared/backfill.ts';
import {
  FIRE_SCORE_FLOOR,
  type FiredSamskara,
  type FireResult,
  K_BASE,
  STALE_CEILING_HOURS,
  topKForCorpusSize,
} from './samskara-format.ts';

/**
 * Read the cached compound summary. Returns null when the row is
 * absent (cold start), the summary string is empty, or the cache is
 * older than `STALE_CEILING_HOURS`. The orchestrator treats null as
 * "no compound block this turn"; the formatter renders only the fire
 * section if any.
 *
 * Swallows fetch/RPC failures by contract: supabase-js re-throws the
 * raw fetch TypeError when the network blips, which without this guard
 * would bubble up through the orchestrator's priming block and fail the
 * turn. Samskara helpers never fail a turn.
 */
export async function getCompoundSummary(
  admin: SupabaseClient,
  userId: string,
  log: EdgeLogger,
): Promise<string | null> {
  let row: {
    summary: string | null;
    last_regen_at: string | null;
    samskara_count_at_regen: number | null;
  } | null;
  try {
    const { data, error } = await admin
      .from('samskara_compound_summary')
      .select('summary, last_regen_at, samskara_count_at_regen')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    row = (data ?? null) as typeof row;
  } catch (err) {
    log.debug('compound summary read failed', err);
    return null;
  }
  if (!row || !row.summary || row.summary.length === 0) {
    log.debug('compound summary: empty (cold start)');
    return null;
  }
  if (row.last_regen_at) {
    const ageMs = Date.now() - new Date(row.last_regen_at).getTime();
    if (ageMs > STALE_CEILING_HOURS * 60 * 60 * 1000) {
      log.debug('compound summary: stale, ignoring', {
        ageHours: Math.round(ageMs / 3_600_000),
        ceilingHours: STALE_CEILING_HOURS,
      });
      return null;
    }
  }
  log.debug('compound summary: loaded', { chars: row.summary.length });
  return row.summary;
}

/**
 * The B10 per-user smoothing rubric read: the sibling of
 * getCompoundSummary (same row, same swallow-to-null contract, same
 * stale ceiling) consumed ONLY by the composite stage's smoothing
 * question as judge-time calibration - never a system prompt (the
 * priming-hazard rule). Null = cold start / stale / failed build;
 * the fixed fleet rubric runs alone.
 */
export async function getSmoothingRubric(
  admin: SupabaseClient,
  userId: string,
  log: EdgeLogger,
): Promise<string | null> {
  let row: {
    smoothing_rubric: string | null;
    last_regen_at: string | null;
  } | null;
  try {
    const { data, error } = await admin
      .from('samskara_compound_summary')
      .select('smoothing_rubric, last_regen_at')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    row = (data ?? null) as typeof row;
  } catch (err) {
    log.debug('smoothing rubric read failed', err);
    return null;
  }
  if (!row || !row.smoothing_rubric || row.smoothing_rubric.length === 0) {
    log.debug('smoothing rubric: empty (cold start)');
    return null;
  }
  if (row.last_regen_at) {
    const ageMs = Date.now() - new Date(row.last_regen_at).getTime();
    if (ageMs > STALE_CEILING_HOURS * 60 * 60 * 1000) {
      log.debug('smoothing rubric: stale, ignoring', {
        ageHours: Math.round(ageMs / 3_600_000),
        ceilingHours: STALE_CEILING_HOURS,
      });
      return null;
    }
  }
  log.debug('smoothing rubric: loaded', { chars: row.smoothing_rubric.length });
  return row.smoothing_rubric;
}

/** Row shape returned by the `samskara_fire_top_k` RPC (snake_case wire shape). */
interface FireRow {
  id: string;
  prediction: string;
  inner_voice: string | null;
  valence: number | null;
  confidence: number;
  health: number;
  score: number;
}

/**
 * The read-only half of a fire: embed the query text, run the cosine
 * top-k RPC, and drop the dead tail below the score floor. Writes
 * nothing - no cohort, no samskara_fires rows - so callers that only
 * want advisory context (the second-thoughts refinement probe) do not
 * pollute fire_count, co-fire detection, or the evaluation judge's
 * fired-prediction pool. `fireSamskaras` is this plus the cohort
 * record.
 *
 * Returns null when the query text is empty, the corpus is empty or
 * dormant, or anything fails - same swallow contract as the rest of
 * this module.
 */
export async function queryFiredSamskaras(opts: {
  admin: SupabaseClient;
  userId: string;
  apiKey: string;
  queryText: string;
  signal?: AbortSignal;
  log: EdgeLogger;
  /**
   * The D3 shared-embed hoist: a promise for THIS queryText's
   * embedding, precomputed by the caller so one localEmbed call per
   * turn serves both the samskara fire and the rules fire. The caller
   * guarantees the promise embeds the same queryText - pass nothing
   * and the internal localEmbed call runs as before (the refinement
   * probe embeds its own composite query there... via the same param:
   * it hoists its composite embed and shares it with the rules fire).
   */
  queryEmbedding?: Promise<number[] | null>;
}): Promise<FiredSamskara[] | null> {
  const { admin, userId, apiKey, queryText, signal, log } = opts;

  const trimmed = queryText.trim();
  if (trimmed.length === 0) {
    log.debug('fire: empty query text, skipping');
    return null;
  }

  log.debug('fire: embedding query text', { chars: trimmed.length });
  let rawEmbedding: number[] | null | undefined;
  try {
    rawEmbedding = opts.queryEmbedding
      ? await opts.queryEmbedding
      : await localEmbed(trimmed);
  } catch (err) {
    log.debug('fire embed failed', err);
    return null;
  }
  if (!rawEmbedding || rawEmbedding.length === 0) {
    log.debug('fire: embed returned empty vector');
    return null;
  }

  // Pad for query - pgvector requires the query embedding to match
  // the column dim exactly. Same helper memories use; cosine is
  // invariant to the zero-extension.
  const padded = padEmbeddingForStorage(rawEmbedding);

  // Top-k: log10-dampened, sized to the RENDERED set rather than a
  // generous multiple of it. The formatter's PRIMING_CHAR_BUDGET
  // renders roughly this many fires (top three in full, the rest
  // abbreviated), so rows past it never reach the model and exist
  // only as bookkeeping: they pad the next-day judge's per-thread
  // prediction list, inflate fire_count, and saturate the co-fire
  // graph that dedup reads. A score-based cutoff
  // was measured as the alternative (2026-08 prod audit) and
  // rejected: the fire RPC truncates at k BY SCORE, so the recorded
  // cohort is definitionally the closest-scored k rows and its
  // within-cohort ratios stay compressed (median fire ~0.84 of the
  // cohort top) no matter how much the health distribution spreads -
  // there is no knee to cut at, only this structural line. We don't
  // know the true corpus size at this layer without an extra round
  // trip, so n=100 stands in (K_BASE=5, log10(110) ~= 2.04 -> k=11);
  // the RPC returns at most that many and the formatter still trims
  // by token budget.
  const kMax = topKForCorpusSize(100, K_BASE);

  let rows: FireRow[] | null;
  try {
    const { data, error } = await admin.rpc('samskara_fire_top_k', {
      p_query_embedding: padded,
      p_k_max: kMax,
      p_user_id: userId,
    });
    if (error) throw new Error(error.message);
    rows = (data ?? []) as FireRow[];
  } catch (err) {
    log.debug('fire RPC failed', err);
    return null;
  }
  if (!rows || rows.length === 0) {
    log.debug('fire: top-k returned 0 rows (corpus empty or no matches)');
    return null;
  }

  // Drop effectively-retired (health~0, score~0) samskaras before they
  // join the cohort. The fire RPC has no health threshold by design -
  // it returns the long tail ordered by score - but a row scoring ~0
  // adds nothing to priming while still inflating cohort size,
  // fire_count, and co-fire noise. See FIRE_SCORE_FLOOR.
  const live = rows.filter((r) => r.score >= FIRE_SCORE_FLOOR);
  if (live.length === 0) {
    log.debug('fire: all top-k rows below score floor (corpus is dormant)');
    return null;
  }

  return live.map((r) => ({
    id: r.id,
    prediction: r.prediction,
    innerVoice: r.inner_voice,
    valence: r.valence,
    confidence: r.confidence,
    health: r.health,
    score: r.score,
  }));
}

/**
 * Embed the user's text, run the cosine fire RPC, and persist the
 * cohort. Returns null when there are no samskaras yet or the user
 * text is empty - the orchestrator renders priming without a fire
 * section in either case.
 *
 * Cohort id: generated here as a uuid via crypto.randomUUID and
 * written into every fire row in the same RPC. The reaction classifier
 * in the formation pipeline uses cohort_id to score the set as a unit
 * (cohort-aware reinforcement weighting) and to mark the entire cohort
 * resolved in one update.
 *
 * Errors are swallowed and logged: a fire failure should NOT block the
 * user's chat turn. The orchestrator continues with no priming appendix
 * from this fire if anything goes wrong.
 */
export async function fireSamskaras(opts: {
  admin: SupabaseClient;
  userId: string;
  apiKey: string;
  threadId: string;
  userRound: number;
  userText: string;
  signal?: AbortSignal;
  log: EdgeLogger;
  /** The D3 shared-embed hoist - forwarded to queryFiredSamskaras.
   * The caller guarantees the promise embeds `userText`. */
  queryEmbedding?: Promise<number[] | null>;
}): Promise<FireResult | null> {
  const { admin, userId, apiKey, threadId, userRound, userText, signal, log } =
    opts;

  const fired = await queryFiredSamskaras({
    admin,
    userId,
    apiKey,
    queryText: userText,
    signal,
    log,
    queryEmbedding: opts.queryEmbedding,
  });
  if (fired === null) return null;

  const cohortId = crypto.randomUUID();
  log.info('fire: cohort formed', {
    cohortId,
    threadId,
    size: fired.length,
    topScore: fired[0]?.score,
  });

  // Persist the cohort. Errors here are logged but not surfaced - the
  // priming block still renders even if the fire log write failed (the
  // next reaction-classify pass simply has no cohort to score). Better
  // than failing the user-visible chat turn.
  try {
    const { error } = await admin.rpc('samskara_record_fires', {
      p_cohort_id: cohortId,
      p_thread_id: threadId,
      p_user_round: userRound,
      p_fires: fired.map((f) => ({ samskara_id: f.id, score: f.score })),
      p_user_id: userId,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    log.debug('fire log write failed', err);
  }

  return { cohortId, fired };
}
