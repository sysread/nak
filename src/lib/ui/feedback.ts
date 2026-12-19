/**
 * UI-behavior primitives for the Feedback drawer tab (the rules /
 * rules-list pattern): pure functions only - no runes, no Svelte
 * imports, no DOM. The Svelte side (`src/components/FeedbackList
 * .svelte`, `src/screens/Feedback.svelte`) composes these with its
 * own framework-native reactivity.
 *
 * Attribution is three-way (D3): reports and replies carry a writer
 * identity - 'human' (the UI's reply box / filing form), 'nak' (the
 * chat tool), 'desk' (the CLI) - and the renderers label them so the
 * thread reads as a conversation. Status transition ACTORS are a
 * different vocabulary ('account' / 'desk') with its own label map.
 */
import {
  MAX_FEEDBACK_BODY_CHARS,
  MAX_FEEDBACK_REPLY_BODY_CHARS,
  MAX_FEEDBACK_STATUS_NOTE_CHARS,
  MAX_FEEDBACK_TITLE_CHARS,
  MAX_FEEDBACK_TOOL_NAME_CHARS,
  FEEDBACK_KINDS,
} from '../feedback';
import { MAX_ATTACHMENT_BYTES } from '../attachments';

/**
 * Debounce window between the user's last keystroke and the search
 * round trip. Each feature module declares its own copy of this
 * constant - that is the established convention (rules / recipe /
 * memory / wiki listings all carry one), not an accident to
 * deduplicate.
 */
export const SEARCH_DEBOUNCE_MS = 200;

/**
 * Row snippet ceiling for the sidebar's title. Titles are capped at
 * 200 chars; the cut keeps two rows scannable. Same ceiling the
 * rules and skills listings use for the same reason.
 */
export const ROW_SNIPPET_CHARS = 90;

/**
 * One-line snippet of a report title for the sidebar row. Runs of
 * whitespace collapse to single spaces before the length cut;
 * truncation uses three plain dots to stay ASCII-honest.
 */
export function titleSnippet(title: string): string {
  const collapsed = title.trim().replace(/\s+/g, ' ');
  if (collapsed.length <= ROW_SNIPPET_CHARS) return collapsed;
  return `${collapsed.slice(0, ROW_SNIPPET_CHARS - 3)}...`;
}

/**
 * Message to render when the results list is empty. Two reasons
 * share the same rendering but communicate different things:
 *
 *   - active query, no hits - the search excluded everything; the
 *     right message is "No matches."
 *   - empty query, empty store - the queue-clear state; the copy
 *     points at where reports come from (SF-6).
 */
export function feedbackEmptyMessage(query: string): string {
  return query.trim().length > 0
    ? 'No matches.'
    : 'Queue clear - no reports filed yet. Nak files one when a tool fails structurally or the user floats an idea.';
}

/**
 * Shared UTC stamp renderer behind filedDateLabel and
 * threadStampLabel - one formatting source so the minute form and
 * the seconds-widened form can never drift apart.
 */
function utcStamp(iso: string, withSeconds: boolean): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '';
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  const seconds = withSeconds ? `:${pad(d.getUTCSeconds())}` : '';
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    ` ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${seconds}`
  );
}

/**
 * "2026-12-17 10:00" stamp for list rows and thread stamps. Full
 * date + time so same-day replies are distinguishable (a month + day
 * label made every reply on filing day look same-timed). Locale
 * independent by construction (numeric parts, hand-padded) and
 * rendered in UTC so a pinning test can't flip between a UTC CI
 * runner and a local machine west of it (the followups-inspector
 * precedent). Empty string for an unparseable stamp - the caller
 * renders nothing rather than a misleading epoch.
 */
export function filedDateLabel(iso: string): string {
  return utcStamp(iso, false);
}

/**
 * Stamp for one row of a rendered thread list, widened to seconds
 * ("2026-12-17 10:00:30") when an ADJACENT row - the neighbors at
 * index - 1 and index + 1 - shares its minute. The DB sorts
 * full-precision timestamps, so a desk reply landing seconds after
 * the user's renders above it under newest-first with an identical
 * minute stamp and the pair reads backwards; widening the colliding
 * pair keeps the order truthful. A boundary row (first or last)
 * compares against its single neighbor. An unparseable stamp never
 * widens - it renders nothing, so it cannot make a neighbor
 * ambiguous either.
 */
export function threadStampLabel(
  rows: ReadonlyArray<{ created_at: string }>,
  index: number
): string {
  const mine = filedDateLabel(rows[index].created_at);
  const before = rows[index - 1]?.created_at;
  const after = rows[index + 1]?.created_at;
  const collides = [before, after].some(
    (neighbor) =>
      neighbor !== undefined && mine !== '' && filedDateLabel(neighbor) === mine
  );
  return collides ? utcStamp(rows[index].created_at, true) : mine;
}

// ---------------------------------------------------------------
// Attribution labels (D3's render map)
// ---------------------------------------------------------------

/**
 * Label for a reply AUTHOR. human -> "You": the only human who can
 * see the section is Jeff. The pre-migration 'assistant' spelling
 * (backfilled to 'nak' by M1) renders as Nak defensively. An unknown
 * value falls through as the raw string - mislabeling a new writer
 * as one of the known three would lie about provenance.
 */
export function authorLabel(author: string): string {
  if (author === 'human') return 'You';
  if (author === 'nak' || author === 'assistant') return 'Nak';
  if (author === 'desk') return 'Desk';
  return author;
}

/**
 * Label for a status transition's ACTOR. Same render map as
 * authorLabel but a deliberately separate axis: the ops module owns
 * the actor vocabulary ('account' = the administrator's side, chat
 * tool or UI route; 'desk' = the CLI), and the two enums must stay
 * free to diverge.
 */
export function actorLabel(actor: string): string {
  if (actor === 'account') return 'You';
  if (actor === 'desk') return 'Desk';
  return actor;
}

// ---------------------------------------------------------------
// Status chips (the recipe-records outcome-chip pattern)
// ---------------------------------------------------------------

/**
 * Chip label for a report's status. Null for a value outside the
 * DB's check constraint - an unknown status renders no chip at all
 * rather than a lying default.
 */
export function statusChipLabel(status: string): string | null {
  if (status === 'open') return 'Open';
  if (status === 'in_progress') return 'In progress';
  if (status === 'done') return 'Done';
  if (status === 'wontfix') return "Won't fix";
  return null;
}

/**
 * CSS class for the status chip (the component owns the color rules;
 * open/in_progress/done/wontfix map to the theme's accents). Null
 * when the row renders no chip.
 */
export function statusChipClass(status: string): string | null {
  if (status === 'open') return 'feedback-status-open';
  if (status === 'in_progress') return 'feedback-status-in-progress';
  if (status === 'done') return 'feedback-status-done';
  if (status === 'wontfix') return 'feedback-status-wontfix';
  return null;
}

// ---------------------------------------------------------------
// Op-payload builders (the route's op enum)
// ---------------------------------------------------------------

/**
 * The report op's wire payload. tool_name is omitted when empty - the
 * route validates per-op fields, and a stray empty string would fail
 * nothing but reads sloppy on the wire. attachmentPath (the screenshot
 * the form uploaded first) rides as attachment_path when present.
 */
export function reportFeedbackPayload(args: {
  kind: string;
  title: string;
  body: string;
  toolName?: string;
  attachmentPath?: string;
}): Record<string, unknown> {
  return {
    op: 'report',
    kind: args.kind,
    title: args.title,
    body: args.body,
    ...(args.toolName ? { tool_name: args.toolName } : {}),
    ...(args.attachmentPath ? { attachment_path: args.attachmentPath } : {}),
  };
}

export function replyFeedbackPayload(
  reportId: string,
  body: string
): Record<string, unknown> {
  return { op: 'reply', report_id: reportId, body };
}

export function closeFeedbackPayload(
  reportId: string,
  resolution: 'done' | 'wontfix',
  note: string
): Record<string, unknown> {
  return { op: 'close', report_id: reportId, resolution, note };
}

export function reopenFeedbackPayload(
  reportId: string,
  note: string
): Record<string, unknown> {
  return { op: 'reopen', report_id: reportId, note };
}

// ---------------------------------------------------------------
// Screenshot attachments (v1: the filing form's direct upload)
// ---------------------------------------------------------------

/** Longest bucket-key filename segment the form will mint. */
const ATTACHMENT_FILENAME_CHARS = 120;

/**
 * The feedback-bucket key for a filing form's screenshot:
 * `<user_id>/<client-uuid>/<filename>`. The uuid is minted here (the
 * attachments bucket's client-minted-id pattern) so the upload and
 * the report op's attachment_path reference one key in a single pass.
 * The filename collapses to its basename (slashes would forge folder
 * segments, and `..` as a segment is the one traversal the ops
 * module's path check rejects) and is capped for key hygiene.
 */
export function feedbackAttachmentPath(userId: string, filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? 'screenshot';
  const safe =
    base.length > ATTACHMENT_FILENAME_CHARS
      ? base.slice(0, ATTACHMENT_FILENAME_CHARS)
      : base;
  return `${userId}/${crypto.randomUUID()}/${safe}`;
}

/**
 * Validate a picked screenshot before upload: images only, under the
 * house per-file cap (the attachments bucket's MAX_ATTACHMENT_BYTES).
 * Returns the error to display, or null when the file passes.
 */
export function feedbackAttachmentFileError(args: {
  mimeType: string;
  sizeBytes: number;
}): string | null {
  if (!args.mimeType.startsWith('image/')) {
    return 'The screenshot must be an image file.';
  }
  if (args.sizeBytes > MAX_ATTACHMENT_BYTES) {
    const mb = Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024);
    return `The screenshot must be ${mb} MB or smaller.`;
  }
  return null;
}

// ---------------------------------------------------------------
// Form validators (the ruleFormError pattern)
// ---------------------------------------------------------------

/**
 * Validate the filing form. Expects pre-trimmed fields (the caller
 * trims because it also sends the trimmed text to the route).
 * Returns the error to display, or null when the form passes.
 */
export function feedbackFileFormError(args: {
  kind: string;
  title: string;
  body: string;
  toolName: string;
}): string | null {
  if (!FEEDBACK_KINDS.includes(args.kind as (typeof FEEDBACK_KINDS)[number])) {
    return 'Pick a kind: bug, friction, or idea.';
  }
  if (!args.title) return 'Add a title first.';
  if (args.title.length > MAX_FEEDBACK_TITLE_CHARS) {
    return `Title must be ${MAX_FEEDBACK_TITLE_CHARS} chars or fewer.`;
  }
  if (!args.body) return 'Add a body first.';
  if (args.body.length > MAX_FEEDBACK_BODY_CHARS) {
    return `Body must be ${MAX_FEEDBACK_BODY_CHARS} chars or fewer.`;
  }
  if (args.toolName.length > MAX_FEEDBACK_TOOL_NAME_CHARS) {
    return `Tool name must be ${MAX_FEEDBACK_TOOL_NAME_CHARS} chars or fewer.`;
  }
  return null;
}

export function feedbackReplyFormError(body: string): string | null {
  if (!body) return 'Write the reply first.';
  if (body.length > MAX_FEEDBACK_REPLY_BODY_CHARS) {
    return `Reply must be ${MAX_FEEDBACK_REPLY_BODY_CHARS} chars or fewer.`;
  }
  return null;
}

/**
 * Validate the close/reopen form. `resolution` is null for a reopen
 * (which takes only the note); a close requires one of the two
 * terminal resolutions. The note is required either way - the ops
 * module refuses a transition without its why.
 */
export function feedbackGovernFormError(
  resolution: 'done' | 'wontfix' | null,
  note: string
): string | null {
  if (resolution !== null && resolution !== 'done' && resolution !== 'wontfix') {
    return 'Pick a resolution: done or wontfix.';
  }
  if (!note) return 'Add a note saying why first.';
  if (note.length > MAX_FEEDBACK_STATUS_NOTE_CHARS) {
    return `Note must be ${MAX_FEEDBACK_STATUS_NOTE_CHARS} chars or fewer.`;
  }
  return null;
}

// ---------------------------------------------------------------
// Desk read receipts (the desk_seen_at watermark)
// ---------------------------------------------------------------

/**
 * The "Seen by desk" marker for one thread message, or null when the
 * message does not qualify. The desk's read paths stamp ONE
 * desk_seen_at watermark on the report (the schema's column comment
 * has the design note); a message qualifies when its created_at is
 * at or before that stamp. No stamp yet (the desk has never read the
 * report - including every row filed before the column existed), an
 * unparseable value, or a message newer than the stamp all render
 * nothing: an absent receipt is the honest state, never a faked one.
 * The stamp text reuses filedDateLabel's format so a marker reads
 * like every other timestamp in the panel.
 */
export function deskSeenMarker(
  messageCreatedAt: string,
  deskSeenAt: string | null | undefined
): string | null {
  if (!deskSeenAt) return null;
  const at = Date.parse(messageCreatedAt);
  const seen = Date.parse(deskSeenAt);
  if (Number.isNaN(at) || Number.isNaN(seen)) return null;
  if (at > seen) return null;
  return `Seen by desk ${filedDateLabel(deskSeenAt)}`;
}

// ---------------------------------------------------------------
// Unseen-activity indicators (the log-relay nav dot)
// ---------------------------------------------------------------

/**
 * Mark a report as having activity the user hasn't seen (a desk
 * reply or status change arrived over the log relay while the
 * report wasn't open). Deduplicates: a repeat event for the same
 * report must not stack the mark.
 */
export function markFeedbackUnseen(
  unseen: string[],
  reportId: string
): string[] {
  if (unseen.includes(reportId)) return unseen;
  return [...unseen, reportId];
}

/**
 * Clear a report's unseen mark - the user opened the report and the
 * activity became visible. Removing an unmarked id is a no-op.
 */
export function clearFeedbackUnseen(
  unseen: string[],
  reportId: string
): string[] {
  return unseen.filter((id) => id !== reportId);
}

/** The sidebar row's dot decision: true when the report carries an
 *  unseen mark (the dot renders; the component owns the styling). */
export function hasUnseenFeedbackActivity(
  reportId: string,
  unseen: string[]
): boolean {
  return unseen.includes(reportId);
}

// ---------------------------------------------------------------
// State-machine bits
// ---------------------------------------------------------------

/** The open-report fetch's states (the RulesOpenState twin). */
export type FeedbackOpenState = 'idle' | 'loading' | 'ok' | 'missing' | 'error';

/** The detail panel's surfaces. */
export type FeedbackPanelSurface = 'landing' | 'file' | 'detail';

/**
 * Which surface the panel renders. Precedence: a routed report id
 * wins (a deep link or sidebar pick must not be hidden behind a
 * filing form); otherwise the local filing flag picks between the
 * filing form and the landing surface. startFile clears the route
 * before flipping the flag, so "both set" is not a reachable state -
 * the detail arm is the defensive winner if it ever happens.
 */
export function feedbackPanelSurface(
  routeId: string | null,
  filing: boolean
): FeedbackPanelSurface {
  if (routeId) return 'detail';
  return filing ? 'file' : 'landing';
}

/**
 * True when the error message is governOp's guard refusal - the
 * report's status moved between our read and the write. The store's
 * close/reopen path refetches the report before surfacing it, so the
 * panel shows the truth the refusal describes instead of a stale
 * detail.
 */
export function isFeedbackLostRaceError(message: string): boolean {
  return /status moved off ".*" before this (close|reopen) landed/.test(
    message
  );
}

// ---------------------------------------------------------------
// Panel action state (the RuleActionStatus twin)
// ---------------------------------------------------------------

/** The panel's one-flight-at-a-time actions. */
export type FeedbackAction = 'file' | 'reply' | 'close' | 'reopen';

/**
 * The panel's action state: one busy/done/error at a time, keyed to
 * the action that caused it so a follow-up click on a DIFFERENT
 * action replaces (never clobbers) the in-flight display.
 */
export type FeedbackActionState =
  | { kind: 'idle' }
  | { kind: 'busy'; action: FeedbackAction }
  | { kind: 'done'; action: FeedbackAction }
  | { kind: 'error'; action: FeedbackAction; message: string };

/**
 * The rendered notice for the current action state, or null when
 * nothing renders. Done text comes from the caller (each action's
 * success copy differs); busy and error copy is shared. The class
 * names map to the app's `subtle` / `error` text styles.
 */
export function feedbackActionNotice(
  state: FeedbackActionState,
  doneText: Record<FeedbackAction, string>
): { className: string; text: string } | null {
  if (state.kind === 'idle') return null;
  if (state.kind === 'busy') return { className: 'subtle', text: 'Working...' };
  if (state.kind === 'done') {
    return { className: 'subtle', text: doneText[state.action] };
  }
  return { className: 'error', text: state.message };
}
