/**
 * The pure notify-ingest ROUTER: maps a notify-flagged log entry to
 * the ONE notify surface (the notifications module) that delivers it.
 *
 * The refined design (report bc314e8f): the EMIT site decides
 * notify-worthiness (the `notify: true` flag on the log entry -
 * edge tool, desk mirror, and the stream's terminal-event handler
 * all set it); this router HONORS the flag blindly - a non-flagged
 * entry never notifies, no matter its payload. What remains here is
 * payload recognition (which surface + what copy) and the fallback
 * for a flagged entry this router can't shape. Pure: no DOM, no
 * notifications import - the delivery hop lives in notify-ingest.ts
 * so tests pin the decision without touching browser APIs.
 */

import type { LogEntry } from '$lib/logger.svelte';
import {
  feedbackNotificationFromEvent,
  type FeedbackNotification,
} from './feedback-notifications';

export type NotifyRoute =
  | { surface: 'feedback'; args: FeedbackNotification }
  | { surface: 'turnComplete'; args: TurnNotifyArgs }
  | { surface: 'turnFailed'; args: TurnNotifyArgs }
  | { surface: 'generic'; args: { heading: string; body: string; tag: string } };

export interface TurnNotifyArgs {
  threadId: string;
  title: string;
  isActive: boolean;
  onClick: (threadId: string) => void;
}

export interface RouteContext {
  /** The thread the user is currently viewing (the isActive input
   * for the turn surfaces - computed at ingest time, per tab). */
  activeThreadId: string | null;
  /** Navigation for the turn notifications' click-to-thread. */
  navigate: (threadId: string) => void;
}

/**
 * Pull the event payload out of an entry's details. Two detail
 * shapes arrive here: edge-relayed entries carry the tagged-union
 * ({kind:'json', value}), local notify() emits carry the raw object.
 * Both end at the same json value.
 */
function eventPayload(entry: {
  details: unknown[];
}): Record<string, unknown> | null {
  for (const detail of entry.details) {
    let value: unknown = detail;
    if (
      typeof detail === 'object' && detail !== null && 'kind' in detail &&
      (detail as { kind: unknown }).kind === 'json'
    ) {
      value = (detail as unknown as { value: unknown }).value;
    }
    if (
      typeof value === 'object' && value !== null &&
      typeof (value as { event?: unknown }).event === 'string'
    ) {
      return value as Record<string, unknown>;
    }
  }
  return null;
}

/**
 * The one decision: which surface (if any) this flagged entry
 * notifies through. Returns null for an unflagged entry. A flagged
 * entry ALWAYS routes - an unshapable payload falls back to the
 * generic surface (the entry's own message), never dropped.
 *
 * Takes the minimal entry shape both origins satisfy: a full
 * LogEntry (local ingest) or the edge SerializableLogEntry (whose
 * details ride the tagged union before reconstitution).
 */
export function routeNotifyEntry(
  entry: Pick<LogEntry, 'details' | 'message' | 'source'> & { notify?: true },
  ctx: RouteContext,
): NotifyRoute | null {
  if (entry.notify !== true) return null;
  const payload = eventPayload(entry);

  if (payload?.event === 'status_change' || payload?.event === 'reply') {
    const args = feedbackNotificationFromEvent(
      payload as never as Parameters<typeof feedbackNotificationFromEvent>[0],
    );
    if (args) return { surface: 'feedback', args };
  }

  if (payload?.event === 'turn_complete' || payload?.event === 'turn_error') {
    const threadId = String(payload.thread_id ?? '');
    if (threadId) {
      return {
        surface: payload.event === 'turn_complete'
          ? 'turnComplete'
          : 'turnFailed',
        args: {
          threadId,
          title: typeof payload.title === 'string' ? payload.title : '',
          isActive: ctx.activeThreadId === threadId,
          onClick: (id) => ctx.navigate(id),
        },
      };
    }
  }

  return {
    surface: 'generic',
    args: {
      heading: 'Nak',
      body: entry.message,
      tag: `log:${entry.source ?? 'app'}`,
    },
  };
}
