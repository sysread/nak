// Pure SQL builders + validation for the feedback desk CLIs
// (scripts/feedback.mjs, scripts/admin-grant.mjs). Deliberately
// library-shaped - no transport, no env, no prompts - so the
// status-guard, escaping, and allowlist-union logic is unit-testable
// (tests/feedback-script.test.ts), the scripts/lib/*.mjs pattern the
// backup/restore work established.
//
// SQL is interpolated by hand because the Management API query
// endpoint takes raw SQL with no parameter binding (the same
// constraint setup-supabase.mjs's writeConfigField works under).
// Every user-controlled value goes through validateUuid or
// escapeSqlString BEFORE it lands in a builder's output - the
// builders refuse to interpolate raw strings.

export const FEEDBACK_STATUSES = ['open', 'in_progress', 'done', 'wontfix'];

/** The desk listing shows the newest 200; the CLI reports truncation
 * when more come back (the headroom row makes that a one-query
 * check). */
export const DESK_LIST_LIMIT = 200;

/** The poll watermark file (inside the gitignored .nak/ dir): the
 * timestamp the last ack saw. */
export const POLL_STATE_RELPATH = '.nak/feedback-poll.json';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Escape a string for a Postgres single-quoted literal: double the
 * single quotes (standard-conforming strings; backslashes are
 * literal). */
export function escapeSqlString(value) {
  return value.replace(/'/g, "''");
}

export function truncateNote(value, cap = 500) {
  return value.length <= cap ? value : value.slice(0, cap);
}

const DESK_COLUMNS =
  'id, kind, status, status_note, title, tool_name, created_at';

/** The desk poll: open + in_progress across all users by default
 * (the administrator's queue), or every status with { all: true }.
 * Newest first; the limit carries one headroom row so the caller
 * can detect truncation. */
export function buildListSql({ all = false } = {}) {
  const where = all ? '' : `where status in ('open', 'in_progress') `;
  return (
    `select ${DESK_COLUMNS} from public.feedback_reports ` +
    `${where}order by created_at desc limit ${DESK_LIST_LIMIT + 1};`
  );
}

export function buildGetSql(id) {
  if (!validateUuid(id)) throw new Error(`not a valid report id: ${id}`);
  return (
    `select * from public.feedback_reports ` +
    `where id = '${escapeSqlString(id)}';`
  );
}

/** The desk's status write. The transition guard: the UPDATE only
 * lands when the row's CURRENT status still matches what the caller
 * read - a concurrent desk's move makes this a zero-row update the
 * CLI reports as a lost race instead of a silent overwrite (the
 * followups close-guard shape). */
export function buildSetSql(id, expectedStatus, nextStatus, note = '') {
  if (!validateUuid(id)) throw new Error(`not a valid report id: ${id}`);
  if (!FEEDBACK_STATUSES.includes(nextStatus)) {
    throw new Error(`not a valid status: ${nextStatus}`);
  }
  if (!FEEDBACK_STATUSES.includes(expectedStatus)) {
    throw new Error(`not a valid expected status: ${expectedStatus}`);
  }
  const safeNote = escapeSqlString(truncateNote(note ?? ''));
  return (
    `update public.feedback_reports ` +
    `set status = '${escapeSqlString(nextStatus)}', status_note = '${safeNote}' ` +
    `where id = '${escapeSqlString(id)}' ` +
    `and status = '${escapeSqlString(expectedStatus)}' ` +
    `returning id, status, status_note;`
  );
}

/** Cross-status title/body search for the desk. LIKE metacharacters
 * in the phrase are escaped so a "50% done" query searches for
 * "50% done", not a wildcard pattern. */
export function buildSearchSql(phrase) {
  const like = phrase
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
  const quoted = escapeSqlString(like);
  return (
    `select ${DESK_COLUMNS} from public.feedback_reports ` +
    `where title ilike '%${quoted}%' escape '\\' ` +
    `or body ilike '%${quoted}%' escape '\\' ` +
    `order by created_at desc limit 20;`
  );
}

/** Grant the admin allowlist: upsert the singleton row with the uuid
 * unioned into admin_user_ids (deduped). Idempotent - re-running
 * with an already-present uuid changes nothing. */
export function buildAdminUnionUpsertSql(userId) {
  if (!validateUuid(userId)) {
    throw new Error(`not a valid user id: ${userId}`);
  }
  return (
    `insert into public.app_config (id, admin_user_ids) ` +
    `values (true, array['${escapeSqlString(userId)}']::uuid[]) ` +
    `on conflict (id) do update set ` +
    `admin_user_ids = (select array_agg(distinct x) from unnest(` +
    `public.app_config.admin_user_ids || ` +
    `array['${escapeSqlString(userId)}']::uuid[]) x), ` +
    `updated_at = now();`
  );
}

/** Insert one desk-side reply (author='desk'; the chat model's tool
 * stamps 'assistant' - two writers, one thread). RETURNING makes the
 * missing-report case detectable: a foreign/missing id selects zero
 * rows, so zero rows come back. */
export function buildReplySql(reportId, body) {
  if (!validateUuid(reportId)) {
    throw new Error(`not a valid report id: ${reportId}`);
  }
  const safeBody = escapeSqlString(truncateNote(body ?? '', 2000));
  return (
    `insert into public.feedback_report_replies ` +
    `(report_id, user_id, author, body) ` +
    `select '${escapeSqlString(reportId)}', user_id, 'desk', '${safeBody}' ` +
    `from public.feedback_reports where id = '${escapeSqlString(reportId)}' ` +
    `returning id;`
  );
}

/** The poll condition: the newest thing the desk has not seen.
 * Returns the epoch-able max of (a) open/in_progress report
 * timestamps and (b) ANY reply's timestamp - a reply on a closed
 * report is still news ("still broken after your fix"). */
export function buildPollSql() {
  return (
    `select greatest(` +
    `(select coalesce(max(created_at), 'epoch'::timestamptz) from public.feedback_reports where status in ('open', 'in_progress')), ` +
    `(select coalesce(max(created_at), 'epoch'::timestamptz) from public.feedback_report_replies)` +
    `) as latest;`
  );
}

/** The ack write: fold the seen timestamp into the watermark file.
 * Pure function so the CLI owns the file IO and the test owns the
 * comparison. */
export function isNewerThanWatermark(latestIso, watermarkIso) {
  if (!latestIso) return false;
  // pg renders 'epoch'::timestamptz as '1970-01-01 ...' (the string
  // 'epoch' never reaches us): an epoch-valued latest is an empty
  // queue, i.e. quiet.
  if (latestIso.startsWith('1970-')) return false;
  // pg renders timestamptz offsets as '+00' (two-digit), which ES
  // Date.parse rejects (it wants '+00:00' or 'Z') - normalize so a
  // valid comparison can't read as NaN "no news".
  const norm = (s) => String(s).replace(/([+-]\d{2})$/, '$1:00');
  if (!watermarkIso) return true;
  const latest = Date.parse(norm(latestIso));
  const seen = watermarkIso ? Date.parse(norm(watermarkIso)) : 0;
  if (Number.isNaN(latest)) return false;
  if (Number.isNaN(seen)) return true;
  return latest > seen;
}
