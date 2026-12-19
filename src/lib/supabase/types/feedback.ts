/**
 * Feedback-domain row types: reports, reply threads, and the status
 * transition audit trail, exactly the shapes the /feedback route
 * returns (the ops module's ReportRow / ReplyRow / TransitionRow).
 * Re-exported through `../../supabase.ts` so consumers keep importing
 * from `$lib/supabase`.
 */

/**
 * One feedback report. `kind` is bug | friction | idea and `status`
 * is open | in_progress | done | wontfix (both DB check
 * constraints); kept as plain strings because the renderer treats
 * any unknown value as "no chip" rather than trusting the wire.
 * `tool_name` / `thread_id` are nullable provenance: which tool the
 * report is about, which chat thread filed it. `attachment_path` is
 * the screenshot pointer into the private `feedback` bucket (null =
 * none); the UI mints its signed URL on demand. `desk_seen_at` is
 * the desk's read-receipt watermark (null = never read): stamped by
 * the desk-side reads only, read by the browser to derive the
 * per-message "Seen by desk" markers.
 */
export interface FeedbackReport {
  id: string;
  kind: string;
  title: string;
  body: string;
  tool_name: string | null;
  attachment_path: string | null;
  thread_id: string | null;
  status: string;
  status_note: string | null;
  desk_seen_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * One reply on a report's thread. `author` is the three-way writer
 * identity ('human' | 'nak' | 'desk' after the M1 migration; legacy
 * 'assistant' rows were backfilled).
 */
export interface FeedbackReply {
  id: string;
  report_id: string;
  author: string;
  body: string;
  created_at: string;
}

/**
 * One row of the transition audit trail. `actor` is the ops module's
 * vocabulary ('account' | 'desk') - a different axis from the reply
 * author.
 */
export interface FeedbackTransition {
  id: string;
  report_id: string;
  actor: string;
  from_status: string;
  to_status: string;
  note: string | null;
  created_at: string;
}

/**
 * The get op's result: an honest miss shape ({found: false}) so a
 * foreign/deleted id reads as "no such report" instead of a transport
 * error, or the report with its thread and transition history,
 * newest-first (the ops module's query order).
 */
export type FeedbackDetail =
  | { found: false }
  | {
      found: true;
      report: FeedbackReport;
      replies: FeedbackReply[];
      transitions: FeedbackTransition[];
    };

/**
 * The list / search ops' result: the report rows plus the route's
 * honest-overflow note (present only when the listing hit its cap).
 */
export interface FeedbackListResult {
  reports: FeedbackReport[];
  note: string | null;
}

// --- Defensive coercers -------------------------------------------
// The route is our own function, but the store renders whatever comes
// back; these coerce row-by-row and drop malformed rows rather than
// poison the list (the rules types module's pattern).

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function coerceFeedbackReport(
  raw: Record<string, unknown>
): FeedbackReport | null {
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  return {
    id: raw.id,
    kind: asString(raw.kind),
    title: asString(raw.title),
    body: asString(raw.body),
    tool_name: asNullableString(raw.tool_name),
    attachment_path: asNullableString(raw.attachment_path),
    thread_id: asNullableString(raw.thread_id),
    status: asString(raw.status),
    status_note: asNullableString(raw.status_note),
    desk_seen_at: asNullableString(raw.desk_seen_at),
    created_at: asString(raw.created_at),
    updated_at: asString(raw.updated_at),
  };
}

export function coerceFeedbackReply(
  raw: Record<string, unknown>
): FeedbackReply | null {
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  return {
    id: raw.id,
    report_id: asString(raw.report_id),
    author: asString(raw.author),
    body: asString(raw.body),
    created_at: asString(raw.created_at),
  };
}

export function coerceFeedbackTransition(
  raw: Record<string, unknown>
): FeedbackTransition | null {
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  return {
    id: raw.id,
    report_id: asString(raw.report_id),
    actor: asString(raw.actor),
    from_status: asString(raw.from_status),
    to_status: asString(raw.to_status),
    note: asNullableString(raw.note),
    created_at: asString(raw.created_at),
  };
}

export function coerceFeedbackDetail(raw: unknown): FeedbackDetail | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.found !== true) {
    // The miss shape - the route returns {found: false} verbatim.
    return r.found === false ? { found: false } : null;
  }
  const reportRaw = r.report;
  if (typeof reportRaw !== 'object' || reportRaw === null) return null;
  const report = coerceFeedbackReport(reportRaw as Record<string, unknown>);
  if (!report) return null;
  const replies = Array.isArray(r.replies)
    ? r.replies
        .filter(
          (row): row is Record<string, unknown> =>
            typeof row === 'object' && row !== null
        )
        .map(coerceFeedbackReply)
        .filter((row): row is FeedbackReply => row !== null)
    : [];
  const transitions = Array.isArray(r.transitions)
    ? r.transitions
        .filter(
          (row): row is Record<string, unknown> =>
            typeof row === 'object' && row !== null
        )
        .map(coerceFeedbackTransition)
        .filter((row): row is FeedbackTransition => row !== null)
    : [];
  return { found: true, report, replies, transitions };
}

export function coerceFeedbackListResult(raw: unknown): FeedbackListResult | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.reports)) return null;
  const reports = r.reports
    .filter(
      (row): row is Record<string, unknown> =>
        typeof row === 'object' && row !== null
    )
    .map(coerceFeedbackReport)
    .filter((row): row is FeedbackReport => row !== null);
  return {
    reports,
    note: asNullableString(r.note),
  };
}
