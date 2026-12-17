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
 *   mise run feedback get <id>                one report, full body
 *   mise run feedback search <phrase>         title/body ILIKE
 *   mise run feedback reply <id> <text>       desk-side thread reply
 *   mise run feedback set <id> <status> [--note "..."] [--expected <s>]
 *       statuses: open | in_progress | done | wontfix
 *   mise run feedback poll / ack              thatch-watcher pair:
 *       poll exits 0 when the queue has news since the watermark
 *       (1 = quiet, 3 = error); ack stamps the watermark
 *
 * Target: the LINKED cloud project via the Management API (project
 * ref from .nak/state.json or $SUPABASE_PROJECT_REF, token from
 * `supabase login`) - bails with a fix-it message when either is
 * missing; NEVER prompts, so agent-driven runs fail loudly instead
 * of hanging on a TTY. NAK_TARGET=local instead spawns
 * scripts/dev-sql.mjs (psql against the local stack, loopback-
 * guarded there) so QA works without a Management API.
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
} from './lib/ui.mjs';
import { readAccessToken, runSql } from './lib/supabase.mjs';
import { loadState } from './lib/state-file.mjs';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  buildGetSql,
  buildListSql,
  buildPollSql,
  buildReplySql,
  buildSearchSql,
  buildSetSql,
  FEEDBACK_STATUSES,
  POLL_STATE_RELPATH,
  isNewerThanWatermark,
  validateUuid,
} from './lib/feedback.mjs';

// --- target resolution -------------------------------------------------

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

// --- output ------------------------------------------------------------

function shortId(id) {
  return id.slice(0, 8);
}

function printRow(r) {
  const note = r.status_note ? `  note: ${r.status_note}` : '';
  console.log(
    `[${shortId(r.id)}] ${r.kind.padEnd(8)} ${r.status.padEnd(11)} ${r.title}${note}`
  );
  console.log(
    `           filed ${r.created_at}${r.tool_name ? `  tool: ${r.tool_name}` : ''}`
  );
}

function printFull(r) {
  console.log(`id:     ${r.id}`);
  console.log(`kind:   ${r.kind}   status: ${r.status}`);
  if (r.tool_name) console.log(`tool:   ${r.tool_name}`);
  if (r.thread_id) console.log(`thread: ${r.thread_id}`);
  console.log(`filed:  ${r.created_at}   updated: ${r.updated_at}`);
  if (r.status_note) console.log(`note:   ${r.status_note}`);
  console.log(`title:  ${r.title}`);
  console.log(`body:   ${r.body}`);
}

// --- commands ----------------------------------------------------------

async function main() {
  banner('Nak - feedback desk');
  const argv = process.argv.slice(2);
  const target = process.env.NAK_TARGET?.trim() || 'linked';
  const local = target === 'local';

  const cmd = argv[0] ?? 'list';
  const rest = argv.slice(1);

  // set: linked or local, same SQL, different transport. The
  // transition guard needs the row's CURRENT status in the WHERE -
  // read it first (unless --expected overrides, for the
  // retry-after-a-lost-race case), then write conditionally. A
  // concurrent desk's move between the read and the write shows up
  // as a zero-row update, not a silent overwrite.
  if (cmd === 'set') {
    const [id, nextStatus] = rest;
    const noteIdx = rest.indexOf('--note');
    const note = noteIdx >= 0 ? rest[noteIdx + 1] ?? '' : '';
    const expectedIdx = rest.indexOf('--expected');
    const expectedOverride = expectedIdx >= 0 ? rest[expectedIdx + 1] : null;
    if (!id || !validateUuid(id)) {
      bail('set requires a report id (uuid).');
    }
    if (!FEEDBACK_STATUSES.includes(nextStatus)) {
      bail(`set requires a status: ${FEEDBACK_STATUSES.join(' | ')}.`);
    }
    if (expectedOverride && !FEEDBACK_STATUSES.includes(expectedOverride)) {
      bail(`--expected must be one of: ${FEEDBACK_STATUSES.join(' | ')}.`);
    }
    step(1, 'Setting status (transition-guarded)');
    let expected = expectedOverride;
    if (!expected) {
      if (local) {
        bail(
          'local set cannot pre-read the current status.',
          'Pass --expected <status> (what the row says now).'
        );
      }
      const token0 = await readAccessToken();
      if (!token0) {
        bail(
          'No Supabase access token found.',
          'Run `supabase login` (or set SUPABASE_ACCESS_TOKEN), then retry.'
        );
      }
      const ref0 = await linkedRef();
      const current = await runSql(ref0, buildGetSql(id));
      const curRow = Array.isArray(current) ? current[0] : null;
      if (!curRow) {
        bail(`No report with id ${id} - already deleted, or never existed.`);
      }
      expected = curRow.status;
    }
    const sql = buildSetSql(id, expected, nextStatus, note);
    if (local) {
      console.log(await localQuery(sql));
      return;
    }
    const ref = await linkedRef();
    const rows = await runSql(ref, sql);
    const landed = Array.isArray(rows) ? rows : [];
    if (landed.length === 0) {
      bail(
        `Zero rows updated - the report's status moved off '${expected}' before this write.`,
        'Another desk moved it. Re-read with `mise run feedback get ' + id + '` and retry.'
      );
    }
    ok(`Report ${shortId(id)} -> ${landed[0].status}`);
    if (landed[0].status_note) info(`note: ${landed[0].status_note}`);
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
    const id = rest[0];
    if (!id || !validateUuid(id)) bail('get requires a report id (uuid).');
    if (local) {
      console.log(await localQuery(buildGetSql(id)));
      return;
    }
    step(1, 'Fetching report');
    const token = await readAccessToken();
    if (!token) {
      bail(
        'No Supabase access token found.',
        'Run `supabase login` (or set SUPABASE_ACCESS_TOKEN), then retry.'
      );
    }
    const ref = await linkedRef();
    const rows = await runSql(ref, buildGetSql(id));
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) {
      bail(`No report with id ${id} - already deleted, or never existed.`);
    }
    printFull(row);
    return;
  }

  if (cmd === 'reply') {
    const id = rest[0];
    const text = rest.slice(1).join(' ').trim();
    if (!id || !validateUuid(id)) bail('reply requires a report id (uuid).');
    if (!text) bail('reply requires text (in quotes if it has spaces).');
    step(1, 'Replying (author: desk)');
    if (local) {
      // Print the RETURNING table: "(0 rows)" is the missing-report
      // signal in local mode.
      console.log(await localQuery(buildReplySql(id, text)));
      return;
    }
    const token = await readAccessToken();
    if (!token) {
      bail(
        'No Supabase access token found.',
        'Run `supabase login` (or set SUPABASE_ACCESS_TOKEN), then retry.'
      );
    }
    const ref = await linkedRef();
    // The insert SELECTs the report row for user_id, so a foreign or
    // missing id inserts zero rows - the RETURNING makes that
    // detectable, reported instead of swallowed.
    const rows = await runSql(ref, buildReplySql(id, text));
    if (!Array.isArray(rows) || rows.length === 0) {
      bail(`No report with id ${id} - the reply did not land.`);
    }
    ok('Reply filed.');
    return;
  }

  if (cmd === 'poll' || cmd === 'ack') {
    // Watcher conditions (thatch_watch_command_create): poll exits 0
    // when the queue has news newer than the watermark, 1 when it
    // does not, 3 on a config/query error - a terminal failure must
    // be distinguishable from a quiet queue when a watcher never
    // fires. ack stamps the watermark (the desk loop runs it after
    // working the queue). Output is discarded by the watcher; keep
    // both silent-ish and FAST. Local mode works too (QA + dev
    // watcher testing); the real queue is the linked project.
    const token = await readAccessToken();
    if (!token && !local) {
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
    let latest = null;
    try {
      if (local) {
        // dev-sql prints psql's aligned table; pull the first
        // timestamptz-looking token (the greatest() row). Negative
        // UTC offsets included - a '-07' render must not read as
        // "no data".
        const out = await localQuery(buildPollSql());
        const m = out.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?[-+]\d{2}/);
        latest = m ? m[0].replace(' ', 'T') : null;
      } else {
        const ref = await linkedRef();
        const rows = await runSql(ref, buildPollSql());
        const latestRaw = Array.isArray(rows) ? rows[0]?.latest : null;
        // pg renders timestamptz as an ISO-ish string; normalize the
        // space form so Date.parse sees it.
        latest =
          typeof latestRaw === 'string'
            ? latestRaw.replace(' ', 'T')
            : null;
      }
    } catch (err) {
      process.stderr.write(
        `feedback ${cmd} error: ${err?.message ?? err}\n`
      );
      process.exit(3);
    }
    const statePath = join(process.cwd(), POLL_STATE_RELPATH);
    let watermark = null;
    try {
      watermark = JSON.parse(readFileSync(statePath, 'utf8')).last_seen ?? null;
    } catch {
      // No watermark yet: everything is news.
    }
    if (cmd === 'poll') {
      if (isNewerThanWatermark(latest, watermark)) process.exit(0);
      process.exit(1);
    }
    // ack: stamp what the desk is about to see / has just handled.
    await mkdir(dirname(statePath), { recursive: true });
    await writeFile(
      statePath,
      JSON.stringify({ last_seen: latest ?? new Date().toISOString() }, null, 2)
    );
    ok(`Watermark stamped: ${latest ?? 'now'}.`);
    return;
  }

  bail(
    `unknown command "${cmd}".`,
    'Commands: list [--all] | get <id> | search <phrase> | reply <id> <text> | set <id> <status> [--note "..."] [--expected <status>] | poll | ack'
  );
}

main().catch((err) => {
  bail(err?.message ?? String(err));
});
