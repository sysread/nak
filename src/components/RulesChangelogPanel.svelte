<script lang="ts">
  /*
   * Inline rules changelog. Mounted in the Rules panel's no-selection
   * branch as the default surface when the drawer tab is open but no
   * rule is picked (the MemoryChangelogPanel twin's role - the
   * history-first default is the plan's state matrix). Renders the
   * user's rules_changelog table - one row per content write or
   * explicit signal (create / update / delete / confirm /
   * disconfirm; fires are NOT logged here, they ride the rule row's
   * fire_count) - newest first, with "Load more" pagination keyed by
   * created_at.
   *
   * Clicking an entry whose rule still exists fetches that row,
   * upserts it into rulesStore so the detail card can resolve it,
   * then selects it via route.rule. Entries whose rule has been
   * deleted render the statement snapshot as plain text (the
   * "Deleted" chip carries the signal).
   *
   * Holds an in-memory page list; nothing here is persisted across
   * panel teardown, so reopening always fetches the first page
   * fresh. Live refresh: the rule-change bus event (the panel's own
   * writes and Chat.svelte's realtime relay of the chat tool both
   * emit it) reloads the first page, so a write that lands while the
   * panel is open shows up without a manual refresh.
   */
  import { app } from '$lib/state.svelte';
  import { navigate } from '$lib/routing.svelte';
  import { onRuleChange } from '$lib/rule-events';
  import { upsertRuleRow } from '$lib/rules-store.svelte';
  import type { RuleChangelogEntry } from '$lib/supabase';
  import {
    PAGE_SIZE,
    canOpenRule,
    formatChangelogStamp,
    isExhausted,
    kindLabel,
    rulesSizeDelta,
  } from '$lib/ui/rules-changelog-panel';

  let entries = $state<RuleChangelogEntry[]>([]);
  let loading = $state(true);
  let loadingMore = $state(false);
  let error = $state<string | null>(null);
  // True when the last fetched page came back smaller than PAGE_SIZE -
  // i.e. we've reached the tail and "Load more" has nothing to ask for.
  let exhausted = $state(false);

  /**
   * Fetch the first page. Used on mount and on a cross-surface rule
   * change (the chat tool landing a row while the panel is visible).
   * Resets `exhausted` because a fresh write at the head means
   * there's at least one new row even if the tail hadn't changed.
   */
  async function loadFirstPage(): Promise<void> {
    if (!app.supabase) return;
    loading = true;
    error = null;
    try {
      const rows = await app.supabase.listRulesChangelog({ limit: PAGE_SIZE });
      entries = rows;
      exhausted = isExhausted(rows.length);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
  }

  async function loadMore(): Promise<void> {
    if (!app.supabase || loadingMore || exhausted) return;
    const tail = entries[entries.length - 1];
    if (!tail) return;
    loadingMore = true;
    error = null;
    try {
      const rows = await app.supabase.listRulesChangelog({
        limit: PAGE_SIZE,
        before: tail.created_at,
      });
      entries = [...entries, ...rows];
      if (isExhausted(rows.length)) exhausted = true;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loadingMore = false;
    }
  }

  $effect(() => {
    void loadFirstPage();
    // Keep the panel in sync with cross-surface writes while it's
    // mounted. The rule-change event fires from the chat tool's
    // realtime relay and the panel's own writes - any of them could
    // have appended a row.
    const off = onRuleChange(() => {
      void loadFirstPage();
    });
    return () => off();
  });

  async function openRule(ruleId: string): Promise<void> {
    if (!app.supabase) return;
    // The detail card resolves against the fetched row, so upsert it
    // into the store first - a rule outside the current search window
    // would otherwise leave the sidebar without a row to mark active.
    // A row that vanished between listing and click (rare) just falls
    // through to navigate; the panel's open-fetch then reports it
    // missing.
    try {
      const rule = await app.supabase.getRuleById(ruleId);
      if (rule) upsertRuleRow(rule);
    } catch {
      // Best-effort hydration; navigate regardless so the click isn't
      // a dead end.
    }
    navigate({ rule: ruleId });
  }
</script>

<section class="rules-changelog-panel" aria-label="Rules changelog">
  <header class="rules-changelog-header">
    <h2 class="rules-changelog-title">Rules changelog</h2>
  </header>

  {#if loading}
    <p class="subtle">Loading...</p>
  {:else if error}
    <p class="error">{error}</p>
  {:else if entries.length === 0}
    <p class="subtle">
      No rule changes yet. Anything added, edited, deleted, confirmed, or
      disconfirmed - by you or by Nak - lands here with a one-line note.
    </p>
  {:else}
    <ul class="rules-changelog-list">
      {#each entries as entry (entry.id)}
        <!-- Hoisted here because {@const} must be an immediate child of
             the block, not of arbitrary markup inside it. -->
        {@const delta = rulesSizeDelta(entry)}
        <!-- kind- class rides the row as well as the chip so the
             terminal style's left bar (styles.css component deltas)
             can take the action color without reaching into the row's
             children. -->
        <li class="rules-changelog-row kind-{entry.kind}">
          <div class="rules-changelog-row-head">
            <span
              class="rules-changelog-kind kind-{entry.kind}"
              aria-label={kindLabel(entry.kind)}
              title={kindLabel(entry.kind)}
            >{kindLabel(entry.kind)}</span>
            {#if canOpenRule(entry)}
              <button
                type="button"
                class="rules-changelog-link"
                onclick={() => openRule(entry.rule_id as string)}
                title="Open this rule"
              >{entry.statement_at_change}</button>
            {:else}
              <!-- Deleted OR rule_id null - render plain. The primitive
                   collapses both gates into one predicate; see
                   canOpenRule's docstring for the rationale. -->
              <span class="rules-changelog-label-gone">
                {entry.statement_at_change}
              </span>
            {/if}
            {#if delta}
              <span
                class="rules-changelog-size"
                class:grew={delta.chars > 0}
                class:shrank={delta.chars < 0}
                class:significant={delta.significant}
                title="Rule statement {delta.chars > 0
                  ? 'grew'
                  : 'shrank'} by {Math.abs(delta.chars).toLocaleString()} characters"
              >{delta.label}</span>
            {/if}
            <time
              class="rules-changelog-stamp"
              datetime={entry.created_at}
            >{formatChangelogStamp(entry.created_at)}</time>
          </div>
          <p class="rules-changelog-message">{entry.message}</p>
        </li>
      {/each}
    </ul>

    {#if !exhausted}
      <div class="rules-changelog-more">
        <button
          type="button"
          onclick={loadMore}
          disabled={loadingMore}
        >
          {loadingMore ? 'Loading...' : 'Load more'}
        </button>
      </div>
    {/if}
  {/if}
</section>

<style>
  .rules-changelog-panel {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .rules-changelog-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.75rem;
    margin-bottom: 0.25rem;
  }
  .rules-changelog-title {
    margin: 0;
    font-size: 1.5rem;
    font-weight: 600;
  }
  .rules-changelog-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .rules-changelog-row {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.75rem 0.9rem;
    background: var(--surface);
  }
  .rules-changelog-row-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.5rem;
    margin-bottom: 0.25rem;
  }
  /* Five kind chips - colored to read at a glance. Green for adds and
     confirms (both are "this rule is earning its keep"), amber for
     edits, red for deletes and disconfirms (both are "distrust
     this"). Each pairs a tint background with a darker border so the
     chip survives both light and dark themes without per-theme
     overrides - the memory changelog's palette, extended to the two
     signal kinds. */
  .rules-changelog-kind {
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 0.1rem 0.4rem;
    border-radius: var(--radius-pill);
    border: 1px solid transparent;
  }
  .rules-changelog-kind.kind-create,
  .rules-changelog-kind.kind-confirm {
    background: color-mix(in srgb, #15803d 15%, transparent);
    border-color: color-mix(in srgb, #15803d 40%, transparent);
    color: #15803d;
  }
  .rules-changelog-kind.kind-update {
    background: color-mix(in srgb, #b45309 15%, transparent);
    border-color: color-mix(in srgb, #b45309 40%, transparent);
    color: #b45309;
  }
  .rules-changelog-kind.kind-delete,
  .rules-changelog-kind.kind-disconfirm {
    background: color-mix(in srgb, #b91c1c 15%, transparent);
    border-color: color-mix(in srgb, #b91c1c 40%, transparent);
    color: #b91c1c;
  }
  /* Size-delta chip. Deliberately quieter than the kind chips - it is a
     secondary signal, and a row with no size change shows nothing here
     at all, so the column is sparse by design. Tabular figures keep the
     numbers from jittering as rows scroll past. Same tint-plus-border
     construction as the kind chips so it survives both themes without
     per-theme overrides. Mirrors the memory panel's chip. */
  .rules-changelog-size {
    font-size: 0.7rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    padding: 0.1rem 0.35rem;
    border-radius: var(--radius-pill);
    border: 1px solid transparent;
    opacity: 0.75;
  }
  /* Growth reads as the direction worth noticing - the statement is
     replayed into the priming fire block, so a row that grew costs
     prompt tokens on every future fire. Shrink is the healthy
     direction and stays visually calm. */
  .rules-changelog-size.grew {
    background: color-mix(in srgb, #b45309 12%, transparent);
    border-color: color-mix(in srgb, #b45309 30%, transparent);
    color: #b45309;
  }
  .rules-changelog-size.shrank {
    background: color-mix(in srgb, #15803d 12%, transparent);
    border-color: color-mix(in srgb, #15803d 30%, transparent);
    color: #15803d;
  }
  /* A big move earns full opacity rather than a different hue - the
     direction is already carried by color. */
  .rules-changelog-size.significant {
    opacity: 1;
  }
  .rules-changelog-link {
    background: none;
    border: none;
    color: var(--link, var(--text));
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
    padding: 0;
    text-align: left;
    /* The statement runs to 400 chars and this flex row's item
       min-width would otherwise refuse to shrink below an unbroken
       run of text, pushing the row off the panel's right edge.
       `anywhere` (not break-word) because it alone shrinks the
       min-content width the flex item sizes from. */
    overflow-wrap: anywhere;
  }
  .rules-changelog-link:hover {
    color: var(--link-hover, var(--text));
  }
  .rules-changelog-label-gone {
    color: var(--muted);
    font-style: italic;
    overflow-wrap: anywhere;
  }
  .rules-changelog-stamp {
    color: var(--muted);
    font-size: 0.8rem;
    margin-left: auto;
    white-space: nowrap;
  }
  .rules-changelog-message {
    margin: 0;
    color: var(--text);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .rules-changelog-more {
    margin-top: 1rem;
    display: flex;
    justify-content: center;
  }
</style>
