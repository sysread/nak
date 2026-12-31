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
   * lost-race refetch. The desk's moves land live: feedback events
   * on the log relay (logs:<userId>) drive the store's quiet refresh
   * (handleFeedbackLogEvent, wired through Chat.svelte's notify-ingest
   * handler), and the top-bar Refresh stays as the manual fallback.
   */
  import { app } from '$lib/state.svelte';
  import { route, navigate } from '$lib/routing.svelte';
  import Markdown from '../components/Markdown.svelte';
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
  import { formatBytes } from '$lib/attachments';
  import ScreenShell from '../components/ScreenShell.svelte';
  import { deskLivenessWatch } from '$lib/desk-liveness.svelte';
  import {
    actorLabel,
    authorLabel,
    deskSeenMarker,
    feedbackActionNotice,
    feedbackAttachmentFileError,
    feedbackFileFormError,
    feedbackGovernFormError,
    feedbackPanelSurface,
    feedbackReplyFormError,
    statusChipClass,
    statusChipLabel,
    threadStampLabel,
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
    /**
     * Shell callback fired when the open report deselects (back to
     * the queue). On mobile the report list lives in the drawer, so
     * the shell auto-opens it here - otherwise the empty landing
     * dead-ends until the user swipes or taps the menu (the
     * cookbook panel's deselect pattern).
     */
    onDeselect?: () => void;
  }
  let { triggerFileView = $bindable(false), onDeselect }: Props = $props();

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

  // --- Desk liveness (the heartbeat pill) ---------------------------

  // Is the intake desk watching the queue? Read from the SHARED
  // deskLivenessWatch store: the single poller is the headless
  // FeedbackDeskWatch mounted once in Chat.svelte's signed-in branch,
  // so the read survives drawer tab switches and this panel runs no
  // interval of its own (report fae3a7a4's mounted-only lifecycle
  // gap). The verdict is deskLiveness's (pure, tested), applied
  // inside the store; a failed read arrives as a null stamp - the
  // gray "No desk watching" state, never a live-looking guess.
  // verdict is null only while the watch is not running; the panel
  // renders for admins, whose watch is always on, so the guard below
  // is a hairline for that ordering, not a steady state.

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
  // The screenshot (v1: one per report). The File stays in memory
  // until submit (upload then file the report); the preview URL is
  // the object URL for the picked image, revoked on remove/clear.
  let formScreenshot = $state<File | null>(null);
  let formScreenshotUrl = $state<string | null>(null);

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

  // --- Detail screenshot's signed URL -------------------------------

  // Minted on demand for the open report's attachment_path (the
  // file-storage read pattern: signed URL, never bytes). 'error' is
  // its own state so a failed mint renders an honest line instead of
  // a broken image icon.
  let screenshotUrl = $state<string | null>(null);
  $effect(() => {
    const path = feedbackStore.detail?.found
      ? feedbackStore.detail.report.attachment_path
      : null;
    const supabase = app.supabase;
    if (!path || !supabase) {
      screenshotUrl = null;
      return;
    }
    let cancelled = false;
    screenshotUrl = null;
    supabase
      .createFeedbackScreenshotUrl(path)
      .then((url) => {
        if (!cancelled) screenshotUrl = url;
      })
      .catch(() => {
        if (!cancelled) screenshotUrl = 'error';
      });
    return () => {
      cancelled = true;
    };
  });

  function clearForms(): void {
    formKind = 'bug';
    formTitle = '';
    formBody = '';
    formToolName = '';
    clearScreenshot();
    replyBody = '';
    governMode = 'idle';
    governResolution = 'done';
    governNote = '';
  }

  // Drop the picked screenshot: revoke the object URL so the browser
  // can free the decoded preview bytes.
  function clearScreenshot(): void {
    if (formScreenshotUrl !== null) URL.revokeObjectURL(formScreenshotUrl);
    formScreenshot = null;
    formScreenshotUrl = null;
  }

  // The filing form's image picker (the cookbook photo-edit pattern:
  // a label-wrapped hidden input). One image, validated client-side
  // (image mime + the house per-file cap) before it is accepted into
  // form state.
  function pickScreenshot(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    // Re-selecting the same file must re-fire change; clearing the
    // input's value is what makes that work.
    input.value = '';
    clearScreenshot();
    if (!file) return;
    const validationError = feedbackAttachmentFileError({
      mimeType: file.type,
      sizeBytes: file.size,
    });
    if (validationError) {
      actionStatus = {
        kind: 'error',
        action: 'file',
        message: validationError,
      };
      return;
    }
    formScreenshot = file;
    formScreenshotUrl = URL.createObjectURL(file);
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

  // Back to the queue (the detail's back affordance + the post-delete
  // path). Just clears the routed id; the route-watch above runs the
  // state reset, and the shell's onDeselect auto-opens the drawer on
  // mobile (the cookbook panel's deselect flow).
  function backToQueue(): void {
    if (!route.feedback_report_id) return;
    navigate({ feedback_report_id: null });
    onDeselect?.();
  }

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
      // Upload the screenshot first (when one is picked) so the
      // report op can claim its path in the same pass. An upload
      // that never gets claimed - the report op fails after it -
      // leaves an orphan the daily GC sweep reclaims.
      let attachmentPath: string | undefined;
      if (formScreenshot && app.supabase) {
        attachmentPath = await app.supabase.uploadFeedbackScreenshot({
          filename: formScreenshot.name,
          file: formScreenshot,
          contentType: formScreenshot.type,
        });
      }
      const saved = await fileFeedbackReport(app.supabase, {
        kind: formKind,
        title,
        body,
        toolName: toolName.length > 0 ? toolName : undefined,
        attachmentPath,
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

<ScreenShell label="Feedback">
  <div class="feedback-body">
    <!-- Desk liveness: the heartbeat pill (the samskara health
         headline's dot idiom). Green = the desk's poll cadence is
         beating; yellow = inside the alive window but quiet; gray =
         no desk watching (stale or never stamped). Deliberately NOT
         role="status": the label re-renders every 30s and a live
         region would announce it each tick - the text is plain,
         navigable content, not an announcement. -->
    {#if deskLivenessWatch.verdict}
      <div
        class="desk-liveness"
        data-state={deskLivenessWatch.verdict.state}
      >
        <span class="desk-dot" aria-hidden="true"></span>
        <span class="desk-liveness-label">{deskLivenessWatch.verdict.label}</span>
      </div>
    {/if}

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
            {#each [...FEEDBACK_KINDS] as k (k)}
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
        <!-- Screenshot (optional, one image): the cookbook photo-edit
             pattern - a label-wrapped hidden file input. The preview
             shows what will upload; removing it before filing drops
             the pick (no orphan - nothing uploaded yet). -->
        <div class="form-row">
          <span class="feedback-attach-label">Screenshot (optional)</span>
          {#if formScreenshot && formScreenshotUrl}
            <div class="feedback-attach-preview">
              <img src={formScreenshotUrl} alt="Screenshot preview" />
              <div class="feedback-attach-meta">
                <span class="subtle">
                  {formScreenshot.name} - {formatBytes(formScreenshot.size)}
                </span>
                <button
                  type="button"
                  class="secondary"
                  onclick={clearScreenshot}
                >Remove</button>
              </div>
            </div>
          {:else}
            <label class="feedback-attach-add">
              <input
                type="file"
                accept="image/*"
                onchange={pickScreenshot}
              />
              <span aria-hidden="true">+</span>
              <span class="subtle">Attach a screenshot</span>
            </label>
          {/if}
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
      {const r = $derived(feedbackStore.detail.report)}
      {const replies = $derived(feedbackStore.detail.replies)}
      {const transitions = $derived(feedbackStore.detail.transitions)}
      {const reportSeen = $derived(deskSeenMarker(r.created_at, r.desk_seen_at))}
      <article class="feedback-card" data-feedback-id={r.id}>
        <div class="feedback-detail-top">
          <!-- Mobile-only (the sidebar covers desktop): the route-driven
               detail has no persistent list column to return to. -->
          <button
            type="button"
            class="secondary feedback-back"
            onclick={backToQueue}
          >Back to reports</button>
        </div>
        <p class="feedback-card-title">{r.title}</p>
        <div class="feedback-card-meta">
          <span class="feedback-meta-label">{r.kind}</span>
          {#if statusChipLabel(r.status)}
            <span
              class="feedback-status-chip {statusChipClass(r.status)}"
            >{statusChipLabel(r.status)}</span>
          {/if}
          <span class="feedback-meta-label">filed {threadStampLabel(r.created_at)}</span>
          {#if reportSeen}
            <span class="feedback-meta-label feedback-seen">Seen by desk {reportSeen}</span>
          {/if}
          {#if r.tool_name}
            <span class="feedback-meta-label">about {r.tool_name}</span>
          {/if}
        </div>
        <div class="feedback-card-section">
          <div class="feedback-card-text">
            <Markdown content={r.body} />
          </div>
        </div>
        {#if r.attachment_path}
          <div class="feedback-card-section">
            <h3 class="feedback-card-heading">Screenshot</h3>
            {#if screenshotUrl === 'error'}
              <p class="subtle">Couldn't load the screenshot.</p>
            {:else if screenshotUrl}
              <!-- The message-attachment image pattern: the image is
                   the click-through to the signed URL (full size in
                   a new tab). -->
              <a href={screenshotUrl} target="_blank" rel="noopener">
                <img
                  class="feedback-screenshot"
                  src={screenshotUrl}
                  alt="Report screenshot"
                />
              </a>
            {:else}
              <p class="subtle">Loading screenshot...</p>
            {/if}
          </div>
        {/if}
        {#if r.status_note}
          <div class="feedback-card-section">
            <h3 class="feedback-card-heading">Status note</h3>
            <p class="feedback-note-text">{r.status_note}</p>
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
        <!-- The reply box sits ABOVE the thread: replies render
             newest-first, so the composer sits next to the newest
             end and a fresh reply lands directly below it. The UI
             stamps author='human' (the route owns the writer
             identity; it is never a wire argument). -->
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
        {#if replies.length === 0}
          <p class="subtle">No replies yet.</p>
        {:else}
          {#each replies as reply (reply.id)}
            {const seen = $derived(deskSeenMarker(reply.created_at, r.desk_seen_at))}
            <div class="feedback-reply" data-reply-id={reply.id}>
              <!-- Stacked labeled meta lines (From / Sent / Read): one
                   fact per line, so a narrow column never wraps a
                   stamp mid-value the way the single inline meta row
                   did. Every author gets the same shape; the Read row
                   renders only when the desk receipt qualifies. -->
              <div class="feedback-reply-meta">
                <div class="feedback-reply-meta-row">
                  <span class="feedback-meta-label">From:</span>
                  <span class="feedback-reply-author">{authorLabel(reply.author)}</span>
                </div>
                <div class="feedback-reply-meta-row">
                  <span class="feedback-meta-label">Sent:</span>
                  <span class="feedback-reply-stamp">{threadStampLabel(reply.created_at)}</span>
                </div>
                {#if seen}
                  <div class="feedback-reply-meta-row">
                    <span class="feedback-meta-label">Read:</span>
                    <span class="feedback-reply-stamp feedback-seen">{seen}</span>
                  </div>
                {/if}
              </div>
              <div class="feedback-reply-body">
              <Markdown content={reply.body} />
            </div>
            </div>
          {/each}
        {/if}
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
                {actorLabel(t.actor)} - {threadStampLabel(t.created_at)}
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
</ScreenShell>

<style>
  /* The house tab-panel shell: the panel renders through ScreenShell
     (root + padded scroll body), and .feedback-body keeps only the
     content stack rhythm inside it. The scrollable body is
     load-bearing for mobile - when the on-screen keyboard shrinks
     the layout viewport (Android resizes-content), the scrollable
     body is what lets the browser lift the focused textarea above
     the keyboard; a non-scrollable panel butts the form against it. */
  .feedback-body {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  /* Desk-liveness pill: dot + label on the status-chip fill (the
     .feedback-status-chip vocabulary). The dot carries the state
     color; the label reads at the meta size. Yellow uses var(--warn)
     rather than the samskara panel's hard-coded amber - the light
     theme's --warn (#b45309) keeps contrast on the light arms where
     #f59e0b washes out. Terminal arms do not override --ok/--warn/
     --muted, so all four theme arms get the same three dot colors
     with mode-appropriate contrast. */
  .desk-liveness {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    align-self: flex-start;
    padding: 0.2rem 0.6rem;
    border-radius: var(--radius-pill);
    background: var(--chip-bg, rgba(128, 128, 128, 0.18));
    font-size: 0.78rem;
    color: var(--text);
  }
  .desk-dot {
    width: 0.55rem;
    height: 0.55rem;
    border-radius: var(--radius-round);
    flex-shrink: 0;
    background: var(--muted);
  }
  .desk-liveness[data-state='watching'] .desk-dot {
    background: var(--ok, #22c55e);
  }
  .desk-liveness[data-state='quiet'] .desk-dot {
    background: var(--warn, #eab308);
  }
  .desk-liveness[data-state='unattended'] {
    color: var(--muted);
  }
  .desk-liveness-label {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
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
  /* Content pins the full-contrast foreground (--text): the muted
     labels and headings around it read as structure, and the pin
     keeps the report's own words at full strength even if a future
     host inherits a dimmer color. The bodies below carry the same
     pin. */
  .feedback-card-title {
    margin: 0;
    font-weight: 600;
    font-size: 1.05rem;
    color: var(--text);
  }
  .feedback-card-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  /* Meta stamps (kind / filed / about / the Seen-by-desk receipt)
     read as micro-labels: muted, uppercase, letter-spaced - the same
     label vocabulary as the rules panel's card headings
     (.rules-card-heading). The uppercase transform is a no-op on the
     stamps' date digits, so the tabular numerals stay aligned. */
  .feedback-meta-label {
    flex-shrink: 0;
    color: var(--muted);
    font-size: 0.72rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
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
  /* Section headings read as structure: muted micro-caps (the rules
     panel's heading treatment), so the full-contrast content under
     them carries the page's visual weight. */
  .feedback-card-heading {
    margin: 0;
    font-size: 0.8rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  /* Markdown containers: the .md styles own whitespace and block
     spacing inside; these wrappers only guard overflow. (Notes -
     status + transition - stay plain text.) */
  .feedback-card-text {
    overflow-wrap: anywhere;
    color: var(--text);
  }
  /* Plain-text note: a one-line why from the close/reopen input -
     no markdown, so a bare paragraph with the wrap guard. */
  .feedback-note-text {
    margin: 0;
    overflow-wrap: anywhere;
    color: var(--text);
  }
  .feedback-card-actions {
    display: flex;
    gap: 0.5rem;
  }
  /* Detail header row: the back affordance lives here on mobile
     (the sidebar covers desktop, so it is hidden there - the same
     media-query split as the top bar's hamburger). */
  .feedback-detail-top {
    display: flex;
  }
  .feedback-back {
    align-self: flex-start;
  }
  /* The report's screenshot: width-capped render, click-through to
     the signed URL (the message-attachment image pattern). */
  .feedback-screenshot {
    max-width: 100%;
    max-height: 24rem;
    border: 1px solid var(--border, rgba(128, 128, 128, 0.3));
    border-radius: 0.5rem;
    display: block;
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
  /* Thread: the composer sits above newest-first replies (the ops
     query's order, rendered as-is), each with its stacked From /
     Sent / Read meta lines. The author label is the attribution
     display (You / Nak / Desk). */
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
  /* Stacked labeled meta lines (From / Sent / Read): a column of
     label/value rows instead of the old single inline row, which
     wrapped its stamps mid-value in narrow columns. One fact per
     line keeps every stamp whole at any width. */
  .feedback-reply-meta {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }
  .feedback-reply-meta-row {
    display: flex;
    gap: 0.4rem;
    align-items: baseline;
  }
  /* The Sent/Read stamp values: muted, tabular numerals so the
     stamps align down the column across replies. (The old value was
     the .subtle utility, whose 1rem bottom margin is a paragraph
     rhythm, not a meta-row one.) */
  .feedback-reply-stamp {
    color: var(--muted);
    font-size: 0.8rem;
    font-variant-numeric: tabular-nums;
  }
  /* The desk's read receipt (the report card's inline marker and the
     reply cards' Read row): same tabular numerals as the other
     stamps so the columns align. */
  .feedback-seen {
    font-variant-numeric: tabular-nums;
  }
  .feedback-reply-author {
    font-weight: 600;
    font-size: 0.85rem;
  }
  .feedback-reply-body {
    overflow-wrap: anywhere;
    color: var(--text);
  }
  .feedback-reply-compose {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  .feedback-reply-actions {
    align-items: center;
  }
  /* Status history: one row per transition, newest-first (matching
     the thread's order). */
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
    color: var(--text);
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
    /* When the mobile keyboard opens, the browser scrolls the focused
       textarea into view; without a scroll margin it lands flush
       against the keyboard's top edge (the "butting up against" feel
       from the report). The margin leaves a breathing gap. */
    scroll-margin-bottom: 1.25rem;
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
  /* Screenshot picker (the cookbook photo-edit pattern): a dashed
     drop-target label wrapping a hidden file input. */
  .feedback-attach-label {
    font-size: 0.85rem;
    font-weight: 600;
  }
  .feedback-attach-add {
    width: 100%;
    padding: 0.75rem;
    border: 1px dashed var(--border, rgba(128, 128, 128, 0.3));
    border-radius: 0.5rem;
    background: var(--bg-2, transparent);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    cursor: pointer;
    color: var(--muted, inherit);
  }
  .feedback-attach-add:hover {
    border-color: var(--muted, currentColor);
  }
  .feedback-attach-add input {
    /* The label is the click target; the input itself never renders. */
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }
  .feedback-attach-preview {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  .feedback-attach-preview img {
    max-width: 14rem;
    max-height: 10rem;
    object-fit: contain;
    border: 1px solid var(--border, rgba(128, 128, 128, 0.3));
    border-radius: 0.5rem;
  }
  .feedback-attach-meta {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    justify-content: space-between;
  }
  /* Wide viewports show the persistent sidebar list, so the back
     button is mobile-only chrome (the 720px breakpoint is the
     styles.css mobile split). */
  @media (min-width: 720.01px) {
    .feedback-detail-top {
      display: none;
    }
  }
</style>
