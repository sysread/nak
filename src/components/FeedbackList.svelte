<script lang="ts">
  /*
   * Sidebar feedback listing. Shown in the left drawer when the
   * Feedback tab is active (administrator accounts only - Chat.svelte
   * hides the tab otherwise). Owns the search input - bound to
   * `feedbackStore.query` so the panel-side state filters in
   * lock-step. Rows show the title snippet, the kind, and a status
   * chip; the list itself is capped server-side (50 rows / 20 search
   * hits, the route's honest-overflow note surfaced below), so
   * unlike the rules listing there is no infinite scroll.
   *
   * Click on a row sets `route.feedback_report_id` so the main panel
   * shows that report's full view (body, thread, transition history,
   * the governance controls). The sidebar's job is "browse + select";
   * the panel's job is "show the picked one in detail".
   *
   * Search is the route's server-side ILIKE (op=search, the desk's
   * phrase match across ALL statuses - a closed report still counts
   * as existing when checking for a duplicate). Drives
   * `runFeedbackSearch` on the store.
   */
  import { app } from '$lib/state.svelte';
  import { route, navigate } from '$lib/routing.svelte';
  import { feedbackStore, runFeedbackSearch } from '$lib/feedback-store.svelte';
  import {
    SEARCH_DEBOUNCE_MS,
    feedbackEmptyMessage,
    filedDateLabel,
    hasUnseenFeedbackActivity,
    statusChipClass,
    statusChipLabel,
    titleSnippet,
  } from '$lib/ui/feedback';

  // Parent (Chat shell) passes a callback that dismisses the mobile
  // drawer once the panel has navigated to the chosen report. Optional
  // so the component is still usable in contexts that don't own a
  // drawer.
  interface Props {
    onSelect?: () => void;
  }
  const { onSelect }: Props = $props();

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Re-run the search whenever the bound query changes. Reads
  // `feedbackStore.query` reactively so a keystroke in the sidebar
  // input feeds the same search.
  $effect(() => {
    // Read the dependencies up front so the effect re-runs on changes.
    const _q = feedbackStore.query;
    void _q;
    if (!app.supabase) return;
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!app.supabase) return;
      void runFeedbackSearch(app.supabase);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    };
  });

  function pickReport(id: string): void {
    navigate({ feedback_report_id: id });
    onSelect?.();
  }
</script>

<div class="recipe-drawer-list">
  <div class="feedback-list-controls">
    <input
      type="search"
      name="feedback-search"
      class="sidebar-search-input"
      placeholder="Search reports"
      aria-label="Search reports"
      bind:value={feedbackStore.query}
      autocomplete="off"
      spellcheck="false"
    />
  </div>
  {#if feedbackStore.loading && feedbackStore.results.length === 0}
    <p class="subtle" style="padding:0.75rem">Loading reports...</p>
  {:else if feedbackStore.error}
    <p class="error" style="padding:0.75rem">
      Couldn't load reports: {feedbackStore.error}
    </p>
  {:else if feedbackStore.results.length === 0}
    <p class="subtle" style="padding:0.75rem">
      {feedbackEmptyMessage(feedbackStore.query)}
    </p>
  {:else}
    {#each feedbackStore.results as r (r.id)}
      <!-- GitHub-issues-style row: leading status dot + title on the
           top line, the status word / kind / filed date as the meta
           line (the report's framing ask, 2026-12-18). -->
      <div class="row thread-row" data-feedback-id-link={r.id}>
        <button
          class="thread grow feedback-issue-row"
          class:active={route.feedback_report_id === r.id}
          aria-current={route.feedback_report_id === r.id ? 'true' : undefined}
          onclick={() => pickReport(r.id)}
          title={`${r.title} - filed ${filedDateLabel(r.created_at)}`}
        >
          <span class="feedback-issue-top">
            <span
              class="feedback-status-dot {statusChipClass(r.status) ?? ''}"
              aria-hidden="true"
            ></span>
            <span class="feedback-list-title">{titleSnippet(r.title)}</span>
            {#if hasUnseenFeedbackActivity(r.id, feedbackStore.unseenReportIds)}
              <span
                class="feedback-unseen-dot"
                title="New activity"
                aria-label="New activity"
              ></span>
            {/if}
          </span>
          <span class="feedback-issue-meta">
            <span class="feedback-issue-status {statusChipClass(r.status) ?? ''}">
              {statusChipLabel(r.status) ?? 'Unknown'}
            </span>
            <span class="subtle">{r.kind}</span>
            <span class="subtle">filed {filedDateLabel(r.created_at)}</span>
          </span>
        </button>
      </div>
    {/each}
    {#if feedbackStore.note}
      <p class="subtle" style="padding:0.4rem 0.75rem">{feedbackStore.note}</p>
    {/if}
  {/if}
</div>

<style>
  /* Mirrors `.rules-list-controls` so the search bar reads as the
     same visual element across the drawer tabs. The bottom margin
     is the only separator between the search row and the listing rows
     below - no rule line. */
  .feedback-list-controls {
    display: flex;
    gap: 0.35rem;
    align-items: center;
    padding: 0.4rem 0.6rem;
    /* Space below the search row so the first report row doesn't
       crowd the search input. Mirrors the chats / rules tabs. */
    margin-bottom: 0.5rem;
  }
  /* Load-bearing: src/lib/ui/sidebar-search-focus.ts duck-types this
     class (classList.contains) to collapse the mobile drawer's nav
     while the search box holds focus, which is what lifts the input
     above the on-screen keyboard. Do not rename without touching that
     helper. */
  .feedback-list-controls .sidebar-search-input {
    flex: 1;
    min-width: 0;
  }
  /* Issues-list row content: title snippet, then the meta line. The
     snippet carries the row; the meta vocabulary (status word, kind,
     filed date) lets the user scan the queue's shape without opening
     anything. */
  .feedback-list-title {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  /* Issues-list row: two lines (dot + title; status word / kind /
     date). The status dot takes its tint from the same
     feedback-status-* color classes the chips use - currentColor on
     the background keeps one color vocabulary. */
  .feedback-issue-row {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    align-items: stretch;
  }
  .feedback-issue-top {
    display: flex;
    gap: 0.45rem;
    align-items: center;
    min-width: 0;
  }
  .feedback-status-dot {
    flex: 0 0 auto;
    width: 0.55rem;
    height: 0.55rem;
    border-radius: var(--radius-pill);
    background: currentColor;
    opacity: 0.85;
  }
  /* The unseen-activity dot (live updates over the log relay): an
     accent tick at the row's right edge - a report the desk touched
     while it was not open carries one until it is opened again.
     Deliberately its own color axis (accent, not the status tints):
     status color is semantic, this one is attention. */
  .feedback-unseen-dot {
    flex: 0 0 auto;
    margin-left: auto;
    width: 0.45rem;
    height: 0.45rem;
    border-radius: var(--radius-round);
    background: var(--accent);
  }
  .feedback-issue-meta {
    display: flex;
    gap: 0.5rem;
    align-items: baseline;
    padding-left: 1rem; /* Aligns the meta line under the title, past the dot. */
  }
  .feedback-issue-status {
    font-size: 0.72em;
    font-weight: 600;
  }
  /* Status colors (tint the dot + the status word): open reads as
     "needs attention" (warn); in_progress is the default text color
     (being worked needs no tint); done is ok; wontfix mutes -
     resolved-by-decision, not success. */
  .feedback-status-open {
    color: var(--warn, #eab308);
  }
  .feedback-status-done {
    color: var(--ok, #22c55e);
  }
  .feedback-status-wontfix {
    color: var(--text-muted, inherit);
  }
</style>
