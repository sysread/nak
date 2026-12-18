<script lang="ts">
  /*
   * Feedback panel - the main-panel surface for the Feedback drawer
   * tab. Mounted when `drawerTab === 'feedback'` (administrator
   * accounts only; Chat.svelte hides the tab and refuses this panel
   * otherwise). Twin of Rules.svelte: the sidebar `FeedbackList` is
   * the browse surface, this panel renders one report at a time keyed
   * by `route.feedback_report_id`, and with no selection it renders
   * the landing surface (the filing hint).
   *
   * A small state machine over `route.feedback_report_id` plus a
   * local filing flag; the surface decision is `feedbackPanelSurface`
   * (pure, tested) and this file is the reactive wire-up:
   *
   *   - landing : the queue hint + the File report button
   *   - file    : the filing form (kind / title / body / tool name)
   *   - detail  : the open report - body, the reply thread with
   *               author labels, the transition history, and the
   *               reply / close / reopen controls
   *
   * All IO rides the /feedback route through the facade proxy (D1:
   * the browser never touches the zero-policy tables); the store owns
   * the fetch/mutation discipline, including the close/reopen
   * lost-race refetch. There is no realtime: the desk's moves land
   * here on the next load or the top-bar Refresh action (D1's
   * poll-on-open posture).
   */
  import { app } from '$lib/state.svelte';
  import { route, navigate } from '$lib/routing.svelte';
  import {
    feedbackStore,
    loadFeedbackReport,
    runFeedbackSearch,
    fileFeedbackReport,
    replyToFeedbackReport,
    closeFeedbackReport,
    reopenFeedbackReport,
  } from '$lib/feedback-store.svelte';
  import {
    MAX_FEEDBACK_BODY_CHARS,
    MAX_FEEDBACK_REPLY_BODY_CHARS,
    MAX_FEEDBACK_STATUS_NOTE_CHARS,
    MAX_FEEDBACK_TITLE_CHARS,
    MAX_FEEDBACK_TOOL_NAME_CHARS,
    FEEDBACK_KINDS,
  } from '$lib/feedback';
  import {
    actorLabel,
    authorLabel,
    feedbackActionNotice,
    feedbackFileFormError,
    feedbackGovernFormError,
    feedbackPanelSurface,
    feedbackReplyFormError,
    filedDateLabel,
    statusChipClass,
    statusChipLabel,
    type FeedbackAction,
    type FeedbackActionState,
    type FeedbackPanelSurface,
  } from '$lib/ui/feedback';

  interface Props {
    /**
     * Top-bar File-report button in Chat.svelte flips this to true;
     * the panel opens the filing form and resets the flag.
     * `$bindable` so the reset is visible to the parent without a
     * dedicated callback prop (the wiki panel's trigger pattern).
     */
    triggerFileView?: boolean;
  }
  let { triggerFileView = $bindable(false) }: Props = $props();

  // Watch the top-bar trigger: open the filing form (clearing any
  // open report, per startFile) and reset the flag for the next click.
  $effect(() => {
    if (!triggerFileView) return;
    triggerFileView = false;
    startFile();
  });

  // --- Open-report fetch (the route watch) --------------------------

  $effect(() => {
    const id = route.feedback_report_id;
    const supabase = app.supabase;
    if (!id || !supabase) return;
    void loadFeedbackReport(supabase, id);
  });

  // Initial list load. The sidebar runs its own debounced search on
  // every query change; this effect only fires the very first
  // list-fetch when the panel mounts (deep-link landings included).
  // The store's `loaded`-gate stops an empty queue from re-firing
  // forever.
  $effect(() => {
    if (!app.supabase) return;
    if (feedbackStore.loaded || feedbackStore.loading) return;
    void runFeedbackSearch(app.supabase);
  });

  // --- Panel surface + ephemeral form state -------------------------

  let filing = $state(false);
  const surface = $derived<FeedbackPanelSurface>(
    feedbackPanelSurface(route.feedback_report_id, filing)
  );

  // Filing form fields. kind seeds to 'bug' - the most common report
  // the intake flow files.
  let formKind = $state<string>('bug');
  let formTitle = $state('');
  let formBody = $state('');
  let formToolName = $state('');

  // Reply draft + the govern strip (close/reopen). The strip's note
  // field is its own: a close's "why" should not pre-fill from an
  // abandoned reply draft (the rules panel's delete-message split).
  let replyBody = $state('');
  let governMode = $state<'idle' | 'close' | 'reopen'>('idle');
  let governResolution = $state<'done' | 'wontfix'>('done');
  let governNote = $state('');

  let actionStatus = $state<FeedbackActionState>({ kind: 'idle' });

  // Per-action success copy for the notice line.
  const DONE_TEXT: Record<FeedbackAction, string> = {
    file: 'Report filed.',
    reply: 'Reply posted.',
    close: 'Report closed.',
    reopen: 'Report reopened.',
  };

  const actionNotice = $derived(feedbackActionNotice(actionStatus, DONE_TEXT));

  function clearForms(): void {
    formKind = 'bug';
    formTitle = '';
    formBody = '';
    formToolName = '';
    replyBody = '';
    governMode = 'idle';
    governResolution = 'done';
    governNote = '';
  }

  // Route teardown: a navigation TO a report row discards unsaved
  // panel state - same semantics as the Rules panel's route-watch
  // reset. Only real navigations count (id changes), so the panel's
  // own post-mutation route writes don't clobber their state.
  let lastRoutedReport: string | null = null;
  $effect(() => {
    const id = route.feedback_report_id;
    const prev = lastRoutedReport;
    lastRoutedReport = id;
    if (id === null || id === prev) return;
    filing = false;
    actionStatus = { kind: 'idle' };
    clearForms();
  });

  function startFile(): void {
    // Clear a stale routed id so the form is the whole surface and
    // Cancel returns to a clean landing (the Rules startCreate shape).
    if (route.feedback_report_id) navigate({ feedback_report_id: null });
    filing = true;
    actionStatus = { kind: 'idle' };
    clearForms();
  }

  function cancelFile(): void {
    filing = false;
    clearForms();
    actionStatus = { kind: 'idle' };
  }

  function openGovern(mode: 'close' | 'reopen'): void {
    governMode = mode;
    governResolution = 'done';
    governNote = '';
    replyBody = '';
    actionStatus = { kind: 'idle' };
  }

  function cancelGovern(): void {
    governMode = 'idle';
    governNote = '';
    if (actionStatus.kind === 'error') actionStatus = { kind: 'idle' };
  }

  // --- Submits -------------------------------------------------------

  async function submitFile(): Promise<void> {
    if (!app.supabase) return;
    const title = formTitle.trim();
    const body = formBody.trim();
    const toolName = formToolName.trim();
    const validationError = feedbackFileFormError({
      kind: formKind,
      title,
      body,
      toolName,
    });
    if (validationError) {
      actionStatus = { kind: 'error', action: 'file', message: validationError };
      return;
    }
    actionStatus = { kind: 'busy', action: 'file' };
    try {
      const saved = await fileFeedbackReport(app.supabase, {
        kind: formKind,
        title,
        body,
        toolName: toolName.length > 0 ? toolName : undefined,
      });
      filing = false;
      clearForms();
      actionStatus = { kind: 'done', action: 'file' };
      // Navigate to the new report; the route-watch fetch loads its
      // detail. Skipped when the user navigated while the write was
      // in flight (the Rules save's cross-flight guard).
      if (route.feedback_report_id === null) {
        navigate({ feedback_report_id: saved.id });
      }
    } catch (err) {
      actionStatus = {
        kind: 'error',
        action: 'file',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function submitReply(): Promise<void> {
    if (!app.supabase || !route.feedback_report_id) return;
    const id = route.feedback_report_id;
    const body = replyBody.trim();
    const validationError = feedbackReplyFormError(body);
    if (validationError) {
      actionStatus = { kind: 'error', action: 'reply', message: validationError };
      return;
    }
    actionStatus = { kind: 'busy', action: 'reply' };
    try {
      await replyToFeedbackReport(app.supabase, id, body);
      replyBody = '';
      actionStatus = { kind: 'done', action: 'reply' };
    } catch (err) {
      actionStatus = {
        kind: 'error',
        action: 'reply',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function submitGovern(): Promise<void> {
    if (!app.supabase || !route.feedback_report_id) return;
    const id = route.feedback_report_id;
    const mode = governMode;
    if (mode === 'idle') return;
    const note = governNote.trim();
    const validationError = feedbackGovernFormError(
      mode === 'close' ? governResolution : null,
      note
    );
    if (validationError) {
      actionStatus = { kind: 'error', action: mode, message: validationError };
      return;
    }
    actionStatus = { kind: 'busy', action: mode };
    try {
      if (mode === 'close') {
        await closeFeedbackReport(app.supabase, id, governResolution, note);
      } else {
        await reopenFeedbackReport(app.supabase, id, note);
      }
      // The store's quiet refetch already landed the new status /
      // transition history; collapse the strip.
      governMode = 'idle';
      governNote = '';
      actionStatus = { kind: 'done', action: mode };
    } catch (err) {
      // Leave the strip open with the error - the user can retry or
      // cancel. A lost race lands here too, with the refetched
      // report now showing the desk's status behind the message.
      actionStatus = {
        kind: 'error',
        action: mode,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
</script>

<section class="feedback-panel" aria-label="Feedback">
  <div class="feedback-body">
    {#if feedbackStore.error}
      <p class="error">{feedbackStore.error}</p>
    {/if}

    {#if surface === 'landing'}
      <!-- No selection: the queue hint. The listing in the sidebar is
           the browse surface; this panel opens reports. -->
      <p class="subtle">
        Queue clear? Pick a report from the sidebar, or file one about
        nak's tools or an idea it should pick up.
      </p>
      <div class="feedback-landing-actions">
        <button type="button" class="secondary" onclick={startFile}>
          File a report
        </button>
      </div>
    {:else if surface === 'file'}
      <!-- The filing form. maxlength mirrors the canonical caps from
           $lib/feedback so the form rejects early instead of bouncing
           off a route error. -->
      <div class="feedback-edit">
        <h2>File a report</h2>
        <div class="form-row">
          <label for="feedback-kind">Kind</label>
          <select id="feedback-kind" bind:value={formKind}>
            {#each [...FEEDBACK_KINDS] as k}
              <option value={k}>{k}</option>
            {/each}
          </select>
        </div>
        <div class="form-row">
          <label for="feedback-title">Title</label>
          <input
            id="feedback-title"
            type="text"
            maxlength={MAX_FEEDBACK_TITLE_CHARS}
            placeholder="One-line summary for the queue"
            bind:value={formTitle}
          />
          <span class="subtle char-count">
            {formTitle.length}/{MAX_FEEDBACK_TITLE_CHARS}
          </span>
        </div>
        <div class="form-row">
          <label for="feedback-body">Body</label>
          <textarea
            id="feedback-body"
            class="feedback-form-textarea"
            maxlength={MAX_FEEDBACK_BODY_CHARS}
            placeholder="What happened, what you expected, and the smallest reproduction"
            bind:value={formBody}
          ></textarea>
          <span class="subtle char-count">
            {formBody.length}/{MAX_FEEDBACK_BODY_CHARS}
          </span>
        </div>
        <div class="form-row">
          <label for="feedback-tool">About tool (optional)</label>
          <input
            id="feedback-tool"
            type="text"
            maxlength={MAX_FEEDBACK_TOOL_NAME_CHARS}
            placeholder="e.g. memory_search; omit for flow-level reports"
            bind:value={formToolName}
          />
          <span class="subtle char-count">
            {formToolName.length}/{MAX_FEEDBACK_TOOL_NAME_CHARS}
          </span>
        </div>
        <div class="feedback-edit-footer">
          <div class="feedback-save-state" aria-live="polite">
            {#if actionNotice}
              <span class={actionNotice.className}>{actionNotice.text}</span>
            {/if}
          </div>
          <div class="feedback-edit-actions">
            <button
              type="button"
              class="secondary"
              onclick={cancelFile}
              disabled={actionStatus.kind === 'busy' && actionStatus.action === 'file'}
            >Cancel</button>
            <button
              type="button"
              onclick={submitFile}
              disabled={actionStatus.kind === 'busy' && actionStatus.action === 'file'}
            >File</button>
          </div>
        </div>
      </div>
    {:else if feedbackStore.detailState === 'loading'}
      <p class="subtle">Loading that report...</p>
    {:else if feedbackStore.detailState === 'missing'}
      <!-- The honest miss: a stale deep link, or the report vanished
           (reports are never deleted, so this is rare). -->
      <p class="subtle">
        That report doesn't exist. Pick one from the sidebar.
      </p>
    {:else if feedbackStore.detailState === 'error'}
      <p class="error">
        Couldn't load that report - {feedbackStore.detailError}
      </p>
      <div class="feedback-landing-actions">
        <button
          type="button"
          class="secondary"
          onclick={() => {
            const id = route.feedback_report_id;
            if (id && app.supabase) void loadFeedbackReport(app.supabase, id);
          }}
        >Retry</button>
      </div>
    {:else if feedbackStore.detail?.found}
      <!-- The 'detail' surface. Truthiness re-check is TypeScript
           narrowing only - this arm already implies found. -->
      {@const r = feedbackStore.detail.report}
      {@const replies = feedbackStore.detail.replies}
      {@const transitions = feedbackStore.detail.transitions}
      <article class="feedback-card" data-feedback-id={r.id}>
        <p class="feedback-card-title">{r.title}</p>
        <div class="feedback-card-meta">
          <span class="subtle feedback-card-kind">{r.kind}</span>
          {#if statusChipLabel(r.status)}
            <span
              class="feedback-status-chip {statusChipClass(r.status)}"
            >{statusChipLabel(r.status)}</span>
          {/if}
          <span class="subtle">filed {filedDateLabel(r.created_at)}</span>
          {#if r.tool_name}
            <span class="subtle">about {r.tool_name}</span>
          {/if}
        </div>
        <div class="feedback-card-section">
          <p class="feedback-card-text">{r.body}</p>
        </div>
        {#if r.status_note}
          <div class="feedback-card-section">
            <h3 class="feedback-card-heading">Status note</h3>
            <p class="feedback-card-text">{r.status_note}</p>
          </div>
        {/if}
        <div class="feedback-card-actions">
          <button
            type="button"
            class="secondary"
            onclick={() => openGovern('close')}
            disabled={actionStatus.kind === 'busy'}
            title="Resolve this report (done or wontfix, note required)"
          >Close</button>
          <button
            type="button"
            class="secondary"
            onclick={() => openGovern('reopen')}
            disabled={actionStatus.kind === 'busy'}
            title="Put a closed report back to open (note required)"
          >Reopen</button>
        </div>
        {#if governMode !== 'idle'}
          <!-- The govern strip: the close/reopen form. The note is
               required either way - the ops module refuses a
               transition without its why. -->
          <div class="feedback-govern-strip" aria-live="polite">
            <p class="subtle">
              {governMode === 'close'
                ? 'Closing this report'
                : 'Reopening this report'}:
              add a one-line reason
            </p>
            {#if governMode === 'close'}
              <div class="form-row">
                <label for="feedback-resolution">Resolution</label>
                <select id="feedback-resolution" bind:value={governResolution}>
                  <option value="done">done - resolved or moot</option>
                  <option value="wontfix">wontfix - will not be acted on</option>
                </select>
              </div>
            {/if}
            <div class="form-row">
              <input
                type="text"
                maxlength={MAX_FEEDBACK_STATUS_NOTE_CHARS}
                placeholder={
                  governMode === 'close' ? 'Why is this resolved?' : 'Why is it live again?'
                }
                bind:value={governNote}
              />
              <span class="subtle char-count">
                {governNote.length}/{MAX_FEEDBACK_STATUS_NOTE_CHARS}
              </span>
            </div>
            <div class="row">
              <button
                type="button"
                onclick={submitGovern}
                disabled={actionStatus.kind === 'busy'}
              >{governMode === 'close' ? 'Close report' : 'Reopen report'}</button>
              <button
                type="button"
                class="secondary"
                onclick={cancelGovern}
                disabled={actionStatus.kind === 'busy'}
              >Cancel</button>
            </div>
          </div>
        {/if}
      </article>
      <div class="feedback-thread">
        <h3 class="feedback-card-heading">
          Thread ({replies.length}
          {replies.length === 1 ? 'reply' : 'replies'})
        </h3>
        {#if replies.length === 0}
          <p class="subtle">No replies yet.</p>
        {:else}
          {#each replies as reply (reply.id)}
            <div class="feedback-reply" data-reply-id={reply.id}>
              <div class="feedback-reply-meta">
                <span class="feedback-reply-author">{authorLabel(reply.author)}</span>
                <span class="subtle">{filedDateLabel(reply.created_at)}</span>
              </div>
              <p class="feedback-reply-body">{reply.body}</p>
            </div>
          {/each}
        {/if}
        <!-- The reply box: the UI stamps author='human' (the route
             owns the writer identity; it is never a wire argument). -->
        <div class="feedback-reply-compose">
          <textarea
            class="feedback-form-textarea"
            maxlength={MAX_FEEDBACK_REPLY_BODY_CHARS}
            placeholder="Reply on this report's thread"
            aria-label="Reply"
            bind:value={replyBody}
          ></textarea>
          <div class="row feedback-reply-actions">
            <button
              type="button"
              onclick={submitReply}
              disabled={actionStatus.kind === 'busy'}
            >Reply</button>
            <span class="subtle char-count">
              {replyBody.length}/{MAX_FEEDBACK_REPLY_BODY_CHARS}
            </span>
          </div>
        </div>
      </div>
      <div class="feedback-history">
        <h3 class="feedback-card-heading">Status history</h3>
        {#if transitions.length === 0}
          <p class="subtle">No status changes yet.</p>
        {:else}
          {#each transitions as t (t.id)}
            <div class="feedback-transition" data-transition-id={t.id}>
              <span class="feedback-transition-move">
                {t.from_status} -&gt; {t.to_status}
              </span>
              <span class="subtle">
                {actorLabel(t.actor)} - {filedDateLabel(t.created_at)}
              </span>
              {#if t.note}
                <p class="feedback-transition-note">{t.note}</p>
              {/if}
            </div>
          {/each}
        {/if}
      </div>
    {/if}

    {#if actionNotice && surface === 'detail'}
      <!-- The detail surface's notice line (reply / govern results).
           The file form renders its own inline above. -->
      <p class={actionNotice.className} aria-live="polite">{actionNotice.text}</p>
    {/if}
  </div>
</section>

<style>
  .feedback-panel {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-height: 0;
  }
  .feedback-body {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-height: 0;
  }
  .feedback-landing-actions {
    display: flex;
    justify-content: flex-end;
  }
  /* Report detail card. The title is the headline; the meta strip
     under it carries kind + status chip + date + tool provenance. */
  .feedback-card {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .feedback-card-title {
    margin: 0;
    font-weight: 600;
    font-size: 1.05rem;
  }
  .feedback-card-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .feedback-card-kind {
    flex-shrink: 0;
  }
  /* Status chip: tinted text on the shared chip fill (the same
     vocabulary the sidebar rows use; the class names come from
     statusChipClass in the primitives). */
  .feedback-status-chip {
    flex: 0 0 auto;
    font-size: 0.7em;
    font-weight: 600;
    padding: 0.1rem 0.45rem;
    border-radius: var(--radius-pill);
    background: var(--chip-bg, rgba(128, 128, 128, 0.18));
    white-space: nowrap;
  }
  .feedback-status-open {
    color: var(--warn, #eab308);
  }
  .feedback-status-done {
    color: var(--ok, #22c55e);
  }
  .feedback-status-wontfix {
    color: var(--text-muted, inherit);
  }
  .feedback-card-section {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .feedback-card-heading {
    margin: 0;
    font-size: 0.85rem;
    font-weight: 600;
  }
  .feedback-card-text {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .feedback-card-actions {
    display: flex;
    gap: 0.5rem;
  }
  /* The govern strip mirrors the rules confirm-strip shape: an
     inline form under the actions it modifies. */
  .feedback-govern-strip {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.6rem;
    border: 1px solid var(--border, rgba(128, 128, 128, 0.3));
    border-radius: 0.5rem;
  }
  /* Thread: oldest-first replies, each with its author + date line.
     The author label is the attribution display (You / Nak / Desk). */
  .feedback-thread {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .feedback-reply {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    padding: 0.5rem 0.6rem;
    border: 1px solid var(--border, rgba(128, 128, 128, 0.3));
    border-radius: 0.5rem;
  }
  .feedback-reply-meta {
    display: flex;
    gap: 0.5rem;
    align-items: baseline;
  }
  .feedback-reply-author {
    font-weight: 600;
    font-size: 0.85rem;
  }
  .feedback-reply-body {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .feedback-reply-compose {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  .feedback-reply-actions {
    align-items: center;
  }
  /* Status history: one row per transition, oldest-first. */
  .feedback-history {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  .feedback-transition {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }
  .feedback-transition-move {
    font-variant-numeric: tabular-nums;
    font-weight: 500;
  }
  .feedback-transition-note {
    margin: 0;
    overflow-wrap: anywhere;
  }
  /* Filing form. Mirrors the rules edit form's footer layout: notice
     left, action buttons right. */
  .feedback-edit {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .feedback-edit h2 {
    margin: 0;
    font-size: 1rem;
  }
  .feedback-form-textarea {
    min-height: 5rem;
    resize: vertical;
  }
  .feedback-edit-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }
  .feedback-edit-actions {
    display: flex;
    gap: 0.5rem;
  }
  .char-count {
    align-self: flex-end;
  }
</style>
