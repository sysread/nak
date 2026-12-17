/**
 * Reactive store shared by the Rules drawer tab. Sidebar
 * (`RulesList.svelte`) and main panel (`Rules.svelte`) both bind
 * against `rulesStore`, so a search keystroke in the sidebar filters
 * the panel's list and a panel-side mutation (edit, signal, enable,
 * delete) updates the sidebar without a refetch.
 *
 * Parallel to `memories-store.svelte.ts` (minus the relations graph
 * and the topic vocabulary - rules have neither) with the skills
 * store's supersede-token discipline layered on: every flight,
 * browse or search, captures a token and only the newest flight may
 * write the store, so a slow first-page load resolving after the
 * user typed a query can't clobber the search hits (and vice versa -
 * the AbortController cancels the in-flight search's embed when the
 * query clears).
 *
 * Search semantics come from `searchRulesSemantic` in `./rules.ts` so
 * the UI list matches a semantic query's real results. The store owns
 * the debounce-adjacent cancellation so rapid typing doesn't fire one
 * embedding request per character (the sidebar component owns the
 * debounce timer itself, same split as memories).
 */
import type { Rule, SupabaseService } from './supabase';
import { RULES_SEARCH_LIMIT, searchRulesSemantic } from './rules';

interface RulesStore {
  /**
   * The rule rows currently shown. Two regimes feed this list:
   *
   *   - Browse (empty query): an offset window paged in from
   *     `listRulesPage`, most-recent first, grown by the sidebar's
   *     infinite-scroll sentinel via `loadMoreRules`.
   *   - Search (non-empty query): a capped, unpaged relevance set from
   *     `searchRulesSemantic` - the same pipeline a semantic query runs
   *     anywhere else. `hasMore` is forced false here; you refine the
   *     query rather than paging search hits.
   */
  results: Rule[];
  loading: boolean;
  /** Set true after the first load resolves, success or error. */
  loaded: boolean;
  error: string | null;
  /** Bound to the sidebar search input. */
  query: string;
  /** Row count paged into `results` so far - the next browse page's offset. */
  offset: number;
  /**
   * False once the browse list is drained, or whenever a search is
   * active (search results are capped, not paged). Gates the sidebar's
   * infinite-scroll sentinel.
   */
  hasMore: boolean;
  /** True while a `loadMoreRules` page is in flight (drives the sentinel spinner). */
  loadingMore: boolean;
}

export const rulesStore = $state<RulesStore>({
  results: [],
  loading: false,
  loaded: false,
  error: null,
  query: '',
  offset: 0,
  hasMore: false,
  loadingMore: false,
});

// Browse page size and search cap in one constant: the rules tool's
// per-call cap is the same number, so a search never hides rows the
// assistant can reach (the memories-store rationale, at rules'
// smaller cap).
const RULES_LIST_LIMIT = RULES_SEARCH_LIMIT;

// Monotonic flight token: only the most recently STARTED flight may
// write the store. A late resolution from a superseded flight is
// discarded (the skills store's discipline).
let flightToken = 0;

// Cancel the in-flight semantic search if the user keeps typing.
// Module-scoped so the debounce timer can reach it.
let currentAbort: AbortController | null = null;

/**
 * Load the rule browse list from the first page (empty-query
 * regime). Resets the offset window. Called by the sidebar when the
 * query is empty - on mount, on clearing a search, and by the panel's
 * initial-load effect.
 */
export async function loadRulesFirstPage(
  supabase: SupabaseService
): Promise<void> {
  // Supersede any in-flight semantic search so a slow embed from a
  // just-cleared query can't clobber the fresh browse list.
  if (currentAbort) currentAbort.abort();
  const token = ++flightToken;
  rulesStore.loading = true;
  rulesStore.error = null;
  try {
    const page = await supabase.listRulesPage({
      offset: 0,
      pageSize: RULES_LIST_LIMIT,
    });
    if (token !== flightToken) return;
    rulesStore.results = page.rows;
    rulesStore.offset = page.rows.length;
    rulesStore.hasMore = page.hasMore;
  } catch (err) {
    if (token !== flightToken) return;
    rulesStore.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (token === flightToken) {
      rulesStore.loading = false;
      rulesStore.loaded = true;
    }
  }
}

/**
 * Append the next browse page. No-op while a page is in flight, when
 * the list is drained, when a search is active (search results
 * aren't paged), or while a first-page load is rewriting the window
 * (paging from a stale offset would append rows the rewrite is about
 * to replace), so the sidebar sentinel can fire it freely. A failed
 * page leaves `hasMore` intact so the next scroll retries.
 */
export async function loadMoreRules(supabase: SupabaseService): Promise<void> {
  if (rulesStore.loadingMore || !rulesStore.hasMore) return;
  if (rulesStore.query.trim().length > 0) return;
  // No paging while a first-page load rewrites the window. This
  // guard also keeps the token discipline sound: this flight never
  // overlaps one that owns `loading`, so it can't strand another
  // flight's finally block.
  if (rulesStore.loading) return;
  // Supersede any in-flight search - only reachable in the
  // just-cleared-query race, since paging requires an empty query
  // (the skills store's belt-and-braces abort).
  if (currentAbort) currentAbort.abort();
  // Deliberately NOT a tokened flight: the token stays with whatever
  // search/browse flight is authoritative; this append only lands
  // when no newer flight displaced it.
  const token = flightToken;
  rulesStore.loadingMore = true;
  try {
    const page = await supabase.listRulesPage({
      offset: rulesStore.offset,
      pageSize: RULES_LIST_LIMIT,
    });
    if (token !== flightToken) return;
    rulesStore.results = [...rulesStore.results, ...page.rows];
    rulesStore.offset += page.rows.length;
    rulesStore.hasMore = page.hasMore;
    rulesStore.error = null;
  } catch (err) {
    if (token !== flightToken) return;
    rulesStore.error = err instanceof Error ? err.message : String(err);
  } finally {
    // loadingMore belongs to this flight alone - nothing else ever
    // sets it - so it clears even when superseded; otherwise the
    // sentinel spinner would stick on after a supersede (the skills
    // store's discipline).
    rulesStore.loadingMore = false;
  }
}

/**
 * Drive `rulesStore` from the bound query. The single entry point
 * every caller uses; it dispatches on the query:
 *
 *   - Empty query -> the paginated browse list (`loadRulesFirstPage`).
 *   - Non-empty query -> the capped semantic search below.
 *
 * Callers should debounce - this runs immediately. Cancels any
 * in-flight search so a stale result can't clobber the latest query.
 */
export async function runRulesSearch(supabase: SupabaseService): Promise<void> {
  if (rulesStore.query.trim().length === 0) {
    return loadRulesFirstPage(supabase);
  }
  if (currentAbort) currentAbort.abort();
  const ctl = new AbortController();
  currentAbort = ctl;
  const token = ++flightToken;
  rulesStore.loading = true;
  rulesStore.error = null;
  try {
    const hits = await searchRulesSemantic(rulesStore.query.trim(), RULES_LIST_LIMIT, {
      supabase,
      signal: ctl.signal,
    });
    if (token !== flightToken) return;
    rulesStore.results = hits;
    // Search results are capped, not paged - close the sentinel so a
    // scroll to the bottom of a search doesn't try to "load more."
    rulesStore.offset = hits.length;
    rulesStore.hasMore = false;
  } catch (err) {
    if (token !== flightToken || ctl.signal.aborted) return;
    rulesStore.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (currentAbort === ctl) currentAbort = null;
    if (token === flightToken && !ctl.signal.aborted) {
      rulesStore.loading = false;
      rulesStore.loaded = true;
    }
  }
}

/**
 * Replace one row in `results` without re-querying. Called from the
 * panel after an edit / enable toggle so the list doesn't visually
 * reorder while the user is mid-edit.
 */
export function patchRuleRow(id: string, patch: Partial<Rule>): void {
  rulesStore.results = rulesStore.results.map((r) =>
    r.id === id ? { ...r, ...patch } : r,
  );
}

/** Drop one row from the list. */
export function removeRuleRow(id: string): void {
  rulesStore.results = rulesStore.results.filter((r) => r.id !== id);
}

/**
 * Ensure a rule is present in `results` so the detail flow can
 * resolve it. The changelog panel's click-through upserts the fetched
 * row here before navigating - without it a rule outside the active
 * search/browse window would land on a stale list. Replaces an
 * existing row by id (keeping the freshest copy), otherwise prepends.
 */
export function upsertRuleRow(rule: Rule): void {
  const exists = rulesStore.results.some((r) => r.id === rule.id);
  rulesStore.results = exists
    ? rulesStore.results.map((r) => (r.id === rule.id ? rule : r))
    : [rule, ...rulesStore.results];
}
