/**
 * Shapes an event payload from a notify-flagged feedback log entry
 * into OS-notification copy (report bc314e8f). Pure: no DOM, no
 * reactive state.
 *
 * ROLE NOTE (the refined design): the notify DECISION moved to the
 * emit site - the edge tool and the desk CLI flag notify-worthy
 * events (`isNotifyWorthy` in $shared/feedback-log.ts: status
 * changes always, replies only for the out-of-band 'desk' author),
 * and the browser's ingest honors the flag blindly. This module only
 * renders the notification's shape FROM the event payload; a payload
 * it doesn't recognize returns null and the generic fallback in
 * notify-ingest.ts takes over.
 */

import type { FeedbackLogEvent } from '$shared/feedback-log';

export interface FeedbackNotification {
  /** Full report uuid - the OS notification tag is derived from it
   * so updates on the same report collapse instead of stacking. */
  reportId: string;
  tag: string;
  /** The notification's bold line. One small sentence. */
  heading: string;
  /** The notification's body line. Truncated to the ask_user cap's
   * precedent so long notes/bodies stay banner-sized. */
  body: string;
}

/** iOS PWA notifications silently truncate long bodies; the same
 * ~120-char cap the ask_user notification uses. */
const BODY_MAX_CHARS = 120;

function truncate(text: string): string {
  return text.length > BODY_MAX_CHARS
    ? text.slice(0, BODY_MAX_CHARS - 3).trimEnd() + '...'
    : text;
}

/**
 * Render the notification copy for a feedback event payload.
 * Returns null for a payload this renderer doesn't understand (the
 * caller's generic fallback owns that case).
 */
export function feedbackNotificationFromEvent(
  value: FeedbackLogEvent,
): FeedbackNotification | null {
  if (value.event === 'status_change') {
    return {
      reportId: value.report_id,
      tag: `feedback:${value.report_id}`,
      heading: 'Feedback report updated',
      body: truncate(`Status: ${value.from_status} -> ${value.to_status}`),
    };
  }
  if (value.event === 'reply') {
    return {
      reportId: value.report_id,
      tag: `feedback:${value.report_id}`,
      heading: 'Desk replied on your report',
      body: truncate(value.body),
    };
  }
  return null;
}
