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
  DESK_ALIVE_WINDOW_MINUTES,
  DESK_POLL_FRESH_MINUTES,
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
 * Shared stamp renderer behind filedDateLabel and threadStampLabel -
 * one formatting source so the list's minute form and the thread's
 * seconds form can never drift apart. Numeric parts only,
 * hand-padded - locale-independent by construction.
 *
 * Display zone: the browser's LOCAL zone (Jeff's 2026-12-23 ruling,
 * report 70a316ab). The conversion is strictly display-time - the
 * stored values stay UTC, and every comparison in this module
 * (deskSeenMarker's watermark check, deskLiveness's age math) runs
 * on parsed Date instants, never on rendered strings, so no
 * converted datetime can feed a comparison. The `timeZone` parameter
 * exists for TEST DETERMINISM: an unzoned stamp flips by machine
 * (the reason these renders were pinned to UTC before the ruling -
 * the followups-inspector precedent), so a test pins the exact
 * string by passing an IANA zone ('UTC', 'America/Denver') and keeps
 * a separate default-vs-local-zone assertion for the production
 * path. Production calls omit the parameter.
 */
const stampFormatters = new Map<string, Intl.DateTimeFormat>();
function stampFormatter(timeZone?: string): Intl.DateTimeFormat {
  const key = timeZone ?? '(local)';
  let fmt = stampFormatters.get(key);
  if (!fmt) {
    // h23: a 0-23 hour clock. The 12-hour default would render
    // midnight as "12" and stamp the thread with am/pm ambiguity.
    fmt = new Intl.DateTimeFormat('en-US', {
      ...(timeZone ? { timeZone } : {}),
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    stampFormatters.set(key, fmt);
  }
  return fmt;
}

function stampLabel(iso: string, withSeconds: boolean, timeZone?: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '';
  const parts = stampFormatter(timeZone).formatToParts(at);
  const num = (type: string): number => {
    const part = parts.find((p) => p.type === type);
    return part ? Number(part.value) : NaN;
  };
  const pad = (n: number) => String(n).padStart(2, '0');
  const [year, month, day, hour, minute, second] = [
    num('year'),
    num('month'),
    num('day'),
    num('hour'),
    num('minute'),
    num('second'),
  ];
  if ([year, month, day, hour, minute, second].some(Number.isNaN)) return '';
  const seconds = withSeconds ? `:${pad(second)}` : '';
  return (
    `${year}-${pad(month)}-${pad(day)}` +
    ` ${pad(hour)}:${pad(minute)}${seconds}`
  );
}

/**
 * "2026-12-17 10:00" stamp for the sidebar's list rows - the compact
 * form; the detail page's filed line and every thread row carry
 * seconds instead (see threadStampLabel). Rendered in the browser's
 * LOCAL time zone (see stampLabel for the ruling and the test
 * determinism note). Empty string for an unparseable stamp - the
 * caller renders nothing rather than a misleading epoch.
 */
export function filedDateLabel(iso: string, timeZone?: string): string {
  return stampLabel(iso, false, timeZone);
}

/**
 * Stamp ALWAYS rendered with seconds ("2026-12-17 10:00:30"): one
 * thread row, and the report detail's filed line (Jeff's 2026-12-21
 * split - the detail keeps full precision, the sidebar rows stay
 * minute-compact). The DB sorts full-precision timestamps, so a desk
 * reply landing seconds after the user's renders above it under
 * newest-first and a minute-precision stamp cannot tell the pair
 * apart; seconds everywhere the order must read truthfully (report
 * 20ac0d7e - Jeff's pick over conditional widening: simpler, and no
 * mixed-precision display). Rendered in the browser's LOCAL time
 * zone (see stampLabel for the ruling and the test determinism
 * note). Empty string for an unparseable stamp - the caller renders
 * nothing rather than a misleading epoch.
 */
export function threadStampLabel(iso: string, timeZone?: string): string {
  return stampLabel(iso, true, timeZone);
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
 * The desk-read receipt stamp for one thread message, or null when
 * the message does not qualify. The desk's read paths stamp ONE
 * desk_seen_at watermark on the report (the schema's column comment
 * has the design note); a message qualifies when its created_at is
 * at or before that stamp. No stamp yet (the desk has never read the
 * report - including every row filed before the column existed), an
 * unparseable value, or a message newer than the stamp all render
 * nothing: an absent receipt is the honest state, never a faked one.
 * The return value is the bare seen-at stamp in filedDateLabel's
 * format - the caller supplies the wording ("Seen by desk" on the
 * report card's meta row, "Read:" on the reply cards' stacked meta
 * lines), so one qualification feeds both renderings.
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
  return filedDateLabel(deskSeenAt);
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
// Desk liveness (the drawer heartbeat pill)
// ---------------------------------------------------------------

/** Refresh cadence for the desk-liveness read (the shared watch
 * store's poller). The heartbeat itself only moves at the desk's
 * poll cadence, so a half-minute re-read is all the honesty the
 * pill needs. */
export const DESK_REFRESH_MS = 30_000;

/** The indicator's three states: actively watching (green), inside
 * the alive window but past the poll cadence (yellow), or stale /
 * never stamped (gray). */
export type DeskLivenessState = 'watching' | 'quiet' | 'unattended';

export interface DeskLivenessVerdict {
  state: DeskLivenessState;
  /** The full label the row renders next to the dot. */
  label: string;
}

/** Minute-precise "N min ago" fragment for the pill label, or
 * "just now" inside the first minute - a sub-minute age rendering
 * as "0 min ago" would read as a rounding lie. */
function minutesAgoLabel(ageMs: number): string {
  const minutes = Math.max(0, Math.floor(ageMs / 60_000));
  return minutes === 0 ? 'just now' : `${minutes} min ago`;
}

/**
 * The desk-liveness verdict for the Feedback drawer's indicator,
 * from the heartbeat the desk CLI's poll/ack/arm cycle stamps
 * (app_config.feedback_desk_last_seen). Three bands:
 *
 *   - watching (green): under DESK_POLL_FRESH_MINUTES old - the
 *     desk's poll cadence is beating.
 *   - quiet (yellow): under DESK_ALIVE_WINDOW_MINUTES (the same
 *     window the edge tool's intake_status op uses, imported from
 *     the canonical constants so the two surfaces cannot drift)
 *     but past the poll cadence - the machine may be napping.
 *   - unattended (gray): older than that, or no stamp at all.
 *
 * Honest-absence posture (the intake_status op's contract): a
 * missing, empty, or unparseable stamp renders "No desk watching" -
 * never a stale time dressed up as live, and a failed read degrades
 * to the same gray rather than showing alive on uncertainty.
 * `nowMs` is injectable so the truth table is pin-able in tests.
 */
export function deskLiveness(
  lastSeen: string | null | undefined,
  nowMs: number = Date.now()
): DeskLivenessVerdict {
  const ABSENT: DeskLivenessVerdict = {
    state: 'unattended',
    label: 'No desk watching',
  };
  if (!lastSeen) return ABSENT;
  // Normalize pg's text rendering of a timestamptz ('2026-12-22
  // 10:00:00+00' - space separator, two-digit offset) into the shape
  // Date.parse accepts. The same column can be read through the CLI's
  // SQL path or PostgREST, and the edge tool's intakeStatusOp carries
  // the identical normalization (feedback-ops.ts normalizeTs) - a
  // stamp that parses there must parse here.
  const normalized = lastSeen
    .replace(' ', 'T')
    .replace(/([+-]\d{2})$/, '$1:00');
  const then = Date.parse(normalized);
  if (Number.isNaN(then)) return ABSENT;
  const ageMs = nowMs - then;
  const aliveMs = DESK_ALIVE_WINDOW_MINUTES * 60_000;
  if (ageMs < DESK_POLL_FRESH_MINUTES * 60_000) {
    return {
      state: 'watching',
      label: `Desk on watch · seen ${minutesAgoLabel(ageMs)}`,
    };
  }
  if (ageMs < aliveMs) {
    return {
      state: 'quiet',
      label: `Desk quiet · last seen ${minutesAgoLabel(ageMs)}`,
    };
  }
  return ABSENT;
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
