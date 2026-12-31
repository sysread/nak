/**
 * UI-behavior primitives for the sidebar recipe listing. Pure
 * functions only - no runes, no Svelte imports, no DOM. The
 * companion `src/components/RecipeList.svelte` composes these with
 * its own framework-native reactivity (the `query` / `sortMode`
 * runes, the search-state runes, the debounce `$effect` that
 * orchestrates the embed-then-search round trip, the
 * `AbortController` that supersedes stale calls).
 *
 * Type imports from `$lib/supabase` carry the `Recipe` row shape;
 * that is a domain type, not a framework type, so it is fair game
 * to share with a port.
 */
import type { Recipe } from '../supabase';
import { UNTAGGED_TOPIC_SENTINEL } from '../supabase';

export type SortMode = 'updated' | 'rating' | 'alphabetical';

/**
 * How long to wait after the user's last keystroke before firing
 * the embed-then-search round trip. Universal UX rule - a port
 * would pick the same kind of pause.
 */
export const SEARCH_DEBOUNCE_MS = 200;

/**
 * Upper bound on the recipe-search response. Matches the
 * comparable wiki search; the Supabase RPC also enforces a
 * server-side cap so this is belt-and-braces.
 */
export const RECIPE_SEARCH_LIMIT = 50;

/**
 * Whether the user has typed a non-empty search query (after
 * trim). Drives every "are we in search mode" branch: the sort
 * picker is hidden, the buckets are suppressed, the empty-state
 * message changes, and the visible list switches from store-
 * sorted to server-relevance order.
 */
export function isSearching(query: string): boolean {
  return query.trim().length > 0;
}

/**
 * Topic-filter predicate applied client-side over the bounded
 * cookbook (~200 rows on a heavy account; server-side filtering
 * would add scope for no perceptible perf win, and the same
 * predicate has to narrow Upcoming, Favorites, search results,
 * AND the main listing uniformly).
 *
 * Empty selection passes everything through. The `(untagged)`
 * sentinel matches recipes whose topics column is empty - the
 * background topics worker hasn't reached the row, or chose to
 * emit nothing. Real-topic entries match by overlap (OR
 * semantics, same as the conversation drawer's filter).
 */
export function matchesTopicFilter(
  recipe: Recipe,
  selectedTopics: readonly string[]
): boolean {
  if (selectedTopics.length === 0) return true;
  let includeUntagged = false;
  const real: string[] = [];
  for (const t of selectedTopics) {
    if (t === UNTAGGED_TOPIC_SENTINEL) includeUntagged = true;
    else real.push(t);
  }
  const topics = Array.isArray(recipe.topics) ? recipe.topics : [];
  if (topics.length === 0 && includeUntagged) return true;
  if (real.length > 0 && topics.some((t) => real.includes(t))) return true;
  return false;
}

/**
 * The main "All recipes" listing. Two modes:
 *
 *   - Searching - the server-returned hits in relevance order. They
 *     come back capped (not paged) and the search RPC takes no topic
 *     argument, so the active topic filter is applied here, client-
 *     side, AFTER the server returns hits so it does not perturb the
 *     relevance ranking.
 *   - Browsing - `storeRecipes` is already the server-sorted (per the
 *     sidebar's sort picker, threaded into the query) and server-
 *     topic-filtered page window the cookbook store paged in. It is
 *     rendered verbatim: a client re-sort or re-filter would disagree
 *     with the server's page boundaries and shuffle or drop rows
 *     across the pagination seam as the user scrolls.
 */
export function pickVisibleRecipes(args: {
  searching: boolean;
  searchResults: readonly Recipe[];
  storeRecipes: readonly Recipe[];
  selectedTopics: readonly string[];
}): Recipe[] {
  if (args.searching) {
    return args.searchResults.filter((r) =>
      matchesTopicFilter(r, args.selectedTopics)
    );
  }
  return [...args.storeRecipes];
}

/**
 * The "Upcoming" bucket at the top of the listing. Filtered to
 * recipes the user flagged for the current grocery cycle and
 * narrowed by the active topic filter, sorted by `updated_at`
 * desc so the most recently edited upcoming recipe sits first
 * (mirrors the conversation drawer's Recent bucket).
 *
 * Empty during a search because the relevance ranking is what the
 * user asked for and a bucket above it would visually fight the
 * result order.
 */
export function pickUpcomingRecipes(
  recipes: readonly Recipe[],
  searching: boolean,
  selectedTopics: readonly string[]
): Recipe[] {
  if (searching) return [];
  return recipes
    .filter(
      (r) => r.upcoming && matchesTopicFilter(r, selectedTopics)
    )
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
}

/**
 * The "Favorites" bucket between Upcoming and the main list.
 * Same shape and same hide-on-search rule as `pickUpcomingRecipes`,
 * keyed on the long-lived `favorite` flag rather than the
 * shopping-cycle `upcoming` flag. Same topic-filter narrowing so
 * "filter to italian" affects Upcoming and Favorites identically
 * to the All list.
 */
export function pickFavoriteRecipes(
  recipes: readonly Recipe[],
  searching: boolean,
  selectedTopics: readonly string[]
): Recipe[] {
  if (searching) return [];
  return recipes
    .filter(
      (r) => r.favorite && matchesTopicFilter(r, selectedTopics)
    )
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
}

/**
 * Locate a recipe already held in memory, across every loaded set: the
 * paginated browse window AND the complete Upcoming / Favorites buckets.
 *
 * The detail pane needs all three because the sets diverge offline: the
 * browse window (`recipes`) is empty (it needs the server), but the
 * buckets hold the cached favorited-or-upcoming set the cache-first load
 * painted. Consulting only `recipes` would miss a saved recipe the user
 * just picked from the offline list and send it down a network
 * read-through that can't complete - so a recipe that is right there in
 * memory would read as "not found".
 */
export function findLoadedRecipe(
  id: string,
  recipes: readonly Recipe[],
  upcoming: readonly Recipe[],
  favorites: readonly Recipe[]
): Recipe | null {
  return (
    recipes.find((r) => r.id === id) ??
    upcoming.find((r) => r.id === id) ??
    favorites.find((r) => r.id === id) ??
    null
  );
}

/**
 * Tagged union returned by `computeListView`. The component
 * dispatches on `kind` to render the right surface and carries
 * the small bit of payload each variant needs.
 */
export type ListView =
  | { kind: 'scanner-search' }
  | { kind: 'error'; message: string }
  | { kind: 'scanner-loading' }
  | {
      kind: 'empty';
      reason:
        | 'no-matches'
        | 'no-recipes-yet'
        | 'back-burner'
        | 'back-burner-empty';
    }
  | { kind: 'list' };

/**
 * Top-level render-state decision for the listing area. Five
 * states, in precedence order:
 *
 *   1. `scanner-search`  - active search, request in flight.
 *   2. `error`           - active search, error landed.
 *   3. `scanner-loading` - cold start, store still hydrating.
 *   4. `empty`           - visible list is empty; the reason picks
 *                          the message (no matches for the search,
 *                          versus no recipes at all yet).
 *   5. `list`            - render the buckets + main list.
 *
 * The "no matches" reason fires only during a search; when the
 * store has no recipes at all (cold account) the message is the
 * call-to-action variant.
 */
export function computeListView(args: {
  searching: boolean;
  searchBusy: boolean;
  searchError: string | null;
  storeLoading: boolean;
  storeCount: number;
  visibleCount: number;
  /**
   * Combined Upcoming + Favorites bucket count. Keeps the listing out
   * of the `empty` state when the buckets carry rows even though the
   * main "All recipes" list is empty - the offline regime, where the
   * paginated list is unavailable but the cached buckets are the whole
   * point. Defaults to 0 so existing online callers are unaffected.
   */
  bucketCount?: number;
  /**
   * Whether the listing is in the revealed back-burner view. Changes
   * which empty-state reason an empty main list maps to.
   */
  revealed?: boolean;
  /**
   * The store's back-burner head count, fetched when the default
   * page-1 load came back empty. Distinguishes "the cookbook is
   * empty" from "every recipe is on the back burner" - the latter
   * must not read as "No recipes yet" over a full cookbook.
   */
  backBurnerCount?: number;
}): ListView {
  if (args.searching && args.searchBusy) return { kind: 'scanner-search' };
  if (args.searching && args.searchError !== null) {
    return { kind: 'error', message: args.searchError };
  }
  if (
    !args.searching &&
    args.storeLoading &&
    args.storeCount === 0 &&
    (args.bucketCount ?? 0) === 0
  ) {
    // Cold start with nothing to show yet. Once cache-first paint has
    // populated the buckets (bucketCount > 0) we render those instead of
    // a blocking spinner, so an offline open never hangs on the scanner.
    return { kind: 'scanner-loading' };
  }
  if (args.visibleCount === 0 && (args.bucketCount ?? 0) === 0) {
    if (args.searching) {
      return { kind: 'empty', reason: 'no-matches' };
    }
    if (args.revealed) {
      // The revealed view is empty: nothing has been set aside yet.
      return { kind: 'empty', reason: 'back-burner-empty' };
    }
    if ((args.backBurnerCount ?? 0) > 0) {
      // The default view is empty because every recipe is on the
      // back burner - the mass-set-aside case.
      return { kind: 'empty', reason: 'back-burner' };
    }
    return {
      kind: 'empty',
      reason: 'no-recipes-yet',
    };
  }
  return { kind: 'list' };
}

/**
 * The main-list section header. The default view's header reads
 * "All recipes"; the revealed view's header swaps to "Back burner"
 * so the listing explains itself - the rows under it are the hidden
 * set.
 */
export function mainListHeaderLabel(revealed: boolean): string {
  return revealed ? 'Back burner' : 'All recipes';
}

/**
 * The mass-set-aside hint: the default view is empty, but the
 * cookbook is not. The count comes from the store's head count.
 */
export function backBurnerHintLabel(count: number): string {
  if (count === 1) return '1 recipe on the back burner.';
  if (count === 0) return 'No recipes on the back burner.';
  return `${count} recipes on the back burner.`;
}
