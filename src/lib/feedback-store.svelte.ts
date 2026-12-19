/**
 * Reactive store shared by the Feedback drawer tab. Sidebar
 * (`FeedbackList.svelte`) and main panel (`Feedback.svelte`) both bind
 * against `feedbackStore`, so a search keystroke in the sidebar and a
 * panel-side mutation (file, reply, close, reopen) stay in lock-step.
 *
 * The rules-store shape minus the paging machinery: the /feedback
 * route's list and search ops are capped server-side (50 / 20 - the
 * ops module's honest-overflow note rides the result), so the list is
 * one capped fetch per flight, not an offset window. The same
 * supersede-token discipline applies: only the newest flight may
 * write the store, so a slow list response can't clobber fresher
 * search hits.
 *
 * All IO goes through the facade's feedbackOp proxy (the /feedback
 * route; the browser never touches the zero-policy tables) and the
 * results coerce through the feedback types module - the route's
 * shapes are the ops module's, but the store renders whatever comes
 * back. Mutations refetch the open report quietly afterwards so the
 * thread, transition history, and the sidebar row all catch up without
 * an optimistic-append dance; a close/reopen whose guard reports a
 * lost race refetches BEFORE the error surfaces, so the panel shows
 * the truth the refusal describes (SF-6).
 *
 * The store also consumes the log relay: feedback events (the desk's
 * replies and status changes) arrive through Chat.svelte's
 * notify-ingest handler into handleFeedbackLogEvent, which refetches
 * the affected surfaces quietly and marks unseen activity
 * (unseenReportIds) for the sidebar's dot. Opening a report clears
 * the mark.
 */
import type {
  FeedbackDetail,
  FeedbackReport,
  SupabaseService,
} from './supabase';
import {
  coerceFeedbackDetail,
  coerceFeedbackListResult,
  coerceFeedbackReport,
} from './supabase/types/feedback';
import {
  closeFeedbackPayload,
  clearFeedbackUnseen,
  isFeedbackLostRaceError,
  markFeedbackUnseen,
  reopenFeedbackPayload,
  replyFeedbackPayload,
  reportFeedbackPayload,
} from './ui/feedback';
import type { FeedbackOpenState } from './ui/feedback';

interface FeedbackStore {
  /**
   * The report rows currently shown. Two regimes feed this list:
   * the browse list (empty query, op=list) and the search hits
   * (non-empty query, op=search) - both capped, both newest-first.
   * ORDER CONVENTION (store-wide): every array this store holds is
   * newest-first, exactly as the ops module's queries return them
   * (created_at descending throughout). Components render the
   * arrays as-is - no consumer re-sorts or reverses. See `detail`.
   */
  results: FeedbackReport[];
  loading: boolean;
  /** Set true after the first load resolves, success or error. */
  loaded: boolean;
  error: string | null;
  /** Bound to the sidebar search input. */
  query: string;
  /** The route's honest-overflow note from the last list/search. */
  note: string | null;
  /** Which report the detail fields describe (the last requested id). */
  detailId: string | null;
  /**
   * The open report's full fetch: report + replies + transitions.
   * Newest-first per the store-wide ORDER CONVENTION (see
   * `results`): the arrays carry the ops module's query order
   * (created_at descending), and the components render as-is. The
   * detail is whole-replaced on every fetch - the loud load and the
   * quiet refreshes alike - so no append path exists that could
   * drift the arrays out of query order.
   */
  detail: FeedbackDetail | null;
  detailState: FeedbackOpenState;
  detailError: string | null;
  /**
   * Reports with activity the user hasn't seen (a desk reply or
   * status change that arrived over the log relay while the report
   * was not the open detail). Session-local - the sidebar's dot
   * reads it; opening the report clears the mark. See
   * handleFeedbackLogEvent.
   */
  unseenReportIds: string[];
}

export const feedbackStore = $state<FeedbackStore>({
  results: [],
  loading: false,
  loaded: false,
  error: null,
  query: '',
  note: null,
  detailId: null,
  detail: null,
  detailState: 'idle',
  detailError: null,
  unseenReportIds: [],
});

// Monotonic flight tokens, one per surface: only the most recently
// STARTED flight may write that surface. A late resolution from a
// superseded flight is discarded (the rules store's discipline).
let listToken = 0;
let detailToken = 0;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Load the report list (empty-query regime) or the search hits
 * (non-empty query). The single entry point the sidebar's debounced
 * effect and the tab-pick kick use; it dispatches on the query.
 */
export async function runFeedbackSearch(
  supabase: SupabaseService
): Promise<void> {
  const q = feedbackStore.query.trim();
  const payload = q ? { op: 'search', query: q } : { op: 'list' };
  const token = ++listToken;
  feedbackStore.loading = true;
  feedbackStore.error = null;
  try {
    const raw = await supabase.feedbackOp(payload);
    if (token !== listToken) return;
    const result = coerceFeedbackListResult(raw);
    if (!result) {
      throw new Error('feedback route returned an unreadable list shape.');
    }
    feedbackStore.results = result.reports;
    feedbackStore.note = result.note;
  } catch (err) {
    if (token !== listToken) return;
    feedbackStore.error = errorMessage(err);
  } finally {
    if (token === listToken) {
      feedbackStore.loading = false;
      feedbackStore.loaded = true;
    }
  }
}

/**
 * Fetch one report whole (op=get) as the panel's detail. Driven by
 * the screen's effect on the routed report id - which makes deep
 * links (?drawer=feedback&report=<id>) work without the report
 * sitting in the active list window.
 */
export async function loadFeedbackReport(
  supabase: SupabaseService,
  id: string
): Promise<void> {
  const token = ++detailToken;
  feedbackStore.detailId = id;
  feedbackStore.detailState = 'loading';
  feedbackStore.detailError = null;
  try {
    const raw = await supabase.feedbackOp({ op: 'get', id });
    if (token !== detailToken) return;
    writeDetail(raw);
    // The report is now on screen (ok or missing) - any unseen mark
    // has done its job. An errored fetch clears nothing: nothing was
    // seen.
    feedbackStore.unseenReportIds = clearFeedbackUnseen(
      feedbackStore.unseenReportIds,
      id
    );
  } catch (err) {
    if (token !== detailToken) return;
    feedbackStore.detail = null;
    feedbackStore.detailState = 'error';
    feedbackStore.detailError = errorMessage(err);
  }
}

/**
 * Write a get-op response into the detail fields. Shared by the loud
 * load and the post-mutation quiet refetch; throws on an unreadable
 * shape so the callers' error paths decide what surfaces.
 */
function writeDetail(raw: unknown): void {
  const detail = coerceFeedbackDetail(raw);
  if (!detail) {
    throw new Error('feedback route returned an unreadable report shape.');
  }
  feedbackStore.detail = detail;
  feedbackStore.detailState = detail.found ? 'ok' : 'missing';
  // Keep the sidebar row current (a deep-linked report not in the
  // active window appears; a refetched status change shows in place).
  if (detail.found) upsertReportRow(detail.report);
}

/**
 * Post-mutation refetch: land the new reply / status / transition in
 * the open detail without a loading flash. Skips when the mutated
 * report is no longer the open one (the user navigated away; the
 * screen's own route fetch owns the panel). Best-effort: the write
 * already landed, so a failed refresh leaves the current detail
 * standing rather than paging an error over a successful mutation.
 */
async function refreshDetailQuietly(
  supabase: SupabaseService,
  id: string
): Promise<void> {
  if (feedbackStore.detailId !== id) return;
  const token = ++detailToken;
  try {
    const raw = await supabase.feedbackOp({ op: 'get', id });
    if (token !== detailToken) return;
    writeDetail(raw);
  } catch {
    // Intentional: see the docblock.
  }
}

/**
 * Quietly refetch one report's row for the sidebar list (the
 * log-relay ingest's list half). Writes the coerced whole row, so
 * concurrent refetches converge and no supersede token is needed;
 * shares none with the detail surface either - a row refresh must
 * not invalidate an in-flight detail load. Best-effort: a failed
 * refresh leaves the current row standing (the quiet-refresh
 * posture).
 */
async function refreshReportRowQuietly(
  supabase: SupabaseService,
  id: string
): Promise<void> {
  try {
    const raw = await supabase.feedbackOp({ op: 'get', id });
    const detail = coerceFeedbackDetail(raw);
    if (detail?.found) upsertReportRow(detail.report);
  } catch {
    // Intentional: the next event or manual refresh retries.
  }
}

/**
 * The log-relay ingest consumer (the Feedback screen's live half):
 * the desk's replies and status changes arrive as feedback events on
 * the logs channel, and this refetches the affected surfaces
 * quietly - no spinner - so the open detail and the sidebar row
 * track the desk's moves without a manual refresh. A report that is
 * not the open detail gets the unseen mark the sidebar's dot
 * renders; opening the report clears it (loadFeedbackReport).
 *
 * `kind` is the event's discriminant. A 'desk_seen' receipt (the
 * desk's read watermark advanced, report 20ac0d7e) changes no
 * content the sidebar shows and adds nothing Jeff hasn't seen: it
 * refreshes the open detail only - the Seen markers are the
 * surface - and never marks unseen, so a desk read never lights the
 * nav dot.
 *
 * Driven by Chat.svelte's notify-ingest handler, which parses the
 * event payload out of the log entry (every feedback event refreshes;
 * only notify-flagged ones deliver a notification).
 */
export async function handleFeedbackLogEvent(
  supabase: SupabaseService,
  reportId: string,
  kind?: 'status_change' | 'reply' | 'desk_seen'
): Promise<void> {
  if (kind === 'desk_seen') {
    if (feedbackStore.detailId === reportId) {
      await refreshDetailQuietly(supabase, reportId);
    }
    return;
  }
  if (feedbackStore.detailId === reportId) {
    // Open on screen: the refresh lands the change in front of the
    // user, so the activity counts as seen - no dot.
    await refreshDetailQuietly(supabase, reportId);
    return;
  }
  if (feedbackStore.results.some((r) => r.id === reportId)) {
    await refreshReportRowQuietly(supabase, reportId);
  }
  feedbackStore.unseenReportIds = markFeedbackUnseen(
    feedbackStore.unseenReportIds,
    reportId
  );
}

/** The args the filing form sends through the report op. */
export interface FileFeedbackArgs {
  kind: string;
  title: string;
  body: string;
  toolName?: string;
  /** The screenshot's storage path (uploaded before this call). */
  attachmentPath?: string;
}

/**
 * File a new report (op=report; the route stamps filed_by='human').
 * Upserts the row into the list and resolves with the report so the
 * screen can navigate to its detail. Throws the route's refusal
 * through to the caller (validation, the admin gate).
 */
export async function fileFeedbackReport(
  supabase: SupabaseService,
  args: FileFeedbackArgs
): Promise<FeedbackReport> {
  const raw = await supabase.feedbackOp(reportFeedbackPayload(args));
  // The report op's result: { filed: true, report, note? } - the row
  // is the part the UI needs.
  const report = reportFromOpResult(raw);
  if (!report) {
    throw new Error('feedback route returned an unreadable report shape.');
  }
  upsertReportRow(report);
  return report;
}

function reportFromOpResult(raw: unknown): FeedbackReport | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const report = (raw as { report?: unknown }).report;
  if (typeof report !== 'object' || report === null) return null;
  return coerceFeedbackReport(report as Record<string, unknown>);
}

/**
 * Append a reply (op=reply; the route stamps author='human'). The
 * thread refetch lands the new reply in the open detail.
 */
export async function replyToFeedbackReport(
  supabase: SupabaseService,
  reportId: string,
  body: string
): Promise<void> {
  await supabase.feedbackOp(replyFeedbackPayload(reportId, body));
  await refreshDetailQuietly(supabase, reportId);
}

/**
 * Close a report (op=close, resolution done | wontfix, note
 * required). Refetches the open detail on success (the transition
 * history grew). The guard refusal - the desk moved the status
 * before this write landed - refetches BEFORE rethrowing, so the
 * panel shows the current truth behind the surfaced message (SF-6).
 */
export async function closeFeedbackReport(
  supabase: SupabaseService,
  reportId: string,
  resolution: 'done' | 'wontfix',
  note: string
): Promise<void> {
  try {
    await supabase.feedbackOp(
      closeFeedbackPayload(reportId, resolution, note)
    );
  } catch (err) {
    if (isFeedbackLostRaceError(errorMessage(err))) {
      await refreshDetailQuietly(supabase, reportId);
    }
    throw err;
  }
  await refreshDetailQuietly(supabase, reportId);
}

/**
 * Reopen a closed report (op=reopen, note required). Same refetch
 * and lost-race posture as close.
 */
export async function reopenFeedbackReport(
  supabase: SupabaseService,
  reportId: string,
  note: string
): Promise<void> {
  try {
    await supabase.feedbackOp(reopenFeedbackPayload(reportId, note));
  } catch (err) {
    if (isFeedbackLostRaceError(errorMessage(err))) {
      await refreshDetailQuietly(supabase, reportId);
    }
    throw err;
  }
  await refreshDetailQuietly(supabase, reportId);
}

/**
 * Replace one row in `results` without re-querying (the rules
 * store's patchRuleRow twin).
 */
export function patchReportRow(id: string, patch: Partial<FeedbackReport>): void {
  feedbackStore.results = feedbackStore.results.map((r) =>
    r.id === id ? { ...r, ...patch } : r
  );
}

/**
 * Ensure a report is present in `results` (the upsertRuleRow twin):
 * replaces an existing row by id (keeping the freshest copy),
 * otherwise prepends.
 */
export function upsertReportRow(report: FeedbackReport): void {
  const exists = feedbackStore.results.some((r) => r.id === report.id);
  feedbackStore.results = exists
    ? feedbackStore.results.map((r) =>
        r.id === report.id ? report : r
      )
    : [report, ...feedbackStore.results];
}
