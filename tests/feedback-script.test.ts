// Unit coverage for the desk script's pure helpers
// (scripts/lib/feedback.mjs): the SQL builders, uuid validation,
// note truncation, and the status allowlist the CLIs layer their
// transport onto. No network - the builders return SQL strings and
// the CLIs are covered by the QA use case. Also pins the .mjs
// status list against the canonical TS constant: the script lib
// cannot import TS, so this is the copy's only drift net.
import { describe, expect, it } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { buildAdminUnionUpsertSql, buildArmSql, buildDeskSeenGateSql, buildDeskSeenNewsGateSql, buildDeskSeenNewsSql, buildDeskSeenSql, buildGetSql, buildHeartbeatSql, buildListSql, buildNextSql, buildNotifySql, buildPollSql, buildReplySql, buildResolveSql, buildSearchSql, buildSetSql, buildThreadSql, buildUnhandledGateSql, deskId, deskSeenEvent, DESK_SEEN_GATE_COLUMNS, escapeSqlString, feedbackLogMessage, isNewerThanWatermark, parseTuplesRows, rebuildArgv, resolvePrefix, splitShellWords, truncateNote, unhandledRefusalMessage, UNHANDLED_COLUMNS, validateIdPrefix, validateUuid, ARM_COLUMNS, FEEDBACK_STATUSES, PREFIX_MATCH_LIST_CAP, RESOLVE_COLUMNS } from '../scripts/lib/feedback.mjs';
import { FEEDBACK_STATUSES as CANONICAL_STATUSES } from '../src/lib/feedback';
import { MAX_FEEDBACK_STATUS_NOTE_CHARS as CANONICAL_NOTE_CHARS } from '../src/lib/feedback';

const UUID = '0b9a4f5e-6c7d-8e9f-a1b2-c3d4e5f6a7b8';

describe('feedback desk lib', () => {
  it('carries the canonical status list', () => {
    expect([...FEEDBACK_STATUSES]).toEqual([...CANONICAL_STATUSES]);
  });

  it('validates uuids by shape', () => {
    expect(validateUuid(UUID)).toBe(true);
    expect(validateUuid("'; drop table public.feedback_reports; --")).toBe(false);
    expect(validateUuid('not-a-uuid')).toBe(false);
    expect(validateUuid('')).toBe(false);
  });

  it('escapes single quotes by doubling', () => {
    expect(escapeSqlString("it's here")).toBe("it''s here");
  });

  it('set builder carries the expected status in the WHERE (the transition guard)', () => {
    const sql = buildSetSql(UUID, 'open', 'done', "fixed in 7a6de100's pass");
    expect(sql).toContain(`where id = '${UUID}'`);
    expect(sql).toContain("and status = 'open'");
    expect(sql).toContain("status = 'done'");
    expect(sql).toContain("7a6de100''s pass"); // escaped, not interpolated raw
    expect(sql).toContain('returning');
  });

  it('set builder is ATOMIC: the audit insert rides the same CTE as the update', () => {
    // The desk's trail cannot have a gap: update + audit insert are
    // one statement (the tool path is best-effort instead - no raw
    // SQL there without an RPC).
    const sql = buildSetSql(UUID, 'open', 'done', 'n');
    expect(sql).toContain('with moved as (');
    expect(sql).toContain("insert into public.feedback_status_transitions");
    expect(sql).toContain("'desk'");
    expect(sql).toContain('from moved');
  });

  it('claims: in_progress claims with the holder; leaving releases; foreign claims block', () => {
    const holder = 'aaaaaaa1-1111-1111-1111-111111111111';
    const claiming = buildSetSql(UUID, 'open', 'in_progress', 'on it', holder);
    expect(claiming).toContain(`desk_claim_holder = '${holder}'`);
    expect(claiming).toContain(`interval '30 minutes'`);
    // The claim guard: a live foreign claim blocks; ours/expired don't.
    expect(claiming).toContain('desk_claim_holder is null or desk_claim_holder');
    const releasing = buildSetSql(UUID, 'in_progress', 'done', 'did it', holder);
    expect(releasing).toContain('desk_claim_holder = null');
    expect(releasing).not.toContain(`interval '30 minutes'`);
    // No holder = no claim ceremony (single-desk setups).
    const bare = buildSetSql(UUID, 'open', 'done', 'n');
    expect(bare).not.toContain('desk_claim_holder =');
  });

  it('deskId validates or mints (pure - the CLI owns the file)', () => {
    expect(deskId(UUID)).toBe(UUID);
    const minted = deskId(null);
    expect(validateUuid(minted)).toBe(true);
    expect(deskId('junk')).not.toBe('junk');
  });

  it('set builder posts the note as a desk THREAD REPLY in the same CTE (the thread is the status channel)', () => {
    const sql = buildSetSql(UUID, 'open', 'done', 'shipped in 50b5d18');
    // The reply insert rides the same CTE (author=desk, the note as
    // the body) - one command = transition + audit + visible reply.
    expect(sql).toContain('insert into public.feedback_report_replies');
    expect(sql).toContain("'desk', 'shipped in 50b5d18'");
    // No note given: the transition line itself is the reply body -
    // the channel never goes quiet on a transition.
    const bare = buildSetSql(UUID, 'open', 'done');
    expect(bare).toContain("'desk', 'status: done'");
    // Nothing writes on a lost race: the reply insert selects FROM
    // moved (zero moved rows -> zero reply rows).
    expect(sql).toContain('from moved');
  });

  it('set builder truncates an over-cap note to 500 chars', () => {
    const sql = buildSetSql(UUID, 'open', 'done', 'x'.repeat(600));
    // 500 chars + quotes: the escaped literal is 500 long.
    expect(sql).toContain(`'${'x'.repeat(500)}'`);
    expect(sql).not.toContain('x'.repeat(501));
  });

  it('upsert builder unions and dedups the allowlist', () => {
    const sql = buildAdminUnionUpsertSql(UUID);
    expect(sql).toContain(`array['${UUID}']::uuid[]`);
    expect(sql).toContain('array_agg(distinct');
    expect(sql).toContain('on conflict (id)');
    expect(sql).toContain("values (true,");
  });

  it('list builder filters to open work by default and drops the filter for --all', () => {
    const open = buildListSql({ all: false });
    expect(open).toContain("status in ('open', 'in_progress')");
    const all = buildListSql({ all: true });
    expect(all).not.toContain("status in");
    // Newest first, and the limit leaves one headroom row so the CLI
    // can report truncation without a second query.
    expect(open).toContain('order by created_at desc');
    expect(open).toMatch(/limit (\d+)/);
  });

  it('list and search rows carry filed_by (the three-way attribution render)', () => {
    // The attribution column rides every listing row so the desk can
    // see which reports Jeff filed from the UI (filed_by='human')
    // versus the chat model's (default 'nak').
    expect(buildListSql({ all: false })).toContain('filed_by');
    expect(buildListSql({ all: true })).toContain('filed_by');
    expect(buildSearchSql('phrase')).toContain('filed_by');
  });

  it('resolve columns keep the free-text title LAST (the tuples parse contract)', () => {
    // localQueryRows re-joins pipes into the LAST column, so the
    // column list may grow only before title. filed_by is scalar and
    // slots in ahead of it.
    expect(RESOLVE_COLUMNS[RESOLVE_COLUMNS.length - 1]).toBe('title');
    expect(RESOLVE_COLUMNS).toContain('filed_by');
  });

  it('search builder escapes LIKE metacharacters and quotes the phrase', () => {
    const sql = buildSearchSql('50%_done stuff');
    expect(sql).toContain('50\\%\\_done stuff');
    // Single quotes doubled for the SQL literal.
    expect(sql).not.toContain("'50%");
  });

  it('get builder validates the uuid before building', () => {
    expect(() => buildGetSql('junk')).toThrow();
    expect(buildGetSql(UUID)).toContain(`where id = '${UUID}'`);
  });

  it('desk lib truncation caps match the canonical constants', () => {
    // The .mjs lib cannot import TS, so its caps are copies - this
    // is their drift net (same lockstep idea as the limits-parity
    // test, extended to the script layer).
    expect(truncateNote('x'.repeat(501)).length).toBe(
      CANONICAL_NOTE_CHARS
    );
    expect(truncateNote('x'.repeat(499)).length).toBe(499);
    const replySql = buildReplySql(UUID, 'x'.repeat(2001));
    expect(replySql).toContain(`'${'x'.repeat(2000)}'`);
    expect(replySql).not.toContain('x'.repeat(2001));
  });

  it('heartbeat builder stamps the singleton (the desk liveness)', () => {
    expect(buildHeartbeatSql()).toBe(
      'update public.app_config set feedback_desk_last_seen = now() where id = true;'
    );
  });

  it('reply builder stamps author=desk and scopes the user_id to the report owner', () => {
    const sql = buildReplySql(UUID, "desk's reply");
    expect(sql).toContain(`report_id, user_id, author, body`);
    expect(sql).toContain("'desk'");
    expect(sql).toContain(`from public.feedback_reports where id = '${UUID}'`);
    expect(sql).toContain("desk''s reply");
    expect(() => buildReplySql('junk', 'x')).toThrow();
  });

  it('poll builder takes the greatest of open-report, reply, and transition maxima', () => {
    const sql = buildPollSql();
    expect(sql).toContain('greatest(');
    expect(sql).toContain("status in ('open', 'in_progress')");
    expect(sql).toContain('feedback_report_replies');
    // A chat-side close/reopen must wake the desk's watcher too.
    expect(sql).toContain('feedback_status_transitions');
  });

  it('watermark comparison: no news without a newer timestamp', () => {
    expect(isNewerThanWatermark(null, null)).toBe(false);
    expect(isNewerThanWatermark('2026-12-17T10:00:00+00:00', null)).toBe(true);
    expect(
      isNewerThanWatermark(
        '2026-12-17T10:00:00+00:00',
        '2026-12-17T09:00:00+00:00'
      )
    ).toBe(true);
    expect(
      isNewerThanWatermark(
        '2026-12-17T10:00:00+00:00',
        '2026-12-17T10:00:00+00:00'
      )
    ).toBe(false);
    // pg's two-digit offset form ('+00') must parse, not NaN into
    // "no news" (caught live: the first poll-vs-reply QA run never
    // fired because of it).
    expect(
      isNewerThanWatermark(
        '2026-12-17T10:00:00.78813+00',
        '2026-12-17T09:00:00.116492+00'
      )
    ).toBe(true);
    // The rendered epoch (nothing open, no replies) is never news.
    expect(
      isNewerThanWatermark('1970-01-01 00:00:00+00', '2026-12-17T09:00:00+00:00')
    ).toBe(false);
  });
});

describe('feedback desk id prefixes', () => {
  it('accepts 1-32 hex characters and nothing else', () => {
    expect(validateIdPrefix('92e263f9')).toBe(true);
    expect(validateIdPrefix('0')).toBe(true);
    expect(validateIdPrefix('0B9A4F5E')).toBe(true); // case-insensitive
    expect(validateIdPrefix('')).toBe(false);
    expect(validateIdPrefix('92e263f9-6c7d')).toBe(false); // dashes are not a prefix
    expect(validateIdPrefix('g')).toBe(false);
    expect(validateIdPrefix('z'.repeat(32))).toBe(false);
    expect(validateIdPrefix('a'.repeat(33))).toBe(false);
    expect(validateIdPrefix("'; drop table public.feedback_reports; --")).toBe(
      false
    );
  });

  it('resolve builder matches the lowercased prefix as uuid text', () => {
    const sql = buildResolveSql('92E263F9');
    expect(sql).toContain(`where id::text like '92e263f9%'`);
    expect(sql).toContain('order by created_at');
    expect(sql).toContain(RESOLVE_COLUMNS.join(', '));
  });

  it('resolve builder matches a full uuid exactly', () => {
    // set's pre-read goes through the same builder with the resolved
    // uuid; the select keeps the one column order the local tuples
    // transport parses.
    const sql = buildResolveSql(UUID);
    expect(sql).toContain(`where id = '${UUID}'`);
    expect(sql).not.toContain('like');
  });

  it('resolve builder refuses shapes that are neither uuid nor prefix', () => {
    expect(() => buildResolveSql('junk')).toThrow();
    expect(() => buildResolveSql('92e263f9-6c7d')).toThrow();
  });

  it('classify: exactly one match proceeds', () => {
    const row = { id: UUID, status: 'open', kind: 'bug', created_at: 'x', title: 't' };
    const verdict = resolvePrefix([row], '92e263f9');
    expect(verdict.kind).toBe('unique');
    expect(verdict.row.id).toBe(UUID);
  });

  it('classify: several matches list (capped), none bails', () => {
    const rows = Array.from({ length: PREFIX_MATCH_LIST_CAP + 5 }, (_, i) => ({
      id: `0000000${i}-0000-0000-0000-000000000000`,
      status: 'open',
      kind: 'bug',
      created_at: 'x',
      title: `report ${i}`,
    }));
    const ambiguous = resolvePrefix(rows, '0');
    expect(ambiguous.kind).toBe('ambiguous');
    expect(ambiguous.total).toBe(rows.length);
    expect(ambiguous.rows.length).toBe(PREFIX_MATCH_LIST_CAP);
    expect(resolvePrefix([], '0').kind).toBe('none');
  });
});

describe('feedback desk next + arm builders', () => {
  it('next builder picks the oldest still-open report', () => {
    const sql = buildNextSql();
    expect(sql).toContain(`where status = 'open'`);
    expect(sql).toContain('order by created_at asc limit 1');
  });

  it('thread builder reads one report thread in reading order', () => {
    const sql = buildThreadSql(UUID);
    expect(sql).toContain('from public.feedback_report_replies');
    expect(sql).toContain(`where report_id = '${UUID}'`);
    expect(sql).toContain('order by created_at asc');
    expect(() => buildThreadSql('junk')).toThrow();
  });

  it('arm builder stamps from the same news clock the poll compares', () => {
    const arm = buildArmSql();
    const poll = buildPollSql();
    // The greatest(...) expression is shared verbatim so the stamp and
    // the confirm cannot drift onto different clocks.
    const newsExpr = poll.slice('select '.length, -' as latest;'.length);
    expect(arm).toContain(newsExpr);
    expect(arm).toContain('as open_count');
    expect(arm).toContain('as in_progress_count');
    expect(ARM_COLUMNS).toEqual(['latest', 'open_count', 'in_progress_count']);
  });

  it('parses psql -At rows, re-joining pipes into the last column', () => {
    const rows = parseTuplesRows(
      'd8713307-0000-0000-0000-000000000000|open|bug|2026-12-18 00:23:04|nak|title with | pipe\n',
      RESOLVE_COLUMNS
    );
    expect(rows).toEqual([
      {
        id: 'd8713307-0000-0000-0000-000000000000',
        status: 'open',
        kind: 'bug',
        created_at: '2026-12-18 00:23:04',
        filed_by: 'nak',
        title: 'title with | pipe',
      },
    ]);
    expect(parseTuplesRows('', RESOLVE_COLUMNS)).toEqual([]);
  });
});

describe('desk read-receipt builders', () => {
  it('stamps one report by id and refuses junk ids', () => {
    expect(() => buildDeskSeenSql('junk')).toThrow();
    const sql = buildDeskSeenSql(UUID);
    // A plain now() stamp: monotone by wall clock, idempotent per
    // read - the UI derives per-message markers from the one value.
    expect(sql).toContain('update public.feedback_reports');
    expect(sql).toContain('set desk_seen_at = now()');
    expect(sql).toContain(`where id = '${UUID}'`);
  });

  it('the ack stamp covers only reports with unseen activity', () => {
    const sql = buildDeskSeenNewsSql();
    expect(sql).toContain('set desk_seen_at = now()');
    // The unseen-activity predicate: the per-report greatest of the
    // report's own created_at, its replies', and its transitions'.
    expect(sql).toContain('feedback_report_replies');
    expect(sql).toContain('feedback_status_transitions');
    expect(sql).toContain("'-infinity'::timestamptz");
    // No id filter: ack asserts the whole queue's news is seen.
    expect(sql).toMatch(/^update public\.feedback_reports r /);
  });

  it('the advance gate reads the gated reports before the stamp (the emit list)', () => {
    // Single-report gate: the same unseen-activity predicate as the
    // bulk stamp, scoped to the escaped id.
    expect(() => buildDeskSeenGateSql('junk')).toThrow();
    const gate = buildDeskSeenGateSql(UUID);
    expect(gate).toMatch(/^select r\.id, r\.user_id from public\.feedback_reports r /);
    expect(gate).toContain(`r.id = '${UUID}'`);
    expect(gate).toContain('feedback_report_replies');
    expect(gate).toContain('feedback_status_transitions');
    // Gate and stamp cannot drift: the gate's where-clause carries
    // the bulk stamp's predicate verbatim.
    const stamp = buildDeskSeenNewsSql();
    const stampWhere = stamp.slice(stamp.indexOf('where ') + 6, -1);
    const bulkGate = buildDeskSeenNewsGateSql();
    expect(bulkGate).toMatch(/^select r\.id, r\.user_id from public\.feedback_reports r /);
    expect(bulkGate).toContain(stampWhere);
    // No id filter on the bulk gate: one row per advanced report.
    expect(bulkGate).not.toContain("r.id = '");
    // The local tuples-parse contract: the gate select names its
    // columns in exactly this order.
    expect(DESK_SEEN_GATE_COLUMNS).toEqual(['id', 'user_id']);
  });

  it('the desk_seen event is a quiet, uuid-validated payload', () => {
    expect(() => deskSeenEvent('junk')).toThrow();
    expect(deskSeenEvent(UUID)).toEqual({
      event: 'desk_seen',
      report_id: UUID,
    });
  });

  it('the seen emit renders notify OFF (a read never raises a banner)', () => {
    // Default unchanged: the status/reply emits stay flagged.
    const flagged = buildNotifySql(UUID, deskSeenEvent(UUID), 'desk read report 4dc3ef40');
    expect(flagged).toContain("'notify', true");
    const quiet = buildNotifySql(UUID, deskSeenEvent(UUID), 'desk read report 4dc3ef40', {
      notify: false,
    });
    expect(quiet).toContain("'notify', false");
  });

  it('the drawer message reads the seen receipt as a desk read', () => {
    expect(feedbackLogMessage(deskSeenEvent(UUID))).toBe(
      `desk read report ${UUID.slice(0, 8)}`
    );
  });
});

describe('ack refusal gate builders (the ack-swallow bug, report acf1d4b9)', () => {
  const WM = '2026-12-22 01:00:00+00';

  it('selects id + title with the title LAST (the tuples parse contract)', () => {
    const sql = buildUnhandledGateSql(WM);
    expect(sql).toMatch(
      /^select r\.id, r\.title from public\.feedback_reports r /
    );
    expect(UNHANDLED_COLUMNS).toEqual(['id', 'title']);
  });

  it('gates on NON-TERMINAL reports only (the human-closed exception)', () => {
    // A report the HUMAN closed from chat (terminal status set by
    // the account actor) is handled-by-the-human: the ack may
    // consume it. Only open/in_progress rows can block an ack.
    expect(buildUnhandledGateSql(WM)).toContain(
      "r.status in ('open', 'in_progress')"
    );
  });

  it('refuses news newer than the watermark with no desk activity after it', () => {
    const sql = buildUnhandledGateSql(WM);
    // The watermark lands as a validated, quoted, cast literal.
    expect(sql).toContain(`> '${WM}'::timestamptz`);
    // Handling evidence is DESK-authored activity: replies with
    // author='desk' and transitions with actor='desk'. Desk rows
    // are themselves news, so `desk_activity < news` is exactly
    // "the newest news is not desk-authored" - a desk reply or set
    // on the news makes the report consumable.
    expect(sql).toContain("dr.author = 'desk'");
    expect(sql).toContain("dt.actor = 'desk'");
    expect(sql).toContain('< greatest(');
    // Oldest first: a multi-report refusal lists in working order.
    expect(sql).toContain('order by r.created_at');
  });

  it('a missing or unparseable watermark reads as -infinity (everything is news)', () => {
    for (const wm of [null, undefined, '', 'not a timestamp']) {
      expect(buildUnhandledGateSql(wm)).toContain(
        "> '-infinity'::timestamptz"
      );
    }
    // pg's two-digit-offset render must parse, not degrade (the
    // isNewerThanWatermark normalization trick, shared).
    expect(buildUnhandledGateSql('2026-12-22 01:00:00.123+00')).toContain(
      `> '2026-12-22 01:00:00.123+00'::timestamptz`
    );
  });

  it('the refusal message names the reports; none means the ack may proceed', () => {
    expect(unhandledRefusalMessage([])).toBeNull();
    expect(unhandledRefusalMessage(undefined)).toBeNull();
    const msg = unhandledRefusalMessage([
      {
        id: 'acf1d4b9-0000-0000-0000-000000000001',
        title: 'Composer loses drafts',
      },
      {
        id: 'acf1d4b9-0000-0000-0000-000000000002',
        title: 'idea | with pipe',
      },
    ]);
    expect(msg).toContain('acf1d4b9');
    expect(msg).toContain('Composer loses drafts');
    expect(msg).toContain('idea | with pipe');
    expect(msg).toContain('reply <id>');
    expect(msg).toContain('set <id>');
  });
});

describe('feedback desk arg plumbing (the mise usage-spec contract)', () => {
  // splitShellWords reverses how mise renders a variadic positional's
  // value: words joined with spaces, quoted when needed, escaped
  // inside the quotes. Each input below is the EXACT string mise
  // 2026.11.3 produced for that text (probed live).
  const RENDERED_CASES: Array<[string, string[]]> = [
    ['multi word text here', ['multi', 'word', 'text', 'here']],
    [`'don'\\''t panic'`, ["don't panic"]],
    [`'don'\\''t' 'panic'`, ["don't", 'panic']], // two words: the quote closes before the space
    [`'say \\"hi\\" now'`, ['say "hi" now']],
    [`'50%_done'`, ['50%_done']],
    [`'back\\\\slash'`, ['back\\slash']],
    [`'tab\\there'`, ['tab\there']],
    [`'line1\\nline2'`, ['line1\nline2']],
    [`''`, ['']],
    // Observed unquoted: dash-words after the id join the variadic verbatim.
    ['--all start', ['--all', 'start']],
    ['', []],
  ];

  it('splits the shell-rendered variadic value back into words', () => {
    for (const [rendered, expected] of RENDERED_CASES) {
      expect(splitShellWords(rendered)).toEqual(expected);
    }
  });

  it('rebuilds argv from the usage_* env vars mise hands over', () => {
    expect(rebuildArgv({ usage_cmd: '' })).toEqual(['list']);
    expect(rebuildArgv({ usage_cmd: 'list', usage_all: 'true' })).toEqual([
      'list',
      '--all',
    ]);
    expect(
      rebuildArgv({ usage_cmd: 'get', usage_id: '92e263f9' })
    ).toEqual(['get', '92e263f9']);
    expect(rebuildArgv({ usage_cmd: 'get' })).toEqual(['get']);
    expect(
      rebuildArgv({
        usage_cmd: 'reply',
        usage_id: '92e263f9',
        usage_text: `'don'\\''t panic'`,
      })
    ).toEqual(['reply', '92e263f9', "don't panic"]);
    expect(
      rebuildArgv({
        usage_cmd: 'set',
        usage_id: '92e263f9',
        usage_status: 'done',
        usage_note: 'multi word note',
      })
    ).toEqual(['set', '92e263f9', 'done', '--note', 'multi word note']);
    expect(
      rebuildArgv({
        usage_cmd: 'set',
        usage_id: '92e263f9',
        usage_status: 'done',
        usage_expected: 'open',
      })
    ).toEqual(['set', '92e263f9', 'done', '--expected', 'open']);
    expect(rebuildArgv({ usage_cmd: 'arm' })).toEqual(['arm']);
    // Unknown ops reach the CLI's unknown-command bail in one piece.
    expect(rebuildArgv({ usage_cmd: 'bogus' })).toEqual(['bogus']);
  });

  it('direct runs keep argv as the source', () => {
    // No usage_* env in play: the argv slice passes through untouched.
    process.argv = ['node', 'scripts/feedback.mjs', 'get', '92e263f9'];
    expect(rebuildArgv({})).toEqual(['get', '92e263f9']);
  });
});

// The regression class, named: both shipped desk breakages (the
// deskId ReferenceError in the CLI, the reply CTE's RETURNING naming
// a feedback_status_transitions column on the replies table) were
// green because the substring pins above never EXECUTE the builder's
// SQL - a wire-shape regression is only visible to Postgres's
// planner. These cases run buildSetSql's statement against the local
// dev stack (the same dev-sql loopback target) and skip cleanly when
// it is down.
const psqlExec = promisify(execFile);
const LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

async function localStackUp() {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: 54322 });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
  });
}

async function psql(sql: string) {
  const { stdout } = await psqlExec(
    'psql',
    [LOCAL_DB_URL, '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql],
    { timeout: 15_000 }
  );
  return stdout.trim();
}

describe.skipIf(!(await localStackUp()))('buildSetSql executes against the local stack', () => {
  // Fixed fixture ids: the test seeds, exercises, and deletes only
  // its own rows (the shared-stack QA protocol).
  const USER_ID = '00000000-0000-4000-8000-00000000d001';
  const REPORT_ID = '00000000-0000-4000-8000-00000000d002';

  it('the whole CTE chain lands: status, audit row, and desk reply', async () => {
    await psql(
      `insert into auth.users (id, email, encrypted_password) values ('${USER_ID}', 'desk-script-regression@test.local', 'x') on conflict (id) do nothing;` +
      `insert into public.feedback_reports (id, user_id, kind, title, body, status) values ('${REPORT_ID}', '${USER_ID}', 'bug', 'desk-script regression row', 'seeded by tests/feedback-script.test.ts', 'open') on conflict (id) do nothing;`
    );
    try {
      const sql = buildSetSql(REPORT_ID, 'open', 'done', 'regression note');
      const out = await psql(sql);
      // The CLI reads id|status|status_note off the final SELECT.
      expect(out.split('|')).toEqual([REPORT_ID, 'done', 'regression note']);
      const audit = await psql(
        `select actor, from_status, to_status from public.feedback_status_transitions where report_id = '${REPORT_ID}'`
      );
      expect(audit).toBe('desk|open|done');
      const reply = await psql(
        `select author, body from public.feedback_report_replies where report_id = '${REPORT_ID}'`
      );
      expect(reply).toBe('desk|regression note');
    } finally {
      await psql(
        `delete from public.feedback_reports where id = '${REPORT_ID}'; delete from auth.users where id = '${USER_ID}';`
      );
    }
  });

  it('a lost race moves nothing (zero moved rows -> zero writes)', async () => {
    const sql = buildSetSql(REPORT_ID, 'in_progress', 'done', 'should not land');
    const out = await psql(sql);
    expect(out).toBe('');
    const count = await psql(
      `select count(*) from public.feedback_status_transitions where note = 'should not land'`
    );
    expect(count).toBe('0');
  });
});

describe.skipIf(!(await localStackUp()))('the ack refusal gate executes against the local stack', () => {
  // Fixed fixture ids (the shared-stack QA protocol): seed,
  // exercise, and delete only these rows. The five scenarios are
  // the refusal predicate's truth table - each is one desk-loop
  // case (report acf1d4b9's fix brief).
  const USER_ID = '00000000-0000-4000-8000-00000000d010';
  const IDS = {
    // Open, filed after the watermark, desk untouched -> REFUSES.
    unhandled: '00000000-0000-4000-8000-00000000d011',
    // Open, desk replied LAST -> consumable (desk-authored news).
    deskReplied: '00000000-0000-4000-8000-00000000d012',
    // Closed by the ACCOUNT actor -> handled-by-the-human,
    // consumable even with no desk activity at all.
    humanClosed: '00000000-0000-4000-8000-00000000d013',
    // Desk claimed it, Jeff REOPENED from chat, desk silent since
    // -> REFUSES (the reopen is news the desk has not handled).
    reopened: '00000000-0000-4000-8000-00000000d014',
    // Desk claimed it, the model replied after -> REFUSES (newest
    // news is not desk-authored - the recurrence guard).
    modelReplied: '00000000-0000-4000-8000-00000000d015',
  };
  // Older than every seeded timestamp: all seeds are news against
  // this watermark.
  const OLD_WM = '2026-01-01 00:00:00+00';

  beforeAll(async () => {
    await psql(
      `insert into auth.users (id, email, encrypted_password) values ('${USER_ID}', 'ack-gate@test.local', 'x') on conflict (id) do nothing;` +
      `insert into public.feedback_reports (id, user_id, kind, title, body, status, created_at) values ` +
      `('${IDS.unhandled}', '${USER_ID}', 'bug', 'zz ack-gate unhandled', 'seeded by tests/feedback-script.test.ts', 'open', now() - interval '1 hour'), ` +
      `('${IDS.deskReplied}', '${USER_ID}', 'bug', 'zz ack-gate desk replied', 'seeded', 'open', now() - interval '2 hours'), ` +
      `('${IDS.humanClosed}', '${USER_ID}', 'bug', 'zz ack-gate human closed', 'seeded', 'done', now() - interval '3 hours'), ` +
      `('${IDS.reopened}', '${USER_ID}', 'bug', 'zz ack-gate reopened', 'seeded', 'open', now() - interval '4 hours'), ` +
      `('${IDS.modelReplied}', '${USER_ID}', 'bug', 'zz ack-gate model replied', 'seeded', 'in_progress', now() - interval '5 hours') ` +
      `on conflict (id) do nothing;` +
      `insert into public.feedback_report_replies (report_id, user_id, author, body, created_at) values ` +
      `('${IDS.deskReplied}', '${USER_ID}', 'desk', 'on it', now() - interval '1 hour'), ` +
      `('${IDS.modelReplied}', '${USER_ID}', 'nak', 'more detail for you', now() - interval '30 minutes');` +
      `insert into public.feedback_status_transitions (report_id, actor, from_status, to_status, created_at) values ` +
      `('${IDS.humanClosed}', 'account', 'open', 'done', now() - interval '1 hour'), ` +
      `('${IDS.reopened}', 'desk', 'open', 'in_progress', now() - interval '3 hours'), ` +
      `('${IDS.reopened}', 'account', 'in_progress', 'open', now() - interval '1 hour'), ` +
      `('${IDS.modelReplied}', 'desk', 'open', 'in_progress', now() - interval '4 hours');`
    );
  });

  afterAll(async () => {
    await psql(
      `delete from public.feedback_reports where id in (${Object.values(IDS)
        .map((id) => `'${id}'`)
        .join(', ')});` +
      `delete from auth.users where id = '${USER_ID}';`
    );
  });

  it('names exactly the reports whose news the desk has not handled', async () => {
    const rows = parseTuplesRows(
      await psql(buildUnhandledGateSql(OLD_WM)),
      UNHANDLED_COLUMNS
    ) as Array<{ id: string }>;
    expect(rows.map((r) => r.id).sort()).toEqual(
      [IDS.unhandled, IDS.modelReplied, IDS.reopened].sort()
    );
  });

  it('a future watermark gates everything out (the comparison is real)', async () => {
    const rows = parseTuplesRows(
      await psql(buildUnhandledGateSql('2999-01-01 00:00:00+00')),
      UNHANDLED_COLUMNS
    );
    expect(rows).toEqual([]);
  });

  /** A sandboxed cwd for CLI exit-path runs: a tmp dir whose
   * `scripts` is a symlink into THIS checkout. The CLI resolves its
   * state file (.nak/feedback-poll.json) and scripts/dev-sql.mjs
   * from cwd, so the sandbox keeps a test's watermark writes away
   * from the checkout's real desk state. */
  function sandboxCliDir(): string {
    const repoRoot = join(fileURLToPath(import.meta.url), '..', '..');
    const dir = mkdtempSync(join(tmpdir(), 'nak-ack-gate-'));
    symlinkSync(join(repoRoot, 'scripts'), join(dir, 'scripts'));
    symlinkSync(join(repoRoot, 'supabase'), join(dir, 'supabase'));
    // dev-sql reads the stack URL from `supabase status -o json` in
    // cwd. A shim reports the loopback stack's DB_URL directly: the
    // test must not depend on which supabase binary PATH resolves
    // (a wrong-version real CLI walks config.toml and can fail on
    // version-dependent warnings), and the loopback DB_URL is the
    // one constant the local stack runs on (assertLoopback keeps
    // dev-sql honest about that class of shortcut anyway).
    mkdirSync(join(dir, 'bin'));
    writeFileSync(
      join(dir, 'bin', 'supabase'),
      `#!/bin/sh\necho '{"DB_URL":"${LOCAL_DB_URL}"}'\n`,
      { mode: 0o755 }
    );
    return dir;
  }

  async function runCli(
    dir: string,
    args: string[]
  ): Promise<{ code: number | null; out: string }> {
    const proc = spawn('node', ['scripts/feedback.mjs', ...args], {
      cwd: dir,
      env: {
        ...process.env,
        NAK_TARGET: 'local',
        PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    proc.stdout.on('data', (d) => (out += d));
    proc.stderr.on('data', (d) => (out += d));
    const code = await new Promise<number | null>(
      (resolve) => proc.on('exit', resolve)
    );
    return { code, out };
  }

  it(
    'refusal exit path: ack exits 1, names the report, writes NOTHING',
    async () => {
      const dir = sandboxCliDir();
      try {
        mkdirSync(join(dir, '.nak'), { recursive: true });
        const before = JSON.stringify({ last_seen: OLD_WM }, null, 2);
        writeFileSync(join(dir, '.nak', 'feedback-poll.json'), before);
        const { code, out } = await runCli(dir, ['ack']);
        expect(code).toBe(1);
        expect(out).toContain(IDS.unhandled.slice(0, 8));
        expect(out).toContain('zz ack-gate unhandled');
        // Consumed nothing: the watermark file is byte-identical
        // and the report carries no desk_seen receipt either.
        expect(
          readFileSync(join(dir, '.nak', 'feedback-poll.json'), 'utf8')
        ).toBe(before);
        expect(
          await psql(
            `select desk_seen_at from public.feedback_reports where id = '${IDS.unhandled}'`
          )
        ).toBe('');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000
  );

  it(
    'consume exit path: with every report handled, ack exits 0 and advances the watermark',
    async () => {
      const dir = sandboxCliDir();
      try {
        mkdirSync(join(dir, '.nak'), { recursive: true });
        writeFileSync(
          join(dir, '.nak', 'feedback-poll.json'),
          JSON.stringify({ last_seen: OLD_WM }, null, 2)
        );
        // Make the queue handled: desk-author a reply on every
        // report the gate names (our seeds plus any stray QA rows
        // on the shared stack) - handling IS desk-authored activity
        // newer than the news. Local-stack rows only; the real desk
        // queue is the linked project.
        const gated = parseTuplesRows(
          await psql(buildUnhandledGateSql(OLD_WM)),
          UNHANDLED_COLUMNS
        );
        for (const row of gated) {
          await psql(
            `insert into public.feedback_report_replies (report_id, user_id, author, body) ` +
            `select '${row.id}', user_id, 'desk', 'handled by the ack-gate test' ` +
            `from public.feedback_reports where id = '${row.id}';`
          );
        }
        const { code } = await runCli(dir, ['ack']);
        expect(code).toBe(0);
        const after = JSON.parse(
          readFileSync(join(dir, '.nak', 'feedback-poll.json'), 'utf8')
        ).last_seen;
        expect(after).toBeTruthy();
        expect(after).not.toBe(OLD_WM);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000
  );
});

describe('drawer notify builder (report bc314e8f)', () => {
  const EVENT = {
    event: 'status_change' as const,
    report_id: UUID,
    from_status: 'open',
    to_status: 'in_progress',
    note: "desk's on it",
    actor: 'desk',
  };

  it('publishes the SerializableLogEntry shape to the user log topic via realtime.send', () => {
    const sql = buildNotifySql(UUID, EVENT, 'report a1b2c3d4: open -> in_progress');
    // The argument order is the LIVE signature: (payload, event,
    // topic, private) - payload FIRST. A topic-first call matches no
    // overload and the DO block would swallow the mismatch silently;
    // this pin is the drift net for exactly that.
    expect(sql).toContain('realtime.send(\n    jsonb_build_object(');
    expect(sql).toContain("'nak-log'");
    // The topic comes third, resolved from the report row inside the
    // DO block - the caller never needs the user_id.
    expect(sql).toContain("'logs:' || (select user_id from public.feedback_reports");
    expect(sql).toContain("'source', 'feedback'");
    expect(sql).toContain("'kind', 'json', 'value'");
    expect(sql).toContain(JSON.stringify(EVENT).replace(/'/g, "''"));
  });

  it('is best-effort by construction: the DO block swallows its own errors', () => {
    const sql = buildNotifySql(UUID, EVENT, 'm');
    expect(sql).toContain('exception when others then');
  });

  it('escapes single quotes in the message and the payload', () => {
    const sql = buildNotifySql(UUID, { ...EVENT, note: "it's here" }, "it's here too");
    expect(sql).toContain("it''s here too");
    expect(sql).toContain("it''s here");
  });

  it('refuses an invalid report id', () => {
    expect(() => buildNotifySql('not-a-uuid', EVENT, 'm')).toThrow();
  });

  it('keeps the .mjs message copy in parity with the shared TS builder', async () => {
    const { feedbackLogMessage: sharedMessage, feedbackReplyEvent } = await import('$shared/feedback-log');
    const statusEvent = {
      event: 'status_change' as const,
      report_id: UUID,
      from_status: 'open',
      to_status: 'done',
      note: '',
      actor: 'desk',
    };
    const replyEvent = feedbackReplyEvent(UUID, 'desk', 'fixed');
    expect(feedbackLogMessage(statusEvent)).toBe(sharedMessage(statusEvent));
    expect(feedbackLogMessage(replyEvent)).toBe(sharedMessage(replyEvent));
    // The desk_seen mirror rides the same parity pin: one shape, two
    // runtimes, one drawer line.
    const { feedbackDeskSeenEvent } = await import('$shared/feedback-log');
    const seenEvent = deskSeenEvent(UUID);
    expect(seenEvent).toEqual(feedbackDeskSeenEvent(UUID));
    expect(feedbackLogMessage(seenEvent)).toBe(sharedMessage(seenEvent));
  });
});

it('marks the desk payload notify:true (the emit-site flag)', () => {
  const sql = buildNotifySql(
    UUID,
    {
      event: 'status_change' as const,
      report_id: UUID,
      from_status: 'open',
      to_status: 'in_progress',
      note: "desk's on it",
      actor: 'desk',
    },
    'm',
  );
  expect(sql).toContain("'notify', true");
});
