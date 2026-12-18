/**
 * Shared constants for rules: durable one-line rules for how Nak
 * should behave, each bound to a situation.
 *
 * The canonical char limits live here; the edge function mirrors them in
 * supabase/functions/_shared/rules-limits.ts (the skills-limits island
 * pattern - the edge function cannot import browser modules), pinned by
 * tests/rules-limits-parity.test.ts.
 *
 * The semantic-search twin (`searchRulesSemantic`, mirroring
 * searchMemoriesSemantic) lands in this file with its first consumer -
 * the M4 rules store - not before: an export with no reader is dead
 * code, and knip holds the line.
 */

import type { SupabaseService, Rule } from './supabase';
import { VENICE_EMBEDDING_MODEL, padEmbeddingForStorage } from './models';

export const MAX_RULE_STATEMENT_CHARS = 400;
export const MAX_RULE_SITUATION_CHARS = 400;
export const MAX_RULE_RATIONALE_CHARS = 1000;

/**
 * Max length of the commit-message-style change line that lands in the
 * rules_changelog. Mirrors the column-level CHECK (char_length between
 * 1 and 200) in supabase/schema.sql:rules_changelog - keep the two in
 * sync (the memory changelog's same pairing).
 */
export const MAX_RULE_CHANGELOG_MESSAGE_CHARS = 200;

/**
 * Cap on the semantic search the sidebar and the rules tool run.
 * Tool results land wholesale in context (the skills tool's cap
 * rationale applies verbatim), and 20 statement + situation hits is
 * plenty to pick a drill-down target.
 */
export const RULES_SEARCH_LIMIT = 20;

/**
 * The D5 near-duplicate bar for the panel's create-form check: the
 * proposed situation's centered cosine against the closest existing
 * rule at or above this reads as "like this existing rule". Matches
 * the chat tool's save-time dedup bar (venice/tools/rules.ts) and the
 * samskara MINT_DEDUP_COSINE the threshold is calibrated from - one
 * number so a save through either writer answers "is this a twin?"
 * the same way. The prompt is advisory (D5): saving past it IS the
 * save.
 */
export const RULES_NEAR_DUP_COSINE = 0.5;

export interface SearchRulesDeps {
  supabase: SupabaseService;
  signal?: AbortSignal;
}

/**
 * Shared semantic-search pipeline for rules - the
 * `searchMemoriesSemantic` twin, so the Rules sidebar's list matches
 * what a semantic query would return the same way the Memories
 * sidebar matches the assistant's memory_search. Lives here, outside
 * the data-layer slice, because it needs the facade's embed proxy
 * (the placement mirrors ./memories.ts; see that file for the full
 * pipeline rationale).
 *
 * The same ILIKE fallback applies, with the rules-specific reason
 * stacked on top: a situation edit nulls the row's embedding until
 * the backfill drain re-embeds it (the clear-rules-embedding
 * trigger), so a freshly edited rule is invisible to the vector leg
 * for up to one drain cycle. The unembedded ILIKE probe is what keeps
 * it findable in the meantime.
 *
 * Vector leg: `rules_fire_top_k` - the same RPC the priming fire
 * drives (security invoker + RLS scopes it to the signed-in user), so
 * UI relevance ordering is the fire path's ordering - with ONE
 * deliberate difference: the search leg passes
 * `p_include_pending: true` (the slice does), so pending candidates
 * the capture worker mined are findable while awaiting approval.
 * The RPC still filters to enabled rows and excludes declined ones
 * (a reject verdict is settled); the browser hides declined rows on
 * the ILIKE leg too. That asymmetry vs the
 * memories pipeline is deliberate - the sidebar showing what will
 * fire, plus what awaits the user's approval, is the honest list for
 * a rules browser that owns approvals.
 */
export async function searchRulesSemantic(
  query: string,
  limit: number,
  deps: SearchRulesDeps,
): Promise<Rule[]> {
  const { supabase, signal } = deps;

  // Empty query: list everything most-recent-first (the browse
  // regime; the store pages this with listRulesPage instead, so this
  // branch only serves direct callers passing a trimmed-empty query).
  if (query.length === 0) return supabase.searchRules('', limit);

  // Embed through the venice edge function proxy. A failure - no
  // shared key configured, function/Venice unreachable - falls to the
  // ILIKE path: substring matches beat a hard error.
  let rawEmbedding: number[] | undefined;
  try {
    const response = await supabase.embed({
      model: VENICE_EMBEDDING_MODEL,
      input: query,
      signal,
    });
    rawEmbedding = response.data[0]?.embedding;
  } catch {
    return supabase.searchRules(query, limit);
  }

  if (!rawEmbedding || rawEmbedding.length === 0) {
    return supabase.searchRules(query, limit);
  }

  // Pad to the storage dim - pgvector rejects a mismatched-dim
  // vector literal at the parser level. Padding is cosine-invariant.
  const queryEmbedding = padEmbeddingForStorage(rawEmbedding);

  // The two legs hit disjoint row sets (the RPC filters
  // `embedding is not null` via the fire's WHERE, the ILIKE probe
  // filters the complement), so the merge is vector-first concat
  // with a dedup by id.
  const [vectorHits, ilikeHits] = await Promise.all([
    supabase.searchRulesByEmbedding(queryEmbedding, limit),
    supabase.searchUnembeddedRulesByText(query, limit),
  ]);

  const seen = new Set<string>();
  const merged: Rule[] = [];
  for (const row of vectorHits) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    merged.push(row);
    if (merged.length >= limit) return merged;
  }
  for (const row of ilikeHits) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    merged.push(row);
    if (merged.length >= limit) return merged;
  }
  return merged;
}
