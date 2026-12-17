// The rules fire: await the hoisted query embed, run the top-k RPC,
// apply the conditional score floor, render the block, and stamp the
// rendered set. Swallow-everything contract like every other priming
// pipeline - a rules failure never blocks a chat turn; it just means
// less context this turn.
//
// The embed is the D3 hoist: ONE localEmbed call per turn (started at
// stage entry) shared with the samskara fire, passed in as a promise.
// This module never embeds - on the refinement path the caller shares
// the probe's composite-query embed instead. That is why `signal` is
// absent here: there is no local fetch to abort.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { EdgeLogger } from '../../_shared/edge-log.ts';
import {
  K_RULES,
  applyRulesScoreFloor,
  formatRulesBlock,
  type RuleFireRow,
} from './rules-format.ts';
import { padEmbeddingForStorage } from '../../_shared/backfill.ts';

/** What a successful fire hands the orchestrator: the spliced block
 * body plus exactly the rules the formatter rendered, in render order
 * (the stamp set AND the browser pill payload - never the pre-budget
 * set). */
export interface FiredRules {
  body: string;
  rules: Array<{ id: string; statement: string }>;
}

export async function fireRules(opts: {
  admin: SupabaseClient;
  userId: string;
  queryEmbedding: Promise<number[] | null>;
  log: EdgeLogger;
}): Promise<FiredRules | null> {
  const { admin, userId, queryEmbedding, log } = opts;

  let rawEmbedding: number[] | null;
  try {
    rawEmbedding = await queryEmbedding;
  } catch (err) {
    log.debug('rules fire: shared embed failed', err);
    return null;
  }
  if (!rawEmbedding || rawEmbedding.length === 0) {
    log.debug('rules fire: empty embed');
    return null;
  }
  // Pad for query - pgvector requires the query dim to match the
  // column exactly (the memories twin's rationale; cosine-invariant).
  const padded = padEmbeddingForStorage(rawEmbedding);

  let rows: RuleFireRow[] | null;
  try {
    const { data, error } = await admin.rpc('rules_fire_top_k', {
      p_query_embedding: padded,
      p_k_max: K_RULES,
      p_user_id: userId,
    });
    if (error) throw new Error(error.message);
    rows = (data ?? []) as RuleFireRow[];
  } catch (err) {
    log.debug('rules fire: RPC failed', err);
    return null;
  }
  if (!rows || rows.length === 0) {
    log.debug('rules fire: no rows (corpus empty or all disabled/unembedded)');
    return null;
  }

  // The readiness flag rides every row from the RPC (it computes the
  // count for the mean anyway); read it off the top hit.
  const live = applyRulesScoreFloor(rows, rows[0]?.centered === true);
  if (live.length === 0) {
    log.debug('rules fire: all rows below the score floor');
    return null;
  }

  const { body, rendered } = formatRulesBlock(live);
  if (body === null || rendered.length === 0) {
    log.debug('rules fire: nothing rendered within the budget');
    return null;
  }

  // Stamp exactly the rendered set - best-effort, swallowed: fire
  // bookkeeping is display data, never worth failing the block.
  try {
    const { error } = await admin.rpc('rules_stamp_fires', {
      p_rule_ids: rendered.map((r) => r.id),
      p_user_id: userId,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    log.debug('rules fire: stamp failed', err);
  }

  log.info('rules fired', { count: rendered.length });
  return { body, rules: rendered };
}
