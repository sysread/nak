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

/** An id PREFIX: 1-32 hex characters, no dashes - the short id `list`
 * prints is the first 8. Full uuids go through validateUuid instead;
 * a dashed partial is rejected so the like-pattern stays a plain hex
 * match on the canonical uuid rendering. */
const ID_PREFIX_RE = /^[0-9a-f]{1,32}$/i;

export function validateIdPrefix(value) {
  return typeof value === 'string' && ID_PREFIX_RE.test(value);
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

// The desk listing rows: filed_by rides every listing (list, search,
// resolve) so the desk can see which reports Jeff filed from the UI
// (filed_by='human') versus the chat model's (default 'nak').
const DESK_COLUMNS =
  'id, kind, status, status_note, title, tool_name, created_at, filed_by';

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

/** Column order for buildResolveSql - the parse contract the local
 * (tuples) transport reassembles rows by; keep the select and this
 * list in lockstep, with the free-text title last (localQueryRows
 * re-joins pipes into the last column). */
export const RESOLVE_COLUMNS = [
  'id', 'status', 'kind', 'created_at', 'filed_by', 'title',
];

/** Resolve an id to report rows: a full uuid matches exactly, a hex
 * prefix (lowercased) matches everything the canonical uuid text
 * starts with. Callers classify with resolvePrefix - exactly one row
 * proceeds, more than one is ambiguous, zero is not-found. */
export function buildResolveSql(idOrPrefix) {
  const exact = validateUuid(idOrPrefix);
  if (!exact && !validateIdPrefix(idOrPrefix)) {
    throw new Error(`not a valid report id or prefix: ${idOrPrefix}`);
  }
  const safe = escapeSqlString(String(idOrPrefix).toLowerCase());
  return (
    `select ${RESOLVE_COLUMNS.join(', ')} from public.feedback_reports ` +
    `where ${exact ? `id = '${safe}'` : `id::text like '${safe}%'`} ` +
    `order by created_at;`
  );
}

/** How many matches an ambiguous prefix lists before the bail tells
 * the operator to pass more characters. */
export const PREFIX_MATCH_LIST_CAP = 20;

/** Classify a buildResolveSql result. Pure so the three outcomes
 * (unique proceeds, ambiguous lists, none bails) are pinned without a
 * transport. */
export function resolvePrefix(matches, prefix) {
  if (!Array.isArray(matches) || matches.length === 0) {
    return { kind: 'none', prefix };
  }
  if (matches.length === 1) return { kind: 'unique', row: matches[0] };
  return {
    kind: 'ambiguous',
    prefix,
    rows: matches.slice(0, PREFIX_MATCH_LIST_CAP),
    total: matches.length,
  };
}

/** The desk's next item: the OLDEST report still status='open' -
 * in_progress rows are already being worked. select * so get-style
 * full rendering (body included) works off the one row. */
export function buildNextSql() {
  return (
    `select * from public.feedback_reports ` +
    `where status = 'open' ` +
    `order by created_at asc limit 1;`
  );
}

/** A report's reply thread, oldest first (reading order). */
export function buildThreadSql(reportId) {
  if (!validateUuid(reportId)) {
    throw new Error(`not a valid report id: ${reportId}`);
  }
  return (
    `select author, body, created_at from public.feedback_report_replies ` +
    `where report_id = '${escapeSqlString(reportId)}' ` +
    `order by created_at asc;`
  );
}

/** The desk's status write. The transition guard: the UPDATE only
 * lands when the row's CURRENT status still matches what the caller
 * read - a concurrent desk's move makes this a zero-row update the
 * CLI reports as a lost race instead of a silent overwrite (the
 * followups close-guard shape). */
/** The desk's status write, ATOMIC: one CTE updates the row (the
 * WHERE carries the expected current status - the transition guard -
 * PLUS the claim guard: another live desk's claim blocks this
 * write), inserts the audit row, posts the note as a desk thread
 * reply, and clears the claim (a transition releases it). One
 * command = claim-respecting transition + audit + visible reply.
 * When no note is given, the transition line itself is the reply
 * body (the channel never goes quiet on a transition). A zero-row
 * result is the lost-race OR claim-blocked signal (the CLI
 * distinguishes by re-reading). */
export function buildSetSql(
  id,
  expectedStatus,
  nextStatus,
  note = '',
  holder = null
) {
  if (!validateUuid(id)) throw new Error(`not a valid report id: ${id}`);
  if (!FEEDBACK_STATUSES.includes(nextStatus)) {
    throw new Error(`not a valid status: ${nextStatus}`);
  }
  if (!FEEDBACK_STATUSES.includes(expectedStatus)) {
    throw new Error(`not a valid expected status: ${expectedStatus}`);
  }
  const replyBody = note && note.trim()
    ? truncateNote(note.trim())
    : `status: ${nextStatus}`;
  const safeNote = escapeSqlString(replyBody);
  // The claim guard: a live foreign claim blocks the write; our own
  // claim never does. No holder configured = no claim guard (the
  // single-desk setup skips the ceremony). Claiming rides the
  // working transition: set -> in_progress CLAIMS the report;
  // leaving in_progress (open/done/wontfix) RELEASES it.
  const claimGuard = holder
    ? `and (desk_claim_holder is null or desk_claim_holder = '${escapeSqlString(holder)}' or desk_claim_expires < now()) `
    : '';
  const claimSet =
    holder && nextStatus === 'in_progress'
      ? `, desk_claim_holder = '${escapeSqlString(holder)}', desk_claim_expires = now() + interval '${DESK_CLAIM_TTL_MINUTES} minutes'`
      : '';
  const claimClear =
    holder && nextStatus !== 'in_progress'
      ? `, desk_claim_holder = null, desk_claim_expires = null`
      : '';
  return (
    `with moved as (` +
    `update public.feedback_reports ` +
    `set status = '${escapeSqlString(nextStatus)}', status_note = '${safeNote}'${claimSet}${claimClear} ` +
    `where id = '${escapeSqlString(id)}' ` +
    `and status = '${escapeSqlString(expectedStatus)}' ` +
    claimGuard +
    `returning id, status, user_id ` +
    `), audit as (` +
    `insert into public.feedback_status_transitions ` +
    `(report_id, actor, from_status, to_status, note) ` +
    `select id, 'desk', '${escapeSqlString(expectedStatus)}', status, '${safeNote}' from moved ` +
    `), reply as (` +
    `insert into public.feedback_report_replies ` +
    `(report_id, user_id, author, body) ` +
    `select id, user_id, 'desk', '${safeNote}' from moved ` +
    // The reply CTE's RETURNING is the query's output: replies carry
    // body (the note text), not the transitions table's to_status -
    // the new status comes from moved in the final join. A WITH of
    // only data-modifying statements needs a final SELECT.
    `returning id, report_id, body` +
    `) select m.id, m.status, r.body as status_note from reply r join moved m on m.id = r.report_id;`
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

/** The .mjs mirror of _shared/feedback-log.ts's feedbackLogMessage -
 * the script lib cannot import TS, so this copy is pinned for parity
 * by tests/feedback-script.test.ts. */
export function feedbackLogMessage(event) {
  const short = String(event.report_id ?? '').slice(0, 8);
  if (event.event === 'status_change') {
    return `report ${short}: ${event.from_status} -> ${event.to_status}`;
  }
  if (event.event === 'desk_seen') {
    return `desk read report ${short}`;
  }
  return `${event.author} replied on report ${short}`;
}

/**
 * The desk's drawer-notification emit: the same feedback log event
 * the edge tool publishes (report bc314e8f), mirrored into SQL
 * because the desk writes through the Management API / psql, not
 * the venice function - it has no service key for the broadcast
 * HTTP endpoint. realtime.send (the Realtime extension's DB-side
 * broadcast) publishes to the user's logs:<user_id> private topic;
 * the user_id resolves from the report row inside the DO block, so
 * the caller needs nothing but the report id.
 *
 * The DO block's exception handler makes the notify best-effort by
 * construction: a missing realtime.send or a transient error must
 * never fail a status write that already landed. NOTE the argument
 * order: this stack's realtime.send is (payload, event, topic,
 * private) - payload FIRST. A topic-first call matches NO overload
 * and the DO block would swallow the mismatch silently; the desk-lib
 * test pins the payload-first order for exactly that reason.
 */
export function buildNotifySql(reportId, event, message, { notify = true } = {}) {
  if (!validateUuid(reportId)) {
    throw new Error(`not a valid report id: ${reportId}`);
  }
  const safeMessage = escapeSqlString(message);
  // JSON.stringify output inside a single-quoted SQL string: only
  // single quotes need doubling (standard_conforming_strings is on,
  // so backslashes pass through literally, as JSON intends).
  const payload = JSON.stringify(event).replace(/'/g, "''");
  return (
    `do $$ begin\n` +
    `  perform realtime.send(\n` +
    `    jsonb_build_object(\n` +
    `      'timestamp', (extract(epoch from clock_timestamp()) * 1000)::bigint,\n` +
    `      'level', 'info',\n` +
    `      'source', 'feedback',\n` +
    `      'message', '${safeMessage}',\n` +
    `      'notify', ${notify ? 'true' : 'false'},\n` +
    `      'details', jsonb_build_array(jsonb_build_object(` +
    `'kind', 'json', 'value', '${payload}'::jsonb))\n` +
    `    ),\n` +
    `    'nak-log',\n` +
    `    'logs:' || (select user_id from public.feedback_reports ` +
    `where id = '${escapeSqlString(reportId)}'),\n` +
    `    true\n` +
    `  );\n` +
    `exception when others then\n` +
    `  null; -- best-effort: the desk write already landed\n` +
    `end $$;`
  );
}

/** Parse psql -At output (dev-sql --tuples): one row per line,
 * pipe-separated, mapped onto `columns` positionally. The LAST
 * column absorbs every remaining part, so a pipe inside that
 * column's value (a report title) re-joins correctly; the other
 * columns must be scalar. A newline inside a value still breaks the
 * line split - titles are single-line by construction, and this
 * format exists only for the desk's local QA path. */
export function parseTuplesRows(out, columns) {
  const last = columns.length - 1;
  return String(out)
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const parts = line.split('|');
      const row = {};
      columns.forEach((col, i) => {
        if (i < last) row[col] = parts[i] ?? null;
      });
      row[columns[last]] = parts.slice(last).join('|');
      return row;
    });
}

/** The "is there news" expression shared by poll and arm: the
 * epoch-able max of (a) open/in_progress report timestamps, (b)
 * ANY reply's timestamp, and (c) any transition's timestamp - a
 * chat-side close/reopen is exactly the event class the desk's
 * watcher exists to surface (the loop's final ack absorbs the
 * desk's own self-news). */
const LATEST_NEWS_EXPR =
  `greatest(` +
  `(select coalesce(max(created_at), 'epoch'::timestamptz) from public.feedback_reports where status in ('open', 'in_progress')), ` +
  `(select coalesce(max(created_at), 'epoch'::timestamptz) from public.feedback_report_replies), ` +
  `(select coalesce(max(created_at), 'epoch'::timestamptz) from public.feedback_status_transitions)` +
  `)`;

/** The poll condition: the newest thing the desk has not seen -
 * the LATEST_NEWS_EXPR max, compared against the watermark. */
export function buildPollSql() {
  return `select ${LATEST_NEWS_EXPR} as latest;`;
}

/** Column order for buildArmSql - the local (tuples) parse contract;
 * keep the select and this list in lockstep. */
export const ARM_COLUMNS = ['latest', 'open_count', 'in_progress_count'];

/** One row for arming the watcher: the same latest the poll compares
 * (so the arm's stamp and the confirm use one clock) plus the queue
 * shape the arm line reports. */
export function buildArmSql() {
  return (
    `select ${LATEST_NEWS_EXPR} as latest, ` +
    `(select count(*) from public.feedback_reports where status = 'open') as open_count, ` +
    `(select count(*) from public.feedback_reports where status = 'in_progress') as in_progress_count;`
  );
}

/** The desk's claim TTL: a dead desk's claim self-heals via this
 * expiry (the claim-RPC pattern's TTL semantics). */
export const DESK_CLAIM_TTL_MINUTES = 30;

/** The desk's id (the claim holder): validated-or-minted - the CLI
 * reads .nak/desk-id.json, passes the value here, and persists the
 * result (a uuid minted once per checkout, so two desk sessions on
 * two laptops get different holders and claims arbitrate them). */
export function deskId(existing) {
  return typeof existing === 'string' && validateUuid(existing)
    ? existing
    : crypto.randomUUID();
}

/** The desk's liveness heartbeat stamp: the poll/ack/arm cycle runs
 * this so the chat model's intake_status op can answer "is anyone
 * listening?" honestly (the service-role-equivalent Management API
 * write - the same trust boundary as the admin-allowlist upsert). */
export function buildHeartbeatSql() {
  return `update public.app_config set feedback_desk_last_seen = now() where id = true;`;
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

/** The desk's READ receipt stamp (the read-receipt feature): one
 * watermark per report, advanced to now() by every desk-side read of
 * that report. The UI derives per-message "Seen by desk" markers
 * from it (message created_at <= desk_seen_at), so ONE write per
 * read covers the whole thread - and a message filed after the stamp
 * correctly shows nothing until the desk reads again. The touch
 * trigger bumps updated_at on this write: the desk did touch the
 * row. */
export function buildDeskSeenSql(id) {
  if (!validateUuid(id)) throw new Error(`not a valid report id: ${id}`);
  return (
    `update public.feedback_reports ` +
    `set desk_seen_at = now() ` +
    `where id = '${escapeSqlString(id)}';`
  );
}

/** The per-report latest-activity expression (aliased `r`): the
 * epoch-able greatest of the report's own created_at, its replies',
 * and its transitions'. Shared verbatim by the desk-seen unseen
 * predicate (stamps + gates) and the ack refusal gate below, so the
 * "what counts as news" answer cannot drift between them. */
const REPORT_NEWS_GREATEST =
  `greatest(` +
  `r.created_at, ` +
  `(select coalesce(max(cr.created_at), '-infinity'::timestamptz) from public.feedback_report_replies cr where cr.report_id = r.id), ` +
  `(select coalesce(max(tr.created_at), '-infinity'::timestamptz) from public.feedback_status_transitions tr where tr.report_id = r.id)` +
  `)`;

/** The unseen-news predicate for one feedback_reports row (aliased
 * `r`): the report's latest activity is newer than its watermark.
 * Shared by the bulk stamp and both advance gates so the gate and
 * the stamp can never drift apart. */
const DESK_SEEN_NEWS_PREDICATE =
  `${REPORT_NEWS_GREATEST} > coalesce(r.desk_seen_at, '-infinity'::timestamptz)`;

/** The ack/arm stamp: the desk asserts it has seen the queue's news,
 * so every report whose latest activity - its own created_at, its
 * replies', or its transitions' - is newer than its watermark gets
 * stamped. Rows already read past stay untouched, so updated_at is
 * not churned across the whole queue on every ack. */
export function buildDeskSeenNewsSql() {
  return (
    `update public.feedback_reports r ` +
    `set desk_seen_at = now() ` +
    `where ${DESK_SEEN_NEWS_PREDICATE};`
  );
}

/** Column order for the desk-seen gate reads - keep the gate
 * selects and this list in lockstep (the ARM_COLUMNS pattern). */
export const DESK_SEEN_GATE_COLUMNS = ['id', 'user_id'];

/** The advance GATE for the desk-seen receipt (report 20ac0d7e):
 * the reports whose stamp is ABOUT to move - latest activity newer
 * than the watermark, the same predicate buildDeskSeenNewsSql
 * stamps on. The gate runs BEFORE the stamp (the stamp destroys the
 * pre-watermark the predicate compares against); its rows are the
 * emit list, so a read that advances nothing emits nothing. */
export function buildDeskSeenGateSql(id) {
  if (!validateUuid(id)) throw new Error(`not a valid report id: ${id}`);
  return (
    `select r.id, r.user_id from public.feedback_reports r ` +
    `where r.id = '${escapeSqlString(id)}' and ${DESK_SEEN_NEWS_PREDICATE};`
  );
}

/** The bulk gate for the ack/arm pass: one row per report with
 * unseen activity - the pass emits once per gated report, never per
 * stamped message and never twice in a pass. */
export function buildDeskSeenNewsGateSql() {
  return (
    `select r.id, r.user_id from public.feedback_reports r ` +
    `where ${DESK_SEEN_NEWS_PREDICATE};`
  );
}

/** Column order for the ack refusal gate reads - keep the gate
 * select and this list in lockstep (the ARM_COLUMNS pattern). The
 * title is LAST: the tuples transport re-joins pipes into the last
 * column, and a report title may contain a pipe. */
export const UNHANDLED_COLUMNS = ['id', 'title'];

/** The watermark value's SQL literal for the refusal gate. It comes
 * from OUR state file, but it is interpolated into raw SQL - so it
 * is validated (Date.parse, with the same '+00' offset
 * normalization isNewerThanWatermark uses) before quoting, and
 * anything absent or unparseable degrades to '-infinity' (no
 * watermark = everything is news, the same posture
 * isNewerThanWatermark takes). */
function watermarkSqlLiteral(watermarkIso) {
  if (typeof watermarkIso !== 'string' || !watermarkIso.trim()) {
    return `'-infinity'::timestamptz`;
  }
  const norm = watermarkIso.replace(/([+-]\d{2})$/, '$1:00');
  if (Number.isNaN(Date.parse(norm))) {
    return `'-infinity'::timestamptz`;
  }
  return `'${escapeSqlString(watermarkIso.trim())}'::timestamptz`;
}

/** The desk-activity expression for the ack refusal gate (aliased
 * `r`): the greatest of the DESK-authored rows only - replies with
 * author='desk', transitions with actor='desk'. Desk rows are
 * themselves news, so this is never newer than the report's news;
 * testing it `<` the news is exactly "the newest news is not
 * desk-authored" (a desk reply or set on the news = handled). */
const DESK_ACTIVITY_GREATEST =
  `greatest(` +
  `(select coalesce(max(dr.created_at), '-infinity'::timestamptz) from public.feedback_report_replies dr where dr.report_id = r.id and dr.author = 'desk'), ` +
  `(select coalesce(max(dt.created_at), '-infinity'::timestamptz) from public.feedback_status_transitions dt where dt.report_id = r.id and dt.actor = 'desk')` +
  `)`;

/** The ack REFUSAL gate (the ack-swallow bug, report acf1d4b9): the
 * reports an ack must NOT consume - a non-terminal report (status
 * open/in_progress) whose newest news (REPORT_NEWS_GREATEST) is
 * newer than the poll's current watermark AND carries no
 * desk-authored reply/transition after it. A report the HUMAN
 * closed from chat (terminal status set by the account actor) is
 * handled-by-the-human and never appears; a desk reply or set on
 * the news makes the report consumable. Oldest first, so a
 * multi-report refusal lists in the desk's working order. */
export function buildUnhandledGateSql(watermarkIso) {
  return (
    `select r.id, r.title from public.feedback_reports r ` +
    `where r.status in ('open', 'in_progress') ` +
    `and ${REPORT_NEWS_GREATEST} > ${watermarkSqlLiteral(watermarkIso)} ` +
    `and ${DESK_ACTIVITY_GREATEST} < ${REPORT_NEWS_GREATEST} ` +
    `order by r.created_at;`
  );
}

/** The ack refusal message for a buildUnhandledGateSql result: one
 * line per unhandled report (short id + title) plus the fix-it
 * instruction, or null when the gate is clear and the ack may
 * proceed. Pure - the CLI owns the exit. */
export function unhandledRefusalMessage(rows) {
  const list = (Array.isArray(rows) ? rows : [])
    .filter((r) => r?.id)
    .map((r) => `  [${String(r.id).slice(0, 8)}] ${r.title ?? ''}`);
  if (list.length === 0) return null;
  return (
    `Unhandled news - ack consumes nothing while a non-terminal report\n` +
    `carries news you have not handled (no desk reply or status set\n` +
    `after it). Reports waiting on you:\n` +
    list.join('\n') +
    `\nHandle each first (\`reply <id> <text>\` or \`set <id> <status>\`), then ack.`
  );
}

/** The .mjs mirror of _shared/feedback-log.ts's feedbackDeskSeenEvent
 * (parity-pinned). A quiet event: the browser refreshes the Seen
 * markers, never notifies - the emit site sends it notify-flagged
 * OFF. */
export function deskSeenEvent(reportId) {
  if (!validateUuid(reportId)) {
    throw new Error(`not a valid report id: ${reportId}`);
  }
  return { event: 'desk_seen', report_id: reportId };
}

/** Split one shell-rendered word list back into words. mise hands a
 * variadic positional over as a SINGLE env var whose value is the
 * words joined with spaces, quoting any word that needs it and
 * escaping inside the quotes (observed dialect, pinned in tests:
 * apostrophes as the POSIX close-quote-escape-reopen idiom, double
 * quotes and backslashes and tabs and newlines backslash-escaped,
 * the whole word wrapped in single quotes). Direct-argument runs
 * never go through this - argv is already a word list. */
export function splitShellWords(rendered) {
  const words = [];
  let cur = '';
  let started = false;
  let inQuotes = false;
  for (let i = 0; i < rendered.length; i++) {
    const c = rendered[i];
    if (inQuotes) {
      if (c === "'") {
        inQuotes = false;
      } else if (c === '\\') {
        const n = rendered[i + 1];
        if (n === '\\') {
          cur += '\\';
          i++;
        } else if (n === '"') {
          cur += '"';
          i++;
        } else if (n === 't') {
          cur += '\t';
          i++;
        } else if (n === 'n') {
          cur += '\n';
          i++;
        } else {
          // Unknown escape: keep the backslash literally rather than
          // swallow the character after it.
          cur += c;
        }
      } else {
        cur += c;
      }
    } else if (c === "'") {
      inQuotes = true;
      started = true;
    } else if (c === '\\' && rendered[i + 1] === "'") {
      // The POSIX apostrophe idiom surfaces here, between quote runs.
      cur += "'";
      i++;
      started = true;
    } else if (c === ' ') {
      if (started) {
        words.push(cur);
        cur = '';
        started = false;
      }
    } else {
      cur += c;
      started = true;
    }
  }
  if (started) words.push(cur);
  return words;
}

/** Fold the two argument sources into one argv-shaped array. Run
 * through mise, the feedback task's usage spec consumes argv: the op
 * lands in usage_cmd (empty string for the bare default), each
 * declared slot in its own usage_* env var. Run directly
 * (node scripts/feedback.mjs ...), argv is the source and the env
 * vars are absent. The rebuild lets every command keep parsing one
 * argv shape regardless of the transport. */
export function rebuildArgv(env = process.env) {
  if (env.usage_cmd === undefined) return process.argv.slice(2);
  const cmd = env.usage_cmd || 'list';
  const id = env.usage_id;
  switch (cmd) {
    case 'list':
      return ['list', ...(env.usage_all === 'true' ? ['--all'] : [])];
    case 'get':
      return ['get', ...(id === undefined ? [] : [id])];
    case 'search':
      return ['search', ...splitShellWords(env.usage_phrase ?? '')];
    case 'reply':
      return [
        'reply',
        ...(id === undefined ? [] : [id]),
        ...splitShellWords(env.usage_text ?? ''),
      ];
    case 'set': {
      const argv = ['set'];
      if (id !== undefined) argv.push(id);
      if (env.usage_status !== undefined) argv.push(env.usage_status);
      if (env.usage_note !== undefined) argv.push('--note', env.usage_note);
      if (env.usage_expected !== undefined) {
        argv.push('--expected', env.usage_expected);
      }
      return argv;
    }
    case 'next':
      return ['next'];
    case 'poll':
      return ['poll'];
    case 'ack':
      return ['ack'];
    case 'arm':
      return ['arm'];
    default:
      // Unknown op: hand it to the CLI's unknown-command bail so the
      // message stays in one place.
      return [cmd];
  }
}
