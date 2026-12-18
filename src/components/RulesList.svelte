<script lang="ts">
  /*
   * Sidebar rules listing. Shown in the left drawer when the Rules
   * tab is active. Owns the search input - bound to `rulesStore.query`
   * so the panel-side list filters in lock-step. Rows show the
   * statement snippet plus a confidence chip, and gray out when the
   * rule is paused (enabled=false never fires).
   *
   * Click on a row sets `route.rule` so the main panel shows that
   * one rule's full card (statement, situation, rationale, edit /
   * confirm / disconfirm / enable / delete controls). The sidebar's
   * job is "browse + select"; the panel's job is "show the picked
   * one in detail".
   *
   * Search is the same debounced semantic-search pipeline a semantic
   * query runs anywhere else - see `searchRulesSemantic` in
   * `$lib/rules`. Drives `runRulesSearch` on the store.
   */
  import { app } from '$lib/state.svelte';
  import { route, navigate } from '$lib/routing.svelte';
  import {
    rulesStore,
    runRulesSearch,
    loadMoreRules,
  } from '$lib/rules-store.svelte';
  import { SEARCH_DEBOUNCE_MS, emptyMessage, rowSnippet } from '$lib/ui/rules-list';
  import { candidateChipLabel, confidenceChipLabel } from '$lib/ui/rules';
  import { infiniteScroll } from '$lib/actions/infinite-scroll';
  import Scanner from './Scanner.svelte';

  // Parent (Chat shell) passes a callback that dismisses the mobile
  // drawer once the panel has navigated to the chosen rule. Optional
  // so the component is still usable in contexts that don't own a
  // drawer.
  interface Props {
    onSelect?: () => void;
  }
  const { onSelect }: Props = $props();

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Re-run the semantic search whenever the bound query changes. Reads
  // `rulesStore.query` reactively so a keystroke in EITHER the
  // sidebar input or any other binding feeds the same search.
  $effect(() => {
    // Read the dependencies up front so the effect re-runs on changes.
    const _q = rulesStore.query;
    void _q;
    if (!app.supabase) return;
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!app.supabase) return;
      void runRulesSearch(app.supabase);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    };
  });

  function pickRule(id: string): void {
    navigate({ rule: id });
    onSelect?.();
  }
</script>

<div class="recipe-drawer-list">
  <div class="rules-list-controls">
    <input
      type="search"
      name="rule-search"
      class="sidebar-search-input"
      placeholder="Search rules"
      aria-label="Search rules"
      bind:value={rulesStore.query}
      autocomplete="off"
      spellcheck="false"
    />
  </div>
  {#if rulesStore.loading && rulesStore.results.length === 0}
    <p class="subtle" style="padding:0.75rem">Loading rules...</p>
  {:else if rulesStore.error}
    <p class="error" style="padding:0.75rem">
      Couldn't load rules: {rulesStore.error}
    </p>
  {:else if rulesStore.results.length === 0}
    <p class="subtle" style="padding:0.75rem">
      {emptyMessage(rulesStore.query)}
    </p>
  {:else}
    {#each rulesStore.results as r (r.id)}
      <div class="row thread-row" data-rule-id-link={r.id}>
        <button
          class="thread grow"
          class:active={route.rule === r.id}
          class:rule-paused={!r.enabled}
          aria-current={route.rule === r.id ? 'true' : undefined}
          onclick={() => pickRule(r.id)}
          title={r.enabled
            ? r.statement
            : `${r.statement} (paused - not firing)`}
        >
          <span class="rules-list-statement">{rowSnippet(r.statement)}</span>
          {#if candidateChipLabel(r.status)}
            <!-- Mined-candidate marker: tells the user this row waits
                 on their drawer approval (the capture worker's flow). -->
            <span class="rules-list-candidate">{candidateChipLabel(r.status)}</span>
          {/if}
          <span
            class="subtle rules-list-confidence"
            title={r.enabled
              ? `confidence ${Math.round(r.confidence * 100)}%`
              : `confidence ${Math.round(r.confidence * 100)}% (paused)`}
          >{confidenceChipLabel(r.confidence)}</span>
        </button>
      </div>
    {/each}
    {#if rulesStore.hasMore}
      <!-- Infinite-scroll sentinel for the browse list. hasMore is
           forced false during a search (capped, unpaged), so this only
           appears in the empty-query regime. -->
      <div
        class="rules-list-sentinel"
        use:infiniteScroll={{ onHit: () => app.supabase && loadMoreRules(app.supabase) }}
        aria-hidden="true"
      >
        {#if rulesStore.loadingMore}
          <Scanner label="Loading more rules" size={0.85} />
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  /* Mirrors `.memory-list-controls` so the search bar reads as the
     same visual element across the drawer tabs. The bottom margin
     is the only separator between the search row and the listing rows
     below - no rule line. */
  .rules-list-controls {
    display: flex;
    gap: 0.35rem;
    align-items: center;
    padding: 0.4rem 0.6rem;
    /* Space below the search row so the first rule row doesn't crowd
       the search input. Mirrors the chats / memories / recipes tabs. */
    margin-bottom: 0.5rem;
  }
  /* Load-bearing: src/lib/ui/sidebar-search-focus.ts duck-types this
     class (classList.contains) to collapse the mobile drawer's nav
     while the search box holds focus, which is what lifts the input
     above the on-screen keyboard. Do not rename without touching that
     helper. */
  .rules-list-controls .sidebar-search-input {
    flex: 1;
    min-width: 0;
  }
  /* Single-line rule row: statement snippet, trailing confidence
     chip. The snippet carries the row; the chip lets the user scan
     evidence strength without opening anything. */
  .rules-list-statement {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .rules-list-confidence {
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  /* Pending-candidate marker: a small accent chip between the
     statement and the confidence chip. Accent (not gray) on purpose -
     this row is ASKING for the user's review, and gray reads as
     "inactive", the paused vocabulary. */
  .rules-list-candidate {
    flex-shrink: 0;
    font-size: 0.72rem;
    color: var(--accent, currentColor);
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 0.05rem 0.4rem;
  }
  /* Pagination sentinel - a small box at the list tail the
     IntersectionObserver can catch as it nears the viewport. */
  .rules-list-sentinel {
    min-height: 1px;
    padding: 0.5rem 0;
  }
  /* Paused rows gray out rather than tinting: enabled/disabled is a
     state, not a confidence judgment, and gray reads as "inactive"
     everywhere else in the app. The confidence chip stays readable -
     the rule's evidence history survives the pause (D8: disabled rows
     render gray and stay editable). */
  .thread.rule-paused:not(.active) {
    opacity: 0.55;
  }
</style>
