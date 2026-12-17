// Unit coverage for the desk script's pure helpers
// (scripts/lib/feedback.mjs): the SQL builders, uuid validation,
// note truncation, and the status allowlist the CLIs layer their
// transport onto. No network - the builders return SQL strings and
// the CLIs are covered by the QA use case. Also pins the .mjs
// status list against the canonical TS constant: the script lib
// cannot import TS, so this is the copy's only drift net.
import { describe, expect, it } from 'vitest';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { buildAdminUnionUpsertSql, buildGetSql, buildListSql, buildPollSql, buildReplySql, buildSearchSql, buildSetSql, escapeSqlString, isNewerThanWatermark, truncateNote, validateUuid, FEEDBACK_STATUSES } from '../scripts/lib/feedback.mjs';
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

  it('reply builder stamps author=desk and scopes the user_id to the report owner', () => {
    const sql = buildReplySql(UUID, "desk's reply");
    expect(sql).toContain(`report_id, user_id, author, body`);
    expect(sql).toContain("'desk'");
    expect(sql).toContain(`from public.feedback_reports where id = '${UUID}'`);
    expect(sql).toContain("desk''s reply");
    expect(() => buildReplySql('junk', 'x')).toThrow();
  });

  it('poll builder takes the greatest of open-report and reply maxima', () => {
    const sql = buildPollSql();
    expect(sql).toContain('greatest(');
    expect(sql).toContain("status in ('open', 'in_progress')");
    expect(sql).toContain('feedback_report_replies');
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
