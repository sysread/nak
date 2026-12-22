#!/usr/bin/env node
/*
 * mise run feedback -- the administrator's desk over the
 * feedback_reports queue: the chat model files bug/friction/idea
 * reports from inside nak; this task is how Jeff's local agent
 * sessions poll the open queue, read one, search, reply on the
 * thread, and close the loop by setting status + note where the
 * model sees it on its next read.
 *
 *   mise run feedback                         list open + in_progress
 *   mise run feedback list --all              list every status
 *   mise run feedback next                    oldest open report + thread
 *   mise run feedback get <id>                one report, body + thread
 *   mise run feedback search <phrase>         title/body ILIKE
 *   mise run feedback reply <id> <text>       desk-side thread reply
 *   mise run feedback set <id> <status> [--note "..."] [--expected <s>]
 *       statuses: open | in_progress | done | wontfix
 *   mise run feedback poll / ack              thatch-watcher pair:
 *       poll exits 0 when the queue has news since the watermark
 *       (1 = quiet, 3 = error); ack stamps the watermark - and
 *       REFUSES (exit 1) while a non-terminal report has unhandled
 *       news (no desk reply/set after it): handle first, never ack
 *       over it (report acf1d4b9)
 *   mise run feedback arm                     ack + confirm quiet:
 *       stamps the watermark, verifies the watcher will not fire
 *       immediately, and prints the queue state (exit 0 armed,
 *       1 = news landed while arming, 3 = error)
 *
 * Ids: every id argument accepts the FULL uuid or a hex PREFIX of it
 * (the short id `list` prints is the first 8 characters). A prefix
 * matching exactly one report proceeds; several lists them and bails;
 * none is a not-found bail.
 *
 * Target: the LINKED cloud project via the Management API (project
 * ref from .nak/state.json or $SUPABASE_PROJECT_REF, token from
 * `supabase login`) - bails with a fix-it message when either is
 * missing; NEVER prompts, so agent-driven runs fail loudly instead
 * of hanging on a TTY. NAK_TARGET=local instead spawns
 * scripts/dev-sql.mjs (psql against the local stack, loopback-
 * guarded there) so QA works without a Management API.
 *
 * Arguments reach this script two ways: through mise, the task's
 * usage spec consumes argv and hands each slot over as a usage_* env
 * var (rebuildArgv folds them back into argv shape); run directly,
 * argv is the source. `--help` through mise renders the spec's help
 * without running this script; the check below covers direct runs.
 *
 * SQL construction lives in scripts/lib/feedback.mjs (unit-tested);
 * every user-controlled value is validated or escaped there. runSql
 * already retries deadlocks (4 attempts) - this script adds no
 * retry of its own.
 */
import {
  banner,
  bail,
  step,
  info,
  ok,
  warn,
  fail,
} from './lib/ui.mjs';
import { readAccessToken, runSql } from './lib/supabase.mjs';
import { loadState } from './lib/state-file.mjs';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  ARM_COLUMNS,
  buildArmSql,
  buildDeskSeenGateSql,
  buildDeskSeenNewsGateSql,
  buildDeskSeenNewsSql,
  buildDeskSeenSql,
  buildGetSql,
  buildHeartbeatSql,
  buildListSql,
  buildNextSql,
  buildNotifySql,
  buildPollSql,
  buildReplySql,
  buildResolveSql,
  buildSearchSql,
  buildSetSql,
  buildThreadSql,
  buildUnhandledGateSql,
  deskId,
  deskSeenEvent,
  DESK_SEEN_GATE_COLUMNS,
  FEEDBACK_STATUSES,
  feedbackLogMessage,
  isNewerThanWatermark,
  parseTuplesRows,
  POLL_STATE_RELPATH,
  rebuildArgv,
  resolvePrefix,
  RESOLVE_COLUMNS,
  truncateNote,
  UNHANDLED_COLUMNS,
  unhandledRefusalMessage,
  validateIdPrefix,
  validateUuid,
} from './lib/feedback.mjs';

// --- target resolution -------------------------------------------------

/** The desk id (the claim holder): read .nak/desk-id.json, mint +
 * persist when absent. Lives in the same gitignored .nak dir as the
 * poll watermark; two checkouts = two desk ids = claims arbitrate. */
async function ensureDeskId() {
  const path = join(process.cwd(), '.nak', 'desk-id.json');
  try {
    const existing = JSON.parse(readFileSync(path, 'utf8')).desk_id;
    if (typeof existing === 'string' && validateUuid(existing)) return existing;
  } catch {
    // First claim on this checkout: mint + persist.
  }
  const id = deskId(null);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ desk_id: id }, null, 2));
  return id;
}

async function linkedRef() {
  if (process.env.SUPABASE_PROJECT_REF?.trim()) {
    return process.env.SUPABASE_PROJECT_REF.trim();
  }
  const state = await loadState();
  const ref = state?.supabase?.projectRef ?? null;
  if (!ref) {
    bail(
      'no Supabase project ref found.',
      'Run `mise run supabase-init` once, or set SUPABASE_PROJECT_REF.'
    );
  }
  return ref;
}

/** The local path: spawn dev-sql (it owns the loopback guard and the
 * `supabase status` DB_URL resolution) and resolve with the trimmed
 * psql table output. Callers either print it verbatim (get, reply,
 * local set) or regex out the one value they need (poll's
 * timestamp). */
function localQuery(sql) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['scripts/dev-sql.mjs', sql], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`dev-sql exited ${code} (see stderr above)`));
        return;
      }
      resolve(out.trim());
    });
    child.on('error', (err) => reject(err));
  });
}

/** The local path for queries the CLI must PARSE rather than show
 * (prefix resolution, the arm row): dev-sql --tuples runs psql -At,
 * one row per line, pipe-separated. The LAST column of `columns`
 * absorbs every remaining part, so a pipe inside that column's value
 * (a report title) re-joins correctly; the other columns must be
 * scalar. A newline inside a value still breaks the line split -
 * titles are single-line by construction, and this path exists for
 * QA. */
async function localQueryRows(sql, columns) {
  const out = await new Promise((resolve, reject) => {
    const child = spawn('node', ['scripts/dev-sql.mjs', '--tuples', sql], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let buf = '';
    child.stdout.on('data', (d) => (buf += d));
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`dev-sql exited ${code} (see stderr above)`));
        return;
      }
      resolve(buf);
    });
    child.on('error', (err) => reject(err));
  });
  return parseTuplesRows(out, columns);
}

// --- id resolution -------------------------------------------------------

/** One linked-mode query with the standard token/ref prelude. The
 * commands each owned this dance inline; resolution needed it too,
 * so the id helpers share it. */
async function linkedQuery(sql) {
  const token = await readAccessToken();
  if (!token) {
    bail(
      'No Supabase access token found.',
      'Run `supabase login` (or set SUPABASE_ACCESS_TOKEN), then retry.'
    );
  }
  const ref = await linkedRef();
  return runSql(ref, sql);
}

/** Accept a full uuid or a hex id prefix and return the report ROW
 * the desk should act on ({ id, ...columns }). A prefix matching
 * exactly one report proceeds; several list (capped) and bail; none
 * bails not-found. A full uuid short-circuits - no query, the
 * builders take it as-is - unless `always` asks for the row anyway
 * (`set` pre-reads the current status through the same query). */
async function resolveReportId(raw, { local, always = false } = {}) {
  const full = validateUuid(raw);
  if (!full && !validateIdPrefix(raw)) {
    bail(
      `not a report id or id prefix: ${raw}.`,
      'Pass the full uuid or a hex prefix (list prints the first 8 characters).'
    );
  }
  if (full && !always) return { id: raw, row: null };
  const sql = buildResolveSql(raw);
  const matches = local
    ? await localQueryRows(sql, RESOLVE_COLUMNS)
    : await linkedQuery(sql);
  const verdict = resolvePrefix(
    Array.isArray(matches) ? matches : [],
    String(raw).toLowerCase()
  );
  if (verdict.kind === 'unique') return { id: verdict.row.id, row: verdict.row };
  if (verdict.kind === 'none') {
    bail(`No report matching '${verdict.prefix}' - already deleted, or never existed.`);
  }
  bail(
    `Prefix '${verdict.prefix}' matches ${verdict.total} reports - pass more characters:`,
    verdict.rows.map(rowLine).join('\n')
  );
}

// --- output ------------------------------------------------------------

/** Best-effort drawer notify: after a state-changing write lands,
 * publish the same feedback log event the edge tool emits (report
 * bc314e8f) so the user's browser raises the OS notification and the
 * drawer line. Never fails the command - the write is the record;
 * the SQL builder's DO block swallows its own errors, and this catch
 * covers transport failures (missing token, Management API down). */
async function notifyDrawer(reportId, event, { local, notify = true }) {
  try {
    const sql = buildNotifySql(reportId, event, feedbackLogMessage(event), {
      notify,
    });
    if (local) {
      await localQuery(sql);
      return;
    }
    const token = await readAccessToken();
    if (!token) return;
    await runSql(await linkedRef(), sql);
  } catch (err) {
    warn(`drawer notification skipped (best-effort): ${err?.message ?? err}`);
  }
}

function shortId(id) {
  return id.slice(0, 8);
}

/** The desk-seen receipt stamp (best-effort, the heartbeat's shape):
 * a desk-side READ of a report is the receipt moment - the UI derives
 * "Seen by desk" markers from the watermark, so a failed stamp must
 * not fail the read; the next read re-stamps. */
async function stampDeskSeen(sql, local) {
  try {
    if (local) await localQuery(sql);
    else await runSql(await linkedRef(), sql);
  } catch (err) {
    warn(`desk-seen stamp skipped (best-effort): ${err?.message ?? err}`);
  }
}

/** The advance-gated desk-seen receipt (report 20ac0d7e): the gate
 * read runs FIRST (the stamp destroys the pre-watermark the gate
 * compares against), then the stamp lands unconditionally, then ONE
 * quiet desk-seen event goes out per gated report - the browser's
 * Seen markers land live, no reopen needed. A read that advances
 * nothing emits nothing; the bulk pass emits once per gated report
 * (never per stamped message). Best-effort end to end: a failed
 * gate or emit never fails the read - the stamp is the record and
 * the next read re-gates. */
async function stampDeskSeenLive(gateSql, stampSql, { local }) {
  let gate = [];
  try {
    gate = local
      ? await localQueryRows(gateSql, DESK_SEEN_GATE_COLUMNS)
      : (await linkedQuery(gateSql)) ?? [];
  } catch (err) {
    warn(`desk-seen gate skipped (best-effort): ${err?.message ?? err}`);
  }
  await stampDeskSeen(stampSql, local);
  for (const row of Array.isArray(gate) ? gate : []) {
    if (!row?.id) continue;
    try {
      await notifyDrawer(row.id, deskSeenEvent(row.id), { local, notify: false });
    } catch (err) {
      warn(`desk-seen notify skipped (best-effort): ${err?.message ?? err}`);
    }
  }
}

/** One line pair for a list row; a string so the ambiguous-prefix
 * bail can embed the same rendering. Rows Jeff filed from the web UI
 * carry a short [human] tag - the default (filed_by='nak', the chat
 * model) renders nothing, so the common case's output is unchanged. */
function rowLine(r) {
  const note = r.status_note ? `  note: ${r.status_note}` : '';
  const tag = r.filed_by === 'human' ? '  [human]' : '';
  return (
    `[${shortId(r.id)}] ${r.kind.padEnd(8)} ${r.status.padEnd(11)} ${r.title}${tag}${note}\n` +
    `           filed ${r.created_at}${r.tool_name ? `  tool: ${r.tool_name}` : ''}`
  );
}

function printRow(r) {
  console.log(rowLine(r));
}

function printFull(r) {
  console.log(`id:     ${r.id}`);
  console.log(`kind:   ${r.kind}   status: ${r.status}`);
  if (r.tool_name) console.log(`tool:   ${r.tool_name}`);
  if (r.thread_id) console.log(`thread: ${r.thread_id}`);
  // Same tag discipline as the list rows: the non-default filer is
  // the news (a UI-filed report reads differently than a chat-model
  // one), the default renders nothing.
  if (r.filed_by === 'human') console.log(`filed by: human (web UI)`);
  console.log(`filed:  ${r.created_at}   updated: ${r.updated_at}`);
  if (r.status_note) console.log(`note:   ${r.status_note}`);
  console.log(`title:  ${r.title}`);
  console.log(`body:   ${r.body}`);
}

function printThread(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    console.log('thread: (no replies)');
    return;
  }
  console.log(`thread (${rows.length} ${rows.length === 1 ? 'reply' : 'replies'}, oldest first):`);
  for (const reply of rows) {
    console.log(`\n  [${reply.author}  ${reply.created_at}]`);
    console.log(
      String(reply.body ?? '')
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n')
    );
  }
}

// --- help --------------------------------------------------------------

const HELP = `mise run feedback - the administrator's desk over the feedback_reports queue

Usage: mise run feedback [op]

Ops:
  list [--all]        List the queue (open + in_progress; --all adds done/wontfix)
  next                The oldest open report with its full reply thread
  get <id>            One report: body + reply thread. Every desk
                      read (get/next/ack/arm) stamps the report's
                      desk_seen_at receipt the UI renders as
                      "Seen by desk"
  search <phrase>     Title/body search across ALL statuses (always search
                      before treating an idea as new)
  reply <id> <text>   Desk-side reply on the report's thread
  set <id> <status> [--note "..."] [--expected <status>]
                      Statuses: open | in_progress | done | wontfix. The
                      write is transition-guarded: --expected asserts the
                      row's current status (retry after a lost race).
  poll                Watcher condition: exit 0 when the queue has news
                      since the watermark, 1 = quiet, 3 = error
  ack                 Stamp the poll watermark (what the desk has seen).
                      REFUSES (exit 1, nothing consumed) while a
                      non-terminal report has news newer than the
                      watermark that no desk reply/status set follows -
                      handle those first, then ack
  arm                 Ack + confirm quiet in one verb: stamps the
                      watermark, verifies the poll now reads quiet, prints
                      the queue state - register the watcher right after
                      (exit 0 armed, 1 = refused (unhandled news) or news
                      landed while arming; handle + re-run, 3 = error)

Ids: <id> takes the full uuid or a hex PREFIX of it (list prints the
first 8 characters). A prefix matching exactly one report proceeds;
several list and bail; none is a not-found bail.

Environment: SUPABASE_PROJECT_REF or .nak/state.json pick the linked
project; SUPABASE_ACCESS_TOKEN or \`supabase login\` supply the token.
NAK_TARGET=local goes through scripts/dev-sql.mjs (the local stack) for
QA - the real queue is the linked project. The script never prompts.`;

/** The local poll output is psql's aligned table; pull the first
 * timestamptz-looking token (the greatest() row). Negative UTC
 * offsets included - a '-07' render must not read as "no data". */
function localLatestFromTable(out) {
  const m = out.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?[-+]\d{2}/);
  return m ? m[0].replace(' ', 'T') : null;
}

/** Stamp the poll watermark (what ack does; arm reuses it). An empty
 * queue's rendered epoch stamps as-is: it reads quiet against any
 * real news. */
async function stampWatermark(latest) {
  const statePath = join(process.cwd(), POLL_STATE_RELPATH);
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(
    statePath,
    JSON.stringify({ last_seen: latest ?? new Date().toISOString() }, null, 2)
  );
}

// --- commands ----------------------------------------------------------

async function main() {
  const argv = rebuildArgv();
  // Help wins over everything (direct runs only - through mise, the
  // spec's help renders without executing this script).
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return;
  }
  banner('Nak - feedback desk');
  const target = process.env.NAK_TARGET?.trim() || 'linked';
  const local = target === 'local';

  const cmd = argv[0] ?? 'list';
  const rest = argv.slice(1);

  // set: linked or local, same SQL, different transport. The
  // transition guard needs the row's CURRENT status in the WHERE -
  // the resolution query pre-reads it (unless --expected overrides,
  // for the retry-after-a-lost-race case with a full uuid already in
  // hand), then the write lands conditionally. A concurrent desk's
  // move between the read and the write shows up as a zero-row
  // update, not a silent overwrite. The CLAIM: the desk id (a uuid
  // persisted per checkout in .nak/desk-id.json) rides every set -
  // in_progress claims the report, leaving releases it, and a live
  // foreign claim blocks (two laptops arbitrate; TTL self-heals a
  // dead desk).
  if (cmd === 'set') {
    const [rawId, nextStatus] = rest;
    const noteIdx = rest.indexOf('--note');
    const flagNote = noteIdx >= 0 ? rest[noteIdx + 1] ?? '' : '';
    const expectedIdx = rest.indexOf('--expected');
    const expectedOverride = expectedIdx >= 0 ? rest[expectedIdx + 1] : null;
    // The positional note (Jeff's ergonomics report dc00ea81:
    // multi-word notes typed bare died at mise's 'unexpected
    // word'... they still do through mise - the usage spec's
    // variadic positional is the fix there - but a direct run
    // gets the words joined here). --note wins when both exist.
    const positional = [];
    for (let i = 2; i < rest.length; i++) {
      if (rest[i] === '--note' || rest[i] === '--expected') {
        i++; // skip the flag's value
        continue;
      }
      positional.push(rest[i]);
    }
    const note = flagNote || positional.join(' ').trim();
    if (!rawId || !(validateUuid(rawId) || validateIdPrefix(rawId))) {
      bail('set requires a report id (uuid or id prefix).');
    }
    if (!FEEDBACK_STATUSES.includes(nextStatus)) {
      bail(`set requires a status: ${FEEDBACK_STATUSES.join(' | ')}.`);
    }
    if (expectedOverride && !FEEDBACK_STATUSES.includes(expectedOverride)) {
      bail(`--expected must be one of: ${FEEDBACK_STATUSES.join(' | ')}.`);
    }
    step(1, 'Setting status (transition-guarded)');
    let expected = expectedOverride;
    let id = rawId;
    if (!expected || !validateUuid(rawId)) {
      const resolved = await resolveReportId(rawId, { local, always: true });
      id = resolved.id;
      if (!expected) expected = resolved.row.status;
    }
    const holder = await ensureDeskId();
    const sql = buildSetSql(id, expected, nextStatus, note, holder);
    if (local) {
      console.log(await localQuery(sql));
      await notifyDrawer(
        id,
        {
          event: 'status_change',
          report_id: id,
          from_status: expected,
          to_status: nextStatus,
          note: note && note.trim() ? truncateNote(note.trim()) : `status: ${nextStatus}`,
          actor: 'desk',
        },
        { local }
      );
      return;
    }
    const ref = await linkedRef();
    const rows = await runSql(ref, sql);
    const landed = Array.isArray(rows) ? rows : [];
    if (landed.length === 0) {
      bail(
        `Zero rows updated - the report's status moved off '${expected}' before this write.`,
        'Another desk moved it. Re-read with `mise run feedback get ' + shortId(id) + '` and retry.'
      );
    }
    ok(`Report ${shortId(id)} -> ${landed[0].status}`);
    if (landed[0].status_note) info(`note: ${landed[0].status_note}`);
    await notifyDrawer(
      id,
      {
        event: 'status_change',
        report_id: id,
        from_status: expected,
        to_status: landed[0].status,
        note: landed[0].status_note ?? '',
        actor: 'desk',
      },
      { local: false }
    );
    return;
  }

  if (cmd === 'list' || cmd === 'search') {
    const all = rest.includes('--all');
    const sql =
      cmd === 'list'
        ? buildListSql({ all })
        : (() => {
            const phrase = rest.filter((a) => !a.startsWith('--')).join(' ').trim();
            if (!phrase) bail('search requires a phrase.');
            return buildSearchSql(phrase);
          })();
    if (local) {
      console.log(await localQuery(sql));
      return;
    }
    step(1, cmd === 'list' ? 'Listing the queue' : 'Searching reports');
    const token = await readAccessToken();
    if (!token) {
      bail(
        'No Supabase access token found.',
        'Run `supabase login` (or set SUPABASE_ACCESS_TOKEN), then retry.'
      );
    }
    const ref = await linkedRef();
    const rows = await runSql(ref, sql);
    const list = Array.isArray(rows) ? rows : [];
    if (list.length === 0) {
      info('Queue clear - no matching reports.');
      return;
    }
    const truncated =
      cmd === 'list' && list.length > 200 ? list.slice(0, 200) : list;
    for (const r of truncated) printRow(r);
    if (truncated.length !== list.length) {
      info(`Showing 200 of ${list.length} - narrow with search or --all.`);
    } else if (cmd === 'list' && !all) {
      info('Open work only - `mise run feedback list --all` shows done/wontfix.');
    }
    return;
  }

  if (cmd === 'get') {
    const rawId = rest[0];
    if (!rawId || !(validateUuid(rawId) || validateIdPrefix(rawId))) {
      bail('get requires a report id (uuid or id prefix).');
    }
    step(1, 'Fetching report');
    const { id } = await resolveReportId(rawId, { local });
    // get is the desk's full detail read: the report AND its reply
    // thread (the model-side get returns replies too). The thread is
    // load-bearing for the receipt: without it the desk had no CLI
    // path to a CLOSED report's thread at all - the exact thread
    // Jeff's read-receipts ask about - and a get-stamped receipt
    // could claim a thread the desk never saw.
    if (local) {
      const out = await localQuery(buildGetSql(id));
      console.log(out);
      // The thread query needs the report id - the id is the report
      // table's FIRST uuid column (select * order), same as next.
      const m = out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      if (m) console.log(await localQuery(buildThreadSql(m[0])));
      await stampDeskSeenLive(buildDeskSeenGateSql(id), buildDeskSeenSql(id), { local: true });
      return;
    }
    const rows = await linkedQuery(buildGetSql(id));
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) {
      bail(`No report with id ${id} - already deleted, or never existed.`);
    }
    printFull(row);
    printThread(await linkedQuery(buildThreadSql(row.id)));
    await stampDeskSeenLive(buildDeskSeenGateSql(id), buildDeskSeenSql(id), { local: false });
    return;
  }

  if (cmd === 'reply') {
    const rawId = rest[0];
    const text = rest.slice(1).join(' ').trim();
    if (!rawId || !(validateUuid(rawId) || validateIdPrefix(rawId))) {
      bail('reply requires a report id (uuid or id prefix).');
    }
    if (!text) bail('reply requires text (in quotes if it has spaces).');
    step(1, 'Replying (author: desk)');
    const { id } = await resolveReportId(rawId, { local });
    if (local) {
      // Print the RETURNING table: "(0 rows)" is the missing-report
      // signal in local mode.
      console.log(await localQuery(buildReplySql(id, text)));
      await notifyDrawer(
        id,
        { event: 'reply', report_id: id, author: 'desk', body: text },
        { local }
      );
      return;
    }
    // The insert SELECTs the report row for user_id, so a foreign or
    // missing id inserts zero rows - the RETURNING makes that
    // detectable, reported instead of swallowed.
    const rows = await linkedQuery(buildReplySql(id, text));
    if (!Array.isArray(rows) || rows.length === 0) {
      bail(`No report with id ${id} - the reply did not land.`);
    }
    ok('Reply filed.');
    await notifyDrawer(
      id,
      { event: 'reply', report_id: id, author: 'desk', body: text },
      { local: false }
    );
    return;
  }

  if (cmd === 'next') {
    // The desk's most common read as one verb: the oldest report
    // still open (in_progress rows are being worked) with its full
    // reply thread. Read-only.
    step(1, 'Fetching the oldest open report');
    if (local) {
      // Local QA prints the psql tables verbatim, like the other
      // local reads. The thread query needs the report id - the id
      // is the report table's FIRST uuid column (select * order).
      const out = await localQuery(buildNextSql());
      console.log(out);
      const m = out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      if (!m) return;
      console.log(await localQuery(buildThreadSql(m[0])));
      await stampDeskSeenLive(buildDeskSeenGateSql(m[0]), buildDeskSeenSql(m[0]), { local: true });
      return;
    }
    const rows = await linkedQuery(buildNextSql());
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) {
      info(
        'Queue clear - nothing open. In-progress reports are being worked (`mise run feedback list` shows them).'
      );
      return;
    }
    printFull(row);
    printThread(await linkedQuery(buildThreadSql(row.id)));
    await stampDeskSeenLive(buildDeskSeenGateSql(row.id), buildDeskSeenSql(row.id), { local: false });
    return;
  }

  if (cmd === 'poll' || cmd === 'ack' || cmd === 'arm') {
    // Watcher conditions (thatch_watch_command_create): poll exits 0
    // when the queue has news newer than the watermark, 1 when it
    // does not, 3 on a config/query error - a terminal failure must
    // be distinguishable from a quiet queue when a watcher never
    // fires. ack stamps the watermark (the desk loop runs it after
    // working the queue). arm = ack + confirm quiet as one verb: a
    // one-shot watcher cannot go up while news is pending (poll
    // would fire immediately), so arm stamps and then verifies the
    // poll condition reads quiet, printing the queue shape to arm
    // over. Output is discarded by the watcher; keep poll/ack
    // silent-ish and FAST. Local mode works too (QA + dev watcher
    // testing); the real queue is the linked project.
    if (!local) {
      const token = await readAccessToken();
      if (!token) {
        if (cmd === 'poll') {
          // A config error is a TERMINAL failure: exit 3, not the
          // quiet 1 - a watcher on exit_codes [0, 3] must fire on
          // this instead of silently never firing.
          process.stderr.write(
            'feedback poll error: no Supabase access token. Run `supabase login` (or set SUPABASE_ACCESS_TOKEN).\n'
          );
          process.exit(3);
        }
        bail(
          'No Supabase access token found.',
          'Run `supabase login` (or set SUPABASE_ACCESS_TOKEN), then retry.'
        );
      }
    }
    const queryNews = async (sql, columns) => {
      try {
        if (local) {
          // Aligned-table output parses only the scalar latest
          // (localLatestFromTable); the arm row asks for tuples.
          return columns
            ? await localQueryRows(sql, columns)
            : localLatestFromTable(await localQuery(sql));
        }
        const rows = await runSql(await linkedRef(), sql);
        if (!columns) {
          const latestRaw = Array.isArray(rows) ? rows[0]?.latest : null;
          // pg renders timestamptz as an ISO-ish string; normalize
          // the space form so Date.parse sees it.
          return typeof latestRaw === 'string' ? latestRaw.replace(' ', 'T') : null;
        }
        return Array.isArray(rows) ? rows : [];
      } catch (err) {
        process.stderr.write(
          `feedback ${cmd} error: ${err?.message ?? err}\n`
        );
        process.exit(3);
      }
    };
    const statePath = join(process.cwd(), POLL_STATE_RELPATH);
    let watermark = null;
    try {
      watermark = JSON.parse(readFileSync(statePath, 'utf8')).last_seen ?? null;
    } catch {
      // No watermark yet: everything is news.
    }
    // The ack REFUSAL gate (the ack-swallow bug, report acf1d4b9):
    // ack used to advance the watermark to the queue's newest news
    // even when the desk had not handled it - a report filed
    // between the last poll and the ack was consumed unseen (its
    // created_at fell under the new watermark, so the poll never
    // fired again) and even got its desk_seen_at receipt stamped
    // unread. The gate: while a non-terminal report's newest news
    // is newer than the watermark AND carries no desk-authored
    // reply/transition after it, ack consumes NOTHING - it names
    // the reports and exits 1 (a refused ack writes nothing, not
    // even the heartbeat). The desk replies/sets on each first,
    // then acks cleanly. A terminal report the HUMAN closed from
    // chat is handled-by-the-human and never blocks. arm refuses
    // the same way: arming asserts a handled queue.
    const refuseUnhandled = async () => {
      const gated = await queryNews(
        buildUnhandledGateSql(watermark),
        UNHANDLED_COLUMNS
      );
      const message = unhandledRefusalMessage(gated);
      if (!message) return;
      fail(message);
      process.exit(1);
    };
    // The liveness heartbeat: a successful poll/ack/arm run proves
    // the desk session is present, so stamp it (the tool's
    // intake_status op reads it). Best-effort: a failed stamp must
    // not corrupt the poll's exit code - the desk reads as
    // unattended, which is then TRUE for the model, and the next
    // successful run re-stamps.
    const stampHeartbeat = async () => {
      try {
        if (local) await localQuery(buildHeartbeatSql());
        else await runSql(await linkedRef(), buildHeartbeatSql());
      } catch (err) {
        process.stderr.write(
          `feedback heartbeat stamp failed: ${err?.message ?? err}\n`
        );
      }
    };
    if (cmd === 'poll') {
      const latest = await queryNews(buildPollSql());
      await stampHeartbeat();
      if (isNewerThanWatermark(latest, watermark)) process.exit(0);
      process.exit(1);
    }
    if (cmd === 'ack') {
      // The refusal gate runs FIRST: nothing below (poll read,
      // heartbeat, watermark, receipts) happens while unhandled
      // news exists.
      await refuseUnhandled();
      // Stamp what the desk is about to see / has just handled.
      const latest = await queryNews(buildPollSql());
      await stampHeartbeat();
      await stampWatermark(latest);
      // The receipt half of ack: the desk asserts it has seen the
      // queue's news, so every report with unseen activity gets its
      // desk_seen_at watermark advanced (the reads it skipped -
      // e.g. news identified via list, which does not stamp - are
      // covered by this assertion). The gate runs first; each
      // advanced report emits one quiet desk-seen event.
      await stampDeskSeenLive(
        buildDeskSeenNewsGateSql(),
        buildDeskSeenNewsSql(),
        { local }
      );
      ok(`Watermark stamped: ${latest ?? 'now'}.`);
      return;
    }
    // arm: stamp the queue's newest timestamp (ack), then confirm the
    // poll condition reads quiet against it - news landing between
    // the stamp and the confirm is the one race, reported, never
    // papered over. The refusal gate runs first: arming asserts a
    // handled queue, so unhandled news refuses the arm too.
    await refuseUnhandled();
    const armRows = await queryNews(buildArmSql(), ARM_COLUMNS);
    const armRow = Array.isArray(armRows) ? armRows[0] : null;
    const latest = armRow?.latest ?? null;
    const openCount = Number(armRow?.open_count ?? 0);
    const inProgress = Number(armRow?.in_progress_count ?? 0);
    await stampWatermark(latest);
    await stampHeartbeat();
    // Same receipt half as ack: arming asserts the queue is handled.
    await stampDeskSeenLive(
      buildDeskSeenNewsGateSql(),
      buildDeskSeenNewsSql(),
      { local }
    );
    const confirmLatest = await queryNews(buildPollSql());
    if (isNewerThanWatermark(confirmLatest, latest ?? new Date().toISOString())) {
      warn(
        `News landed while arming (${openCount} open, ${inProgress} in_progress) - re-run 'mise run feedback arm'.`
      );
      process.exit(1);
    }
    ok(
      `Queue quiet: ${openCount} open, ${inProgress} in_progress (watermark ${latest ?? 'now'}).` +
        ` Arm your watcher now: thatch_watch_command_create on 'cd <main-checkout> && mise run feedback poll'.`
    );
    return;
  }

  bail(
    `unknown command "${cmd}".`,
    'Commands: list [--all] | next | get <id> | search <phrase> | reply <id> <text> | set <id> <status> [--note "..."] [--expected <status>] | poll | ack | arm'
  );
}

main().catch((err) => {
  bail(err?.message ?? String(err));
});
