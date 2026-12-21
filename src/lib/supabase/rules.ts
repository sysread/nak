/**
 * Rules domain slice of the Supabase data layer: rule CRUD, the
 * enable toggle, the confirm/disconfirm signal RPC wrapper, the
 * near-duplicate lookup backing the create-form check, the changelog
 * (append + paged listing), the browse-list offset paging, and the
 * embedding-search / unembedded-ILIKE pair the semantic pipeline
 * (src/lib/rules.ts) merges.
 *
 * RLS on the rules table scopes every query to the signed-in user's
 * own rows, so these functions don't need to filter by user_id on
 * select/update/delete. Inserts DO set user_id explicitly (RLS checks
 * with_check against the row, and there's no default).
 *
 * Plain async functions taking the shared SupabaseClient as their
 * first argument - no class, no state - so each can be unit-tested
 * against a stubbed client without constructing SupabaseService. The
 * SupabaseService facade (../supabase.ts) delegates its rule methods
 * here one-for-one under the same names; UI code calls
 * `app.supabase.<method>()` and should not import this module
 * directly. Row types and coercers live in ./types; the ILIKE helper
 * shared with the other search paths lives in ./query-utils.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseError } from './error';
import { getSession } from './session';
import { ilikeLogicTreePattern } from './query-utils';
import type {
  OffsetPage,
  Rule,
  RuleChangelogEntry,
  RuleChangelogKind,
  RulesHealthSnapshot,
} from './types';
import { coerceRuleChangelogEntry, coerceRuleLastAuthor, coerceRuleStatus } from './types';

// Rules ---------------------------------------------------------------

/** Full projection for a rule row - the embedding columns are
 * deliberately excluded (2048 floats never ship to the client). */
const RULE_PROJECTION =
  'id, statement, situation, rationale, enabled, confidence, ' +
  'confirm_count, disconfirm_count, fire_count, last_fired_at, ' +
  'last_author, status, created_at, updated_at';

/**
 * Case-insensitive substring search over `statement`, `situation`, and
 * `rationale`. Empty query lists all rules (most-recent first), capped
 * at `limit`.
 */
export async function searchRules(
  client: SupabaseClient,
  query: string,
  limit: number
): Promise<Rule[]> {
  let q = client
    .from('rules')
    .select(RULE_PROJECTION)
    // Declined rows are hidden everywhere outside the changelog (a
    // reject verdict is settled); the facade's browse/search surface
    // never lists them.
    .neq('status', 'declined')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (query && query.length > 0) {
    const pattern = ilikeLogicTreePattern(query);
    q = q.or(
      `statement.ilike.${pattern},situation.ilike.${pattern},rationale.ilike.${pattern}`,
    );
  }
  const { data, error } = await q;
  if (error) throw new SupabaseError(error.message);
  return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(coerceRuleRow);
}

/**
 * One offset page of the browse list (most-recent first). Powers the
 * sidebar's infinite scroll for the empty-query case; an active search
 * goes through `searchRules` (capped, not paged) so relevance order
 * stays intact. `id` is the final tiebreak so rows colliding on
 * `created_at` keep a stable cross-page order.
 */
export async function listRulesPage(
  client: SupabaseClient,
  opts: { offset: number; pageSize: number }
): Promise<OffsetPage<Rule>> {
  const { data, error } = await client
    .from('rules')
    .select(RULE_PROJECTION)
    // The declined-hide mechanism (see searchRules) - the browse list
    // never shows a settled reject verdict either.
    .neq('status', 'declined')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(opts.offset, opts.offset + opts.pageSize);
  if (error) throw new SupabaseError(error.message);
  const rows = ((data ?? []) as unknown as Array<Record<string, unknown>>).map(
    coerceRuleRow
  );
  const hasMore = rows.length > opts.pageSize;
  return { rows: hasMore ? rows.slice(0, opts.pageSize) : rows, hasMore };
}

/**
 * Fetch a single rule by id, or null when it doesn't exist (or is
 * owned by another user - RLS filters those rows out, so a not-found
 * and a not-owned are indistinguishable, which is the intended
 * privacy posture). Used by the changelog write paths that need a
 * `statement_at_change` snapshot before a destructive mutation.
 */
export async function getRuleById(
  client: SupabaseClient,
  id: string
): Promise<Rule | null> {
  const { data, error } = await client
    .from('rules')
    .select(RULE_PROJECTION)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new SupabaseError(error.message);
  return data ? coerceRuleRow(data as unknown as Record<string, unknown>) : null;
}

/**
 * Create a rule (panel path: the browser stamps last_author='user' -
 * the column default - and ships a null embedding for the backfill;
 * the create form's near-duplicate check runs separately through
 * `nearestRuleByStatement` BEFORE this is called). The chat tool path
 * stamps last_author='assistant' by passing lastAuthor explicitly.
 */
export async function createRule(
  client: SupabaseClient,
  args: {
    statement: string;
    situation: string;
    rationale: string | null;
    lastAuthor?: 'user' | 'assistant';
  }
): Promise<Rule> {
  const session = await getSession(client);
  if (!session) throw new SupabaseError('Not authenticated.');
  const { data, error } = await client
    .from('rules')
    .insert({
      user_id: session.user.id,
      statement: args.statement,
      situation: args.situation,
      rationale: args.rationale,
      last_author: args.lastAuthor ?? 'user',
    })
    .select(RULE_PROJECTION)
    .single();
  if (error) throw new SupabaseError(error.message);
  return coerceRuleRow(data as unknown as Record<string, unknown>);
}

/**
 * Partial content update. Caller guarantees at least one text field is
 * set; the tool-side code enforces that contract. A situation change
 * fires the clear-rules-embedding trigger (the row re-enters the
 * backfill queue); the touch trigger stamps updated_at, so neither is
 * set here.
 *
 * Stamps last_author='user' unconditionally: this slice's only update
 * writer is the panel (D11 - the browser owns its content writes), and
 * the chat tool's save-update goes through the edge function's own
 * updateRuleRow, never here. A second writer would need the param
 * createRule has - add it when one appears, not before.
 */
export async function updateRule(
  client: SupabaseClient,
  id: string,
  patch: { statement?: string; situation?: string; rationale?: string | null }
): Promise<Rule> {
  const { data, error } = await client
    .from('rules')
    .update({ ...patch, last_author: 'user' })
    .eq('id', id)
    .select(RULE_PROJECTION)
    .single();
  if (error) throw new SupabaseError(error.message);
  return coerceRuleRow(data as unknown as Record<string, unknown>);
}

/**
 * The enable toggle: the user's per-row kill switch. Disabled rows
 * never fire (the fire RPC filters `enabled`) and render gray, but
 * stay editable so a misfiring rule can be paused without losing its
 * history. Panel-only in v1 - the chat tool has no enable op.
 */
export async function setRuleEnabled(
  client: SupabaseClient,
  id: string,
  enabled: boolean
): Promise<Rule> {
  const { data, error } = await client
    .from('rules')
    .update({ enabled })
    .eq('id', id)
    .select(RULE_PROJECTION)
    .single();
  if (error) throw new SupabaseError(error.message);
  return coerceRuleRow(data as unknown as Record<string, unknown>);
}

/**
 * The candidate review write: approve (status -> 'active') or decline
 * (status -> 'declined') a pending candidate. Panel-only, like the
 * enable toggle - the chat tool has no status op (the promote path in
 * the edge tool's save-create is the one chat-side exception, and it
 * cannot decline). Declines are permanent: the row stays embedded so
 * the dedup keeps suppressing future twins. No content changes, so
 * last_author is untouched; the SCREEN inserts the changelog row (D11
 * - the browser writes its own audit rows).
 */
export async function setRuleStatus(
  client: SupabaseClient,
  id: string,
  status: 'active' | 'declined'
): Promise<Rule> {
  const { data, error } = await client
    .from('rules')
    .update({ status })
    .eq('id', id)
    .select(RULE_PROJECTION)
    .single();
  if (error) throw new SupabaseError(error.message);
  return coerceRuleRow(data as unknown as Record<string, unknown>);
}

export async function deleteRule(client: SupabaseClient, id: string): Promise<void> {
  const { error } = await client.from('rules').delete().eq('id', id);
  if (error) throw new SupabaseError(error.message);
}

/**
 * Explicit signal: confirm (+1 confirm_count) or disconfirm (+1
 * disconfirm_count), with the posterior recomputed atomically in the
 * RPC - confidence = (confirm + k*0.5) / (confirm + disconfirm + k),
 * k=5, no soft term in v1. Returns the post-adjustment triple so the
 * caller can echo it to the model or re-render the chip.
 */
export async function adjustRuleConfidence(
  client: SupabaseClient,
  id: string,
  signal: 'confirm' | 'disconfirm'
): Promise<{ confidence: number; confirm_count: number; disconfirm_count: number }> {
  const { data, error } = await client.rpc('rules_adjust_confidence', {
    p_rule_id: id,
    p_signal: signal,
  });
  if (error) throw new SupabaseError(error.message);
  const row = (data ?? {}) as Record<string, unknown>;
  return {
    confidence: typeof row.confidence === 'number' ? row.confidence : 0,
    confirm_count:
      typeof row.confirm_count === 'number' ? row.confirm_count : 0,
    disconfirm_count:
      typeof row.disconfirm_count === 'number' ? row.disconfirm_count : 0,
  };
}

/**
 * The D5 near-duplicate lookup: the closest existing rule by CENTERED
 * cosine on situation_embedding. Returns null below the center floor
 * (RULES_CENTER_MIN_COUNT embedded rows) - the RPC's cold-start
 * contract means "skip the check", not "no duplicates", so callers
 * read null as "proceed with the save". The browser create form's
 * embed is the first browser WRITE-path embed (every other
 * supabase.embed call site is a read/search) - one extra round trip
 * on create only, marked here as the deliberate first.
 */
export async function nearestRuleByStatement(
  client: SupabaseClient,
  queryEmbedding: number[]
): Promise<{ id: string; cosine: number } | null> {
  const { data, error } = await client.rpc('rules_nearest_by_statement', {
    p_query_embedding: queryEmbedding,
  });
  if (error) throw new SupabaseError(error.message);
  const rows = (data ?? []) as Array<{ id: string; cosine: number }>;
  return rows.length > 0 ? rows[0] : null;
}

// Rules changelog -------------------------------------------------------

/**
 * Append a rules-changelog row. Called by every mutating write path:
 * the panel's direct edits (D11 - the browser inserts its own
 * changelog rows under the insert-only RLS policy) and the chat
 * tool's ops. Throws on a failed insert so callers can decide whether
 * to surface or swallow it - the mutation already landed; a missed
 * changelog row is the smaller harm.
 *
 * `rule_id` is null for hard deletes (the rule is already gone by the
 * time this lands). For create/update/signals it points at the live
 * rule; if that rule is later deleted the FK cascades to null but
 * `statement_at_change` keeps the row meaningful.
 */
export async function createRuleChangelogEntry(
  client: SupabaseClient,
  args: {
    rule_id: string | null;
    kind: RuleChangelogKind;
    statement_at_change: string;
    message: string;
    /** Statement char length either side of the change. Omit when
     *  genuinely unknown or untouched by the write - it lands as
     *  NULL, which the panel renders as "no size info" rather than
     *  as a zero-length statement. The memory/wiki twin's contract. */
    chars_before?: number;
    chars_after?: number;
  }
): Promise<void> {
  const session = await getSession(client);
  if (!session) throw new SupabaseError('Not authenticated.');
  const statement = args.statement_at_change.trim();
  const message = args.message.trim();
  if (statement.length === 0 || message.length === 0) return;
  const { error } = await client.from('rules_changelog').insert({
    user_id: session.user.id,
    rule_id: args.rule_id,
    kind: args.kind,
    statement_at_change: statement,
    message,
    chars_before: args.chars_before ?? null,
    chars_after: args.chars_after ?? null,
  });
  if (error) throw new SupabaseError(error.message);
}

/**
 * Paged listing of the rules changelog, newest first. `before` is the
 * exclusive cursor in `created_at desc` order - pass the last entry's
 * `created_at` from the prior page to fetch the next one. The
 * (user_id, created_at desc) index makes this a range scan rather
 * than a sort, so the history panel can lazy-load deep history
 * cheaply (the memory-changelog twin's shape).
 */
export async function listRulesChangelog(
  client: SupabaseClient,
  opts: { limit?: number; before?: string | null } = {}
): Promise<RuleChangelogEntry[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  let q = client
    .from('rules_changelog')
    .select(
      'id, rule_id, kind, statement_at_change, message, created_at, ' +
        'chars_before, chars_after'
    )
    .order('created_at', { ascending: false })
    .limit(limit);
  if (opts.before) q = q.lt('created_at', opts.before);
  const { data, error } = await q;
  if (error) throw new SupabaseError(error.message);
  const out: RuleChangelogEntry[] = [];
  for (const row of (data ?? []) as unknown as Array<Record<string, unknown>>) {
    const entry = coerceRuleChangelogEntry(row);
    if (entry) out.push(entry);
  }
  return out;
}

// Rules embedding search -------------------------------------------------

/**
 * Vector leg of the semantic search: the `rules_fire_top_k` RPC, the
 * same RPC the priming fire path drives (security invoker + RLS, so
 * the browser's session client scopes it to the signed-in user).
 * Returns rules ranked by the fire score.
 */
export async function searchRulesByEmbedding(
  client: SupabaseClient,
  queryEmbedding: number[],
  limit: number
): Promise<Rule[]> {
  const { data, error } = await client.rpc('rules_fire_top_k', {
    p_query_embedding: queryEmbedding,
    p_k_max: limit,
    // The search leg opts in: pending candidates must be findable (the
    // user needs to reach what awaits approval). The fire path omits
    // the param and keeps its active-only semantics.
    p_include_pending: true,
  });
  if (error) throw new SupabaseError(error.message);
  return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(coerceRuleRow);
}

/**
 * ILIKE fallback, scoped to rows the backfill hasn't embedded yet.
 * Fills in results for just-written rules - without this, a rule the
 * user wrote seconds ago would be invisible until the backfill
 * catches up.
 */
export async function searchUnembeddedRulesByText(
  client: SupabaseClient,
  query: string,
  limit: number
): Promise<Rule[]> {
  if (!query || query.length === 0) return [];
  const pattern = ilikeLogicTreePattern(query);
  const { data, error } = await client
    .from('rules')
    .select(RULE_PROJECTION)
    .is('embedding', null)
    // The declined-hide for the ILIKE leg: an EDITED declined row
    // (situation change) drops its embedding and lands in this
    // probe's complement - without the filter it would resurface in
    // search despite the hide.
    .neq('status', 'declined')
    .or(
      `statement.ilike.${pattern},situation.ilike.${pattern},rationale.ilike.${pattern}`,
    )
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new SupabaseError(error.message);
  return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(coerceRuleRow);
}

/**
 * Defensive row coercer: last_author and status are the non-numeric
 * columns a drifted payload could poison (the skills twin's
 * rationale), so they coerce; the rest casts straight through.
 */
function coerceRuleRow(raw: Record<string, unknown>): Rule {
  return {
    ...(raw as unknown as Rule),
    last_author: coerceRuleLastAuthor(raw.last_author),
    status: coerceRuleStatus(raw.status),
  };
}

// Rules diagnostics snapshot -------------------------------------------

/**
 * One-row live health snapshot for the Rules diagnostics page (the
 * `rules_health_snapshot` RPC; supabase/schema.sql documents the buckets
 * and the machine constants they mirror). The RPC returns a single-row
 * table, so supabase-js hands back a one-element array; every field
 * coerces through a number guard so a drifted payload degrades to 0
 * rather than NaN-poisoning the panel. The sweep-summary jsonb is
 * structurally validated - neither work unit's presence is assumed.
 */
export async function rulesHealthSnapshot(
  client: SupabaseClient
): Promise<RulesHealthSnapshot> {
  const { data, error } = await client.rpc('rules_health_snapshot');
  if (error) throw new SupabaseError(error.message);
  const r = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  const num = (k: string): number => {
    const v = r?.[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };
  const summaryRaw = r?.last_sweep_summary;
  let summary: RulesHealthSnapshot['lastSweepSummary'] = null;
  if (typeof summaryRaw === 'object' && summaryRaw !== null) {
    const rec = summaryRaw as Record<string, unknown>;
    const unit = (k: string): Record<string, number> | undefined => {
      const u = rec[k];
      if (typeof u !== 'object' || u === null) return undefined;
      const out: Record<string, number> = {};
      for (const [mk, mv] of Object.entries(u as Record<string, unknown>)) {
        if (typeof mv === 'number' && Number.isFinite(mv)) out[mk] = mv;
      }
      return out;
    };
    const capture = unit('capture');
    const judgment = unit('judgment');
    if (capture || judgment) summary = { capture, judgment };
  }
  return {
    active: num('active'),
    pending: num('pending'),
    declined: num('declined'),
    pendingClaimable: num('pending_claimable'),
    pendingInFlight: num('pending_in_flight'),
    pendingWaitingAge: num('pending_waiting_age'),
    pendingWaitingEmbed: num('pending_waiting_embed'),
    pendingPinned: num('pending_pinned'),
    pendingHumanHold: num('pending_human_hold'),
    judgedAttemptsSum: num('judged_attempts_sum'),
    groundedSum: num('grounded_sum'),
    contradictedSum: num('contradicted_sum'),
    autoActivations: num('auto_activations'),
    autoDeletions: num('auto_deletions'),
    reaped: num('reaped'),
    firesTotal: num('fires_total'),
    firedRecent: num('fired_recent'),
    lastRuleFiredAt:
      typeof r?.last_rule_fired_at === 'string' ? r.last_rule_fired_at : null,
    avgConfidence: num('avg_confidence'),
    judgmentClaimsStuck: num('judgment_claims_stuck'),
    captureClaimsInFlight: num('capture_claims_in_flight'),
    captureClaimsStuck: num('capture_claims_stuck'),
    reapDue: num('reap_due'),
    lastSweepTickAt:
      typeof r?.last_sweep_tick_at === 'string' ? r.last_sweep_tick_at : null,
    lastSweepSummary: summary,
  };
}
