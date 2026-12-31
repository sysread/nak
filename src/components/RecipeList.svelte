<script lang="ts">
  /*
   * Sidebar recipe listing. Shown in the left drawer when the Recipes
   * tab is active. Provides search and sort controls; clicking a row
   * calls navigate({ recipe: id }) and switches the main panel to
   * RecipePanel.
   *
   * Empty query: shows `cookbook.recipes` (eagerly loaded by
   * cookbook-store), sorted by 'updated' or 'rating' per the picker.
   * Active query: fires an embed-then-search round trip via
   * `supabase.searchRecipes` so the closest-meaning recipe floats to
   * the top (semantic hits before ILIKE hits, dedup at the supabase
   * layer). While the request is in flight a Scanner replaces the
   * listing - the same shape the wiki sidebar uses.
   *
   * The sort picker is hidden during a search; relevance ordering is
   * the active sort in that mode, and the picker would be a confusing
   * no-op.
   */
  import { app } from '$lib/state.svelte';
  import { navigate, route } from '$lib/routing.svelte';
  import {
    cookbook,
    loadRecipes,
    loadMoreRecipes,
    refreshRecipesTopicsVocabulary,
  } from '$lib/cookbook-store.svelte';
  import { VENICE_EMBEDDING_MODEL, padEmbeddingForStorage } from '$lib/models';
  import type { Recipe } from '$lib/supabase';
  import { infiniteScroll } from '$lib/actions/infinite-scroll';
  import {
    RECIPE_SEARCH_LIMIT,
    SEARCH_DEBOUNCE_MS,
    backBurnerHintLabel,
    computeListView,
    isSearching as isSearchingFn,
    mainListHeaderLabel,
    pickFavoriteRecipes,
    pickUpcomingRecipes,
    pickVisibleRecipes,
  } from '$lib/ui/recipe-list';
  import { onMount } from 'svelte';
  import Scanner from './Scanner.svelte';
  import BucketHeader from './BucketHeader.svelte';
  import TopicsFilter from './TopicsFilter.svelte';

  interface Props {
    onSelect?: () => void;
  }
  const { onSelect }: Props = $props();

  let query = $state('');

  let searchResults = $state<Recipe[]>([]);
  let searchBusy = $state(false);
  let searchError = $state<string | null>(null);
  let searchAbort: AbortController | null = null;

  $effect(() => {
    const q = query.trim();
    if (q.length === 0) {
      searchResults = [];
      searchBusy = false;
      searchError = null;
      if (searchAbort) searchAbort.abort();
      searchAbort = null;
      return;
    }
    if (!app.supabase) return;
    const timer = setTimeout(() => {
      void runRecipeSearch(q);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  });

  async function runRecipeSearch(q: string): Promise<void> {
    if (!app.supabase) return;
    // Supersede any in-flight call so a slow embed from a stale query
    // can't clobber a newer one.
    if (searchAbort) searchAbort.abort();
    const ctl = new AbortController();
    searchAbort = ctl;
    searchBusy = true;
    searchError = null;
    try {
      let queryEmbedding: number[] | null = null;
      if (app.supabase) {
        try {
          const resp = await app.supabase.embed({
            model: VENICE_EMBEDDING_MODEL,
            input: q,
            signal: ctl.signal,
          });
          const raw = resp.data[0]?.embedding;
          if (raw && raw.length > 0) {
            queryEmbedding = padEmbeddingForStorage(raw);
          }
        } catch {
          // Best-effort: ILIKE-only is still useful. searchRecipes
          // treats a null embedding as "skip the vector RPC".
        }
      }
      if (ctl.signal.aborted) return;
      const hits = await app.supabase.searchRecipes({
        query: q,
        queryEmbedding,
        limit: RECIPE_SEARCH_LIMIT,
      });
      if (ctl.signal.aborted) return;
      searchResults = hits;
    } catch (err) {
      if (!ctl.signal.aborted) {
        searchError = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (searchAbort === ctl) {
        searchAbort = null;
        searchBusy = false;
      }
    }
  }

  // Prime the topic-filter vocabulary as soon as the drawer opens.
  // `loadRecipes` also chains this in, but onMount covers the case
  // where the drawer is opened after recipes were eagerly loaded
  // elsewhere (e.g. via a tool call that already refreshed the
  // store).
  onMount(() => {
    if (!app.supabase) return;
    void refreshRecipesTopicsVocabulary(app.supabase);
  });

  function setTopics(next: string[]): void {
    cookbook.selectedTopics = next;
  }

  // Reveal (or re-hide) the back-burner set. The store flag is the
  // single source of truth; the sort/topics $effect below reads it,
  // so the reload-from-page-one happens through the same concurrent-
  // safe path as a topic change.
  function setBackBurnerRevealed(next: boolean): void {
    cookbook.backBurnerRevealed = next;
  }

  // Reload the "All recipes" list from page one whenever the sort,
  // topic filter, or back-burner reveal state changes. All three are
  // threaded into the server query, so a change has to refetch from
  // the top - the loaded window is only a slice of the cookbook, and
  // re-sorting or re-filtering it in place would disagree with the
  // server's page boundaries on the next scroll. This also fires on
  // mount, which is the sidebar's initial load; concurrent calls are
  // safe (a later result overwrites). A failure surfaces on
  // cookbook.error.
  $effect(() => {
    const _sort = cookbook.sort;
    const _topics = cookbook.selectedTopics;
    const _revealed = cookbook.backBurnerRevealed;
    void _sort;
    void _topics;
    void _revealed;
    if (!app.supabase) return;
    void loadRecipes(app.supabase);
  });

  const searching = $derived(isSearchingFn(query));
  const revealed = $derived(cookbook.backBurnerRevealed);
  const visibleRecipes = $derived(
    pickVisibleRecipes({
      searching,
      searchResults,
      storeRecipes: cookbook.recipes,
      selectedTopics: cookbook.selectedTopics,
    })
  );
  // Buckets read the complete `upcoming` / `favorites` arrays, NOT the
  // paginated `recipes` window - a partial page would hide a flagged
  // recipe that hasn't been scrolled into the main list yet. Topic
  // filtering stays client-side here because these sets are whole.
  const upcomingRecipes = $derived(
    pickUpcomingRecipes(
      cookbook.upcoming,
      searching,
      cookbook.selectedTopics
    )
  );
  const favoriteRecipes = $derived(
    pickFavoriteRecipes(
      cookbook.favorites,
      searching,
      cookbook.selectedTopics
    )
  );
  const view = $derived(
    computeListView({
      searching,
      searchBusy,
      searchError,
      storeLoading: cookbook.loading,
      storeCount: cookbook.recipes.length,
      visibleCount: visibleRecipes.length,
      // Offline the "All recipes" list is empty but the cached buckets
      // carry the saved set - keep the listing out of the empty state
      // so those buckets still render.
      bucketCount: upcomingRecipes.length + favoriteRecipes.length,
      revealed: cookbook.backBurnerRevealed,
      backBurnerCount: cookbook.backBurnerCount,
    })
  );

  // Reconnect refresh: when the device comes back online while the
  // Recipes tab is open, reload from the server so the offline-cache
  // regime (buckets-only, controls hidden) gives way to the full
  // paginated list + search. loadRecipes clears cookbook.fromCache on a
  // successful fetch. Mount-time loads are owned by the sort/topics
  // effect above; this only covers the open-while-reconnecting case.
  $effect(() => {
    const onOnline = (): void => {
      if (app.supabase) void loadRecipes(app.supabase);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  });
</script>

<div class="recipe-drawer-list">
  <!-- Search, sort, and topic filter all need the server (embed +
       paged query + vocabulary RPC), so the whole control strip is
       hidden in the offline-cache regime - the listing below is just
       the saved Upcoming / Favorites buckets. -->
  {#if !cookbook.fromCache}
  <div class="recipe-list-controls">
    <input
      type="search"
      name="recipe-search"
      class="sidebar-search-input"
      placeholder="Search recipes"
      aria-label="Search recipes"
      bind:value={query}
      autocomplete="off"
      spellcheck="false"
    />
    {#if !searching}
      <!-- Sort selector. 'Most recent' is the default to match the
           backing-store order; 'Rating' bubbles favourites up. Hidden
           during a search because relevance is the active sort then. -->
      <label class="recipe-sort-label" for="rl-sort">
        <span class="sr-only">Sort recipes</span>
        <select
          id="rl-sort"
          class="recipe-sort"
          bind:value={cookbook.sort}
          aria-label="Sort recipes"
        >
          <option value="updated">Recent</option>
          <option value="rating">Rating</option>
          <option value="alphabetical">A-Z</option>
        </select>
      </label>
      <!-- Back-burner reveal chip. Pressed = the main list shows the
           hidden set (header swaps to "Back burner"); unpressed =
           the default view. A manual reveal only - search always
           sees back-burner recipes either way, so the chip hides
           with the sort picker during a search. -->
      <button
        type="button"
        class={['recipe-back-burner-chip', { pressed: cookbook.backBurnerRevealed }]}
        aria-pressed={cookbook.backBurnerRevealed}
        onclick={() => setBackBurnerRevealed(!cookbook.backBurnerRevealed)}
        title="Reveal recipes on the back burner"
      >
        Back burner
      </button>
    {/if}
  </div>
  <!-- Topic-filter row. Sits below the search input and above the
       listing. Applied client-side over the bounded cookbook so the
       same predicate narrows Upcoming, Favorites, search results, and
       the main listing uniformly. -->
  <div class="recipe-list-topics">
    <TopicsFilter
      vocabulary={cookbook.topicsVocabulary}
      selected={cookbook.selectedTopics}
      onChange={setTopics}
    />
  </div>
  {/if}
  {#if view.kind === 'scanner-search'}
    <!-- Replace the listing with the K.I.T.T. scanner while the
         Venice embed + Supabase round-trip are in flight. -->
    <div class="search-status">
      <Scanner label="Searching recipes" size={0.9} />
    </div>
  {:else if view.kind === 'error'}
    <p class="error" style="padding:0.75rem">
      Search failed: {view.message}
    </p>
  {:else if view.kind === 'scanner-loading'}
    <div class="search-status">
      <Scanner label="Loading recipes" size={0.9} />
    </div>
  {:else if view.kind === 'empty'}
    <p class="subtle recipe-list-empty">
      {#if view.reason === 'back-burner-empty'}
        Nothing on the back burner.
      {:else if view.reason === 'back-burner'}
        {backBurnerHintLabel(cookbook.backBurnerCount)}
        Press the Back-burner chip to see them.
      {:else if view.reason === 'no-recipes-yet'}
        No recipes yet. Use the panel to add one.
      {:else}
        No matches.
      {/if}
    </p>
  {:else}
    {#snippet recipeRow(r: Recipe, opts?: { keyPrefix?: string })}
      <div
        class="row thread-row"
        data-recipe-id={r.id}
        data-recipe-key={opts?.keyPrefix ? `${opts.keyPrefix}:${r.id}` : r.id}
      >
        <button
          class={['thread grow recipe-list-row', { active: route.recipe === r.id }]}
          aria-current={route.recipe === r.id ? 'true' : undefined}
          onclick={() => {
            navigate({ recipe: r.id });
            onSelect?.();
          }}
          title={r.title}
        >
          <span class="recipe-list-title">{r.title}</span>
          {#if r.upcoming || r.favorite}
            <!-- Status glyphs ride at the row's right edge after the
                 title, not before it, so every title shares a common
                 left edge regardless of which marks a row carries.
                 The marks group is flex-shrink:0 and the title takes
                 the slack, so a long title truncates with an ellipsis
                 against the marks rather than pushing them out of the
                 row. -->
            <span class="recipe-list-marks">
              {#if r.upcoming}
                <!-- Cart glyph: the user marked this for the current
                     grocery-shopping cycle. Shown in BOTH the Upcoming
                     section above AND the row's natural spot in the
                     main list, so the user can tell at a glance which
                     "regular" rows are also in the bookmark set. -->
                <span
                  class="recipe-list-upcoming-mark"
                  aria-label="Upcoming"
                  title="Upcoming"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none"
                       stroke="currentColor" stroke-width="2" stroke-linecap="round"
                       stroke-linejoin="round" aria-hidden="true">
                    <circle cx="9" cy="21" r="1" />
                    <circle cx="20" cy="21" r="1" />
                    <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
                  </svg>
                </span>
              {/if}
              {#if r.favorite}
                <!-- Thumbs-up glyph: parallel to the cart - present on
                     the row in BOTH the Favorites section AND its natural
                     slot in the main list, so a favorited row in the main
                     list is visibly marked too. -->
                <span
                  class="recipe-list-favorite-mark"
                  aria-label="Favorite"
                  title="Favorite"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none"
                       stroke="currentColor" stroke-width="2" stroke-linecap="round"
                       stroke-linejoin="round" aria-hidden="true">
                    <path d="M7 11v9H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3z" />
                    <path d="M7 11l4-7a2 2 0 0 1 4 0v4h5a2 2 0 0 1 2 2.4l-2 7A2 2 0 0 1 18 20H7z" />
                  </svg>
                </span>
              {/if}
            </span>
          {/if}
        </button>
      </div>
    {/snippet}

    {#if upcomingRecipes.length > 0}
      <BucketHeader label="Upcoming" />
      {#each upcomingRecipes as r (`upcoming:${r.id}`)}
        {@render recipeRow(r, { keyPrefix: 'upcoming' })}
      {/each}
    {/if}
    {#if favoriteRecipes.length > 0}
      <BucketHeader label="Favorites" flourish={upcomingRecipes.length > 0} />
      {#each favoriteRecipes as r (`favorite:${r.id}`)}
        {@render recipeRow(r, { keyPrefix: 'favorite' })}
      {/each}
    {/if}
    {#if revealed || upcomingRecipes.length > 0 || favoriteRecipes.length > 0}
      <!-- Divider header for the main listing. Without it, the main
           list would visually run into whichever section is directly
           above. In the default view it only shows when at least one
           bucket section is present - otherwise the main list IS the
           whole listing and a header would just be noise. In the
           revealed view it renders unconditionally: the header IS
           the explanation of what the (possibly empty) list under it
           is, and the common revealed case is zero bucket sections.
           The label swaps to "Back burner" there. The flourish lands
           above this header because at least one prior section is in
           play. -->
      <BucketHeader label={mainListHeaderLabel(revealed)} flourish />
    {/if}
    {#each visibleRecipes as r (r.id)}
      {@render recipeRow(r)}
    {/each}
    {#if !searching && cookbook.hasMore}
      <!-- Infinite-scroll sentinel for the "All recipes" list. Only in
           browse mode - an active search returns a capped, unpaged set,
           so there's nothing more to fetch. The action fires
           loadMoreRecipes when this scrolls into view; the store guards
           against re-entrancy so a fast scroll can't double-fetch. -->
      <div
        class="recipe-list-sentinel"
        {@attach infiniteScroll({ onHit: () => app.supabase && loadMoreRecipes(app.supabase) })}
        aria-hidden="true"
      >
        {#if cookbook.loadingMore}
          <Scanner label="Loading more recipes" size={0.85} />
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .recipe-list-controls {
    display: flex;
    gap: 0.35rem;
    align-items: center;
    padding: 0.4rem 0.6rem;
    /* Space below the search row so the first recipe row doesn't crowd
       the search input. Mirrors the chats / memories / wiki tabs. */
    margin-bottom: 0.5rem;
  }
  .recipe-list-controls .sidebar-search-input {
    flex: 1;
    min-width: 0;
  }
  /* Topic-filter row. Sits below the search row and aligns to the
     same content gutters: the controls row's padding-x is 0.6rem, so
     this row's margin-x matches so the Topics trigger's left and
     right edges line up with the search input's left edge and the
     Recent dropdown's right edge respectively. Mirrors
     `.memory-list-topics`. Negative margin-top tucks the trigger
     close under the controls row; bottom margin separates from the
     first listing entry. */
  .recipe-list-topics {
    margin: -0.3rem 0.6rem 0.5rem;
    flex-shrink: 0;
  }
  .recipe-sort-label {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }
  .recipe-sort {
    padding: 0.3rem 0.4rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg);
    color: var(--text);
    font: inherit;
    font-size: 0.8rem;
  }
  .recipe-back-burner-chip {
    appearance: none;
    padding: 0.35rem 0.55rem;
    background: var(--bg-2);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }
  .recipe-back-burner-chip:hover {
    background: var(--surface);
  }
  .recipe-back-burner-chip:focus-visible {
    outline: none;
    border-color: var(--accent);
    box-shadow: var(--focus-ring);
  }
  .recipe-back-burner-chip.pressed {
    border-color: var(--accent);
    color: var(--accent);
  }
  .recipe-list-empty {
    padding: 0.75rem;
  }
  /* Single-line recipe row: title fills the row from a common left
     edge, status marks ride at the right. */
  .recipe-list-row {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 0.3rem;
  }
  .recipe-list-title {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    /* flex:1 + min-width:0 lets the title consume the row's slack and
       truncate with an ellipsis against the marks, instead of letting
       its intrinsic width shove the marks past the row's right edge. */
    flex: 1;
    min-width: 0;
  }
  /* Right-aligned group holding the status glyphs (cart, thumbs-up).
     flex-shrink:0 keeps the marks at full size while the title
     truncates to make room. */
  .recipe-list-marks {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    flex-shrink: 0;
  }
  /* Cart glyph for any upcoming recipe. Tinted with --accent so it
     reads as a "marked" affordance against the rest of the row. The
     mark appears on the row in BOTH the Upcoming section above and the
     main listing below so the user can spot at a glance which
     "regular" rows are also bookmarked. */
  .recipe-list-upcoming-mark {
    display: inline-flex;
    align-items: center;
    color: var(--accent);
  }
  /* Thumbs-up glyph for favorited rows. Parallel to the upcoming
     mark; sits to the right of it when a row is flagged for both
     (cart, then thumbs-up). Same accent tint so the row reads as
     "marked" without picking a competing color. */
  .recipe-list-favorite-mark {
    display: inline-flex;
    align-items: center;
    color: var(--accent);
  }
  /* Pagination sentinel. Needs a little height so the
     IntersectionObserver has a real box to catch as it nears the
     viewport; the Scanner (when loadingMore) gives it visible
     feedback, otherwise it's an empty spacer at the list tail. */
  .recipe-list-sentinel {
    min-height: 1px;
    padding: 0.5rem 0;
  }
</style>
