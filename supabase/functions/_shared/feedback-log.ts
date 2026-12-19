// The feedback log-event contract: what the feedback subsystem emits
// onto the user's `logs:<userId>` Broadcast topic when a report's
// state changes, and how the browser classifies those entries into
// OS notifications.
//
// Three writers, one shape:
//   - the edge `feedback` tool's state-changing ops (close / reopen /
//     reply) via createEdgeLogger (source 'feedback');
//   - the desk CLI's set / reply, which mirror the same event as a
//     realtime.send DO block in their SQL (scripts/lib/feedback.mjs
//     buildNotifySql - it cannot import TS, so the .mjs copy is
//     pinned for parity by tests/feedback-script.test.ts);
//   - creation is deliberately NOT an event: the reporter is present
//     in the conversation or the form they filed from (Jeff's call on
//     report bc314e8f).
//
// The event object travels as ONE json detail on an ordinary log
// entry (SerializableLogEntry, source 'feedback'), so the Logs drawer
// renders the line passively and the browser notification classifier
// (src/lib/ui/feedback-notifications.ts) reads the same detail. Both
// sides import this module through the $shared alias.

export const FEEDBACK_LOG_SOURCE = 'feedback';

export interface FeedbackStatusChangeEvent {
  event: 'status_change';
  report_id: string;
  from_status: string;
  to_status: string;
  note: string;
  /** Who moved it: 'account' (chat/UI) or 'desk' (the CLI). */
  actor: string;
}

export interface FeedbackReplyEvent {
  event: 'reply';
  report_id: string;
  /** The reply writer: 'nak' | 'human' | 'desk'. */
  author: string;
  body: string;
}

/**
 * The desk CLI's read receipt (report 20ac0d7e): the desk_seen_at
 * stamp path advanced past previously-unseen messages. Quiet by
 * design - the Seen markers are the signal, so the emit site never
 * sets the notify flag and no OS banner fires.
 */
export interface FeedbackDeskSeenEvent {
  event: 'desk_seen';
  report_id: string;
}

export type FeedbackLogEvent =
  | FeedbackStatusChangeEvent
  | FeedbackReplyEvent
  | FeedbackDeskSeenEvent;

/** The drawer's short id convention (the desk CLI prints the same). */
export function shortReportId(reportId: string): string {
  return reportId.slice(0, 8);
}

export function feedbackStatusChangeEvent(
  reportId: string,
  fromStatus: string,
  toStatus: string,
  note: string,
  actor: string,
): FeedbackStatusChangeEvent {
  return {
    event: 'status_change',
    report_id: reportId,
    from_status: fromStatus,
    to_status: toStatus,
    note,
    actor,
  };
}

export function feedbackReplyEvent(
  reportId: string,
  author: string,
  body: string,
): FeedbackReplyEvent {
  return { event: 'reply', report_id: reportId, author, body };
}

export function feedbackDeskSeenEvent(
  reportId: string,
): FeedbackDeskSeenEvent {
  return { event: 'desk_seen', report_id: reportId };
}

/** The drawer line for the event (the message next to the source
 * tag). One compact sentence; the event object carries the details. */
export function feedbackLogMessage(event: FeedbackLogEvent): string {
  const short = shortReportId(event.report_id);
  if (event.event === 'status_change') {
    return `report ${short}: ${event.from_status} -> ${event.to_status}`;
  }
  if (event.event === 'desk_seen') {
    return `desk read report ${short}`;
  }
  return `${event.author} replied on report ${short}`;
}

/**
 * The notify decision, made ONCE at the emit site: status changes
 * are always notify-worthy (any actor - the desk picking a report
 * up is news even though Jeff could have typed it himself), replies
 * only for NON-SELF authors ('desk' is out-of-band; 'nak' replies
 * happen inside Jeff's own conversation and 'human' replies are
 * typed by him in the UI). The browser's ingest honors the flag
 * blindly - it never re-classifies.
 */
export function isNotifyWorthy(event: FeedbackLogEvent): boolean {
  if (event.event === 'status_change') return true;
  if (event.event !== 'reply') return false;
  return event.author === 'desk';
}
