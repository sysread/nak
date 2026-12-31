<script lang="ts">
  /*
   * ActivityCard - the collapsed wrapper for one tool card's
   * machinery: a single completion round, or several consecutive
   * rounds of one user turn merged into one card (the merge lives in
   * src/lib/ui/message-blocks.ts; this component just takes the
   * concatenated call list, the merged result map, and the round
   * count). Replaces the old always-expanded ToolCalls card: a
   * single summary line (count phrase + duration pill + chevron -
   * no status glyph, no bookkeeping counts; per-call status lives on
   * the rows inside the expanded body, and the merged-round count +
   * failed-call note render at the top of that expanded body) that
   * expands in place into the round's
   * reasoning trace and the per-call rows. The collapsed shapes and
   * transitions are pinned by the state matrix in
   * docs/dev/plans/activity-card-plan.md; the summary builder is the
   * pure module src/lib/ui/activity-summary.ts.
   *
   *   memory_search ×2, wiki_search        [800 ms] [▾]
   *
   *   (in flight, the duration ticks on its own line beneath:)
   *   Searching your memories for the dishwasher notes
   *   [1,900 ms]
   *
   * Collapsed by default, always - including at the round-handoff
   * moment (the old round-handoff pin that delivered panels open is
   * retired). A tap is sticky: no automation opens or closes the card
   * after delivery. While the round's calls are still dispatching the
   * summary stays live (the current activity sentence ticking over,
   * with the running duration on its own line beneath - the liveness
   * cue the status glyph used to carry), so the collapsed card still
   * reads as "working".
   *
   * Per-call rows keep their own expand/collapse (arguments + result
   * detail panels), unchanged from the ToolCalls card this component
   * replaces. The round's reasoning renders as its own
   * collapsed-by-default disclosure row at the top of the expanded
   * body - the same button + chevron idiom as the per-call rows,
   * with ReasoningPanel's block-quote body treatment. Reasoning
   * lives here only on tool rounds; plain assistant rows keep the
   * standalone ReasoningPanel.
   *
   * Status sources (per call, via statusFor):
   *   - In-session calls have a timings entry (startedAt + endedAt +
   *     error flag) - that's how we know duration and the live ticker.
   *   - Replayed history (no timings) parses the result content - a
   *     payload with an `error` key renders as failure.
   *   - Orphaned calls (no timings and no result, or an open timing
   *     once the session is idle) are cut-off leftovers; parent
   *     signals via `sending === false`. A result row landing late
   *     (server-side dispatch outlives a Stop) reclassifies the card
   *     reactively from the row's content.
   *
   * Timings disappear on navigation (they're in-memory, owned by
   * Chat.svelte); reopening a conversation shows the collapsed
   * summary without the pill. That's intentional - historical
   * latency wasn't worth persisting.
   */
  import { cubicOut } from 'svelte/easing';
  import type { OpenAIToolCall } from '$lib/tools';
  import type { Message } from '$lib/supabase';
  import Markdown from './Markdown.svelte';
  import { clickShouldCollapse, clickShouldCollapseCard } from '$lib/ui/collapse-click';
  import { safeSlide } from '$lib/ui/safe-slide';
  import {
    activityFor,
    DEFAULT_DETAIL_VIEW,
    durationPill,
    flipDetailView,
    formattersFor,
    renderArgs,
    renderResult,
    statusFor,
    type CallTiming,
    type DetailView,
  } from '$lib/ui/tool-calls';
  import { buildActivitySummary, collapsedTimerLine, hasReasoning } from '$lib/ui/activity-summary';

  interface Props {
    /** The tool_calls array from the assistant message that invoked them. */
    calls: OpenAIToolCall[];
    /** Persisted tool-result rows, keyed by their tool_call_id. */
    resultsByCallId: Record<string, Message>;
    /** Session-local timings for in-flight / recently-completed calls. */
    timings: Record<string, CallTiming>;
    /**
     * Monotonic "now" value the parent ticks while any call in the
     * whole message list is in flight. Drives the live ms counter;
     * doesn't advance when everything is idle, so we're not chewing
     * through frames on static history.
     */
    nowMs: number;
    /**
     * True iff the chat session is actively streaming right now. Used
     * to distinguish "still in flight" from "stream died and never
     * produced a result" - a call with no timing and no result reads
     * as pending while a turn is running (brief window before the
     * first onToolStart fires) and as errored once the session is
     * idle (orphaned cutoff).
     */
    sending: boolean;
    /**
     * The round's reasoning trace (assistant row's `reasoning`).
     * Rendered inside the expanded body as a collapsed-by-default
     * disclosure row (the card's per-call-row idiom). Absent on
     * rounds that didn't think. The collapsed summary shows only
     * the "thought" entry (a count, never the text), so history
     * renders keep the promise too.
     */
    reasoning?: string | null;
    /**
     * How many completion rounds this card merged (1 for a
     * single-round card). Above 1 the expanded body's top line says
     * so - the collapsed row never carries the count.
     */
    roundCount?: number;
  }
  let {
    calls,
    resultsByCallId,
    timings,
    nowMs,
    sending,
    reasoning = null,
    roundCount = 1,
  }: Props = $props();

  // Card-level expand/collapse. Internal on purpose - no caller pins
  // it: delivered cards start collapsed and only the user opens them.
  let open = $state(false);

  // The reasoning disclosure inside the expanded body. Collapsed by
  // default and sticky like the card itself: nothing opens or closes
  // it after delivery - the user's taps are the only driver.
  let reasoningOpen = $state(false);

  // Per-call detail expansion within the expanded body. Keyed by
  // call.id so a row's mode survives collapse/expand of the CARD
  // (Svelte destroys the {#if open} subtree; the state maps live on
  // the component, not the DOM).
  let expanded = $state<Record<string, boolean>>({});
  let viewMode = $state<Record<string, DetailView>>({});

  const summary = $derived(
    buildActivitySummary(calls, resultsByCallId, timings, sending, nowMs, reasoning)
  );

  // The expanded body's top line: the bookkeeping counts that left
  // the collapsed row (merged-round count, failed-call note). Null
  // when a single-round card has nothing failed - the line vanishes
  // rather than rendering empty. The failed part keeps its danger
  // color; the separator is muted.
  const expandedMeta = $derived.by(() => {
    const parts: { text: string; failed?: boolean }[] = [];
    if (roundCount > 1) parts.push({ text: `${roundCount} rounds` });
    if (summary.failedNote) parts.push({ text: summary.failedNote, failed: true });
    return parts;
  });

  // The live tick: while the stretch is in flight the running
  // duration leaves the tail and takes its own line beneath the
  // summary (collapsedTimerLine - null once nothing is pending, so
  // settled cards fall back to the tail pill as shipped).
  const timerLine = $derived(collapsedTimerLine(summary));

  function toggle(callId: string): void {
    expanded[callId] = !expanded[callId];
  }

  function flipView(callId: string): void {
    const current = viewMode[callId] ?? DEFAULT_DETAIL_VIEW;
    viewMode[callId] = flipDetailView(current);
  }
</script>

<div class={['tool-calls activity-card', { 'card-open': open }]}>
  <button
    type="button"
    class="activity-summary"
    onclick={() => (open = !open)}
    aria-expanded={open}
    aria-label={open ? 'Hide tool activity' : 'Show tool activity'}
    title={open ? 'Hide tool activity' : 'Show tool activity'}
  >
    <!-- The collapsed row is the tool summary ALONE: no status glyph
         (the card-level status is redundant with the per-call rows'
         own glyphs inside the expanded body, and the glyph's fixed
         width budget flipped borderline enumerations into wrapping
         the tail to a second line on phones - measured 390px: a
         40-char summary fits one line only without it) and no
         bookkeeping counts (rounds + failed render at the top of the
         expanded body). While the stretch is in flight the running
         duration ticks on its OWN line beneath (the liveness cue the
         status glyph used to carry); once settled the pill returns
         to the tail. -->
    <!-- The phrase (count list or live activity sentence) takes the
         remaining width and wraps freely; the pill + chevron group
         wraps as ONE unit to a second line on narrow viewports
         instead of squeezing the phrase. -->
    <span class="activity-phrase">{summary.phrase}</span>
    <span class="activity-tail">
      {#if summary.pill && !timerLine}
        <span class="tool-pill">{summary.pill}</span>
      {/if}
      <span class="tool-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
    </span>
    {#if timerLine}
      <span class="activity-timer">
        <span class="tool-pill">{timerLine}</span>
      </span>
    {/if}
  </button>
  {#if open}
    <!-- safeSlide, not the raw `slide` transition: the summary state
         can flip while the chat shell is display:none behind an open
         modal, where plain slide measures NaN height and floods the
         console - see src/lib/ui/safe-slide.ts. -->
    <!-- Clicking anywhere on the expanded body collapses the CARD -
         a long round pushes the summary row far off-screen, so
         collapsing from the bottom shouldn't require scrolling back
         up. The guard leaves the per-call row toggles, the view-mode
         toggle, links in markdown-rendered results, and the
         drag-selection that ends a copy operation to their own
         behavior. Pointer convenience only: the summary button above
         stays the accessible, keyboard-reachable toggle. -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="activity-body"
      title="Click to collapse"
      transition:safeSlide={{ duration: 220, easing: cubicOut }}
      onclick={(event) => {
        if (!clickShouldCollapseCard(event.target, window.getSelection())) return;
        open = false;
      }}
    >
      <!-- The bookkeeping counts that left the collapsed row: the
           merged-round count and the failed-call note, at the top of
           the expanded body. Present only when there is something to
           say (multi-round, or a failure). Clicking it collapses the
           card like any other plain body area. -->
      {#if expandedMeta.length > 0}
        <p class="activity-meta">
          {#each expandedMeta as part, i (part.text)}
            {#if i > 0}<span class="activity-meta-sep">&nbsp;·&nbsp;</span>{/if}
            <span class={{ 'activity-failed': part.failed }}>{part.text}</span>
          {/each}
        </p>
      {/if}
      {#if hasReasoning(reasoning)}
        <!-- The round's reasoning as a collapsed-by-default disclosure
             row: the card's per-call-row idiom (button + chevron +
             {#if} body), NOT ReasoningPanel's auto-managed panel -
             inside the card nothing drives it but the user's taps.
             Same block-quote body treatment as ReasoningPanel's. -->
        <button
          type="button"
          class={['tool-call-row', { open: reasoningOpen }]}
          onclick={() => (reasoningOpen = !reasoningOpen)}
          aria-expanded={reasoningOpen}
        >
          <span class="tool-call-summary">
            <span class="tool-name">Reasoning</span>
            <span class="tool-chevron" aria-hidden="true">{reasoningOpen ? '▾' : '▸'}</span>
          </span>
        </button>
        {#if reasoningOpen}
          <!-- The disclosure is a self-collapsing panel: a plain click
               collapses the ROW and nothing else. stopPropagation is
               the disclosure boundary - the card body's collapse
               handler must never see this click (a card collapse on
               the same click races the row's state change and reads
               as a flash, then nothing expands). The card body's
               guard carries the same exemption as a second belt
               (clickShouldCollapseCard) so a guard evolution can't
               reintroduce the race. Drag-selections are left alone
               (clickShouldCollapse). -->
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <blockquote
            class="activity-reasoning"
            title="Click to collapse"
            onclick={(event) => {
              if (clickShouldCollapse(event.target, window.getSelection())) {
                event.stopPropagation();
                reasoningOpen = false;
              }
            }}
          >
            {reasoning}
          </blockquote>
        {/if}
      {/if}
      {#each calls as call (call.id)}
        {const status = $derived(statusFor(call.id, timings, resultsByCallId, sending))}
        {const isOpen = $derived(expanded[call.id] === true)}
        {const activity = $derived(activityFor(call))}
        {const pill = $derived(durationPill(call.id, timings, nowMs))}
        <div class="tool-call">
          <button
            type="button"
            class={['tool-call-row', { open: isOpen }]}
            onclick={() => toggle(call.id)}
            aria-expanded={isOpen}
          >
            {#if activity}
              <span class="tool-activity">{activity}</span>
            {/if}
            <span class="tool-call-summary">
              <span class="tool-status status-{status}" aria-hidden="true">
                {#if status === 'pending'}
                  ↻
                {:else if status === 'ok'}
                  ✓
                {:else}
                  ✗
                {/if}
              </span>
              {#if activity}
                <span class="tool-name-sub">{call.function.name}</span>
              {:else}
                <span class="tool-name">{call.function.name}</span>
              {/if}
              {#if pill}
                <span class="tool-pill">{pill}</span>
              {/if}
              <span class="tool-chevron" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
            </span>
          </button>
          {#if isOpen}
            {const view = $derived(viewMode[call.id] ?? DEFAULT_DETAIL_VIEW)}
            {const formatters = $derived(formattersFor(call.function.name))}
            <div
              class="tool-detail"
              title="Click to collapse"
              onclick={(event) => {
                if (clickShouldCollapse(event.target, window.getSelection())) {
                  toggle(call.id);
                }
              }}
            >
              <div class="tool-detail-header">
                <h3 class="tool-detail-label">arguments</h3>
                <button
                  type="button"
                  class="tool-detail-view-toggle"
                  onclick={() => flipView(call.id)}
                  aria-label="Switch tool-call view"
                >
                  view: {view === 'markdown' ? 'json' : 'pretty'}
                </button>
              </div>
              <Markdown content={renderArgs(call, view, formatters)} />
              <h3 class="tool-detail-label">result</h3>
              <Markdown content={renderResult(call.id, resultsByCallId, view, formatters)} />
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
