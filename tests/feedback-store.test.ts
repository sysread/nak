/**
 * Coverage for the feedback store's drivers (the rules-store.test.ts
 * pattern): the module-level $state singleton plus exported async
 * functions that take a SupabaseService and mutate it, tested against
 * a mock service. Focus is the branching the panel wiring doesn't
 * reach: the list/search supersede token, the detail fetch's
 * ok/missing/error split, the post-mutation quiet refetch, and the
 * close/reopen lost-race auto-refetch (SF-6).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  feedbackStore,
  runFeedbackSearch,
  loadFeedbackReport,
  fileFeedbackReport,
  replyToFeedbackReport,
  closeFeedbackReport,
  reopenFeedbackReport,
  handleFeedbackLogEvent,
  patchReportRow,
  upsertReportRow,
} from '../src/lib/feedback-store.svelte';
import type { SupabaseService } from '../src/lib/supabase';

function report(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    kind: 'bug',
    title: `report ${id}`,
    body: 'body',
    tool_name: null,
    attachment_path: null,
    thread_id: null,
    status: 'open',
    status_note: null,
    desk_seen_at: null,
    created_at: '2026-12-17T00:00:00Z',
    updated_at: '2026-12-17T00:00:00Z',
    ...overrides,
  };
}

// Reset the singleton between tests - it persists across the module.
function resetStore(): void {
  feedbackStore.results = [];
  feedbackStore.loading = false;
  feedbackStore.loaded = false;
  feedbackStore.error = null;
  feedbackStore.query = '';
  feedbackStore.note = null;
  feedbackStore.detailId = null;
  feedbackStore.detail = null;
  feedbackStore.detailState = 'idle';
  feedbackStore.detailError = null;
  feedbackStore.unseenReportIds = [];
}

// A manually-resolved promise so a test can hold one flight open,
// supersede it, and resolve it late.
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// The mock only needs the shapes the store reads: one feedbackOp
// method the store routes every op through. The stub dispatches on
// payload.op so a test can shape each op's response.
function fakeSupabase(
  handler: (payload: Record<string, unknown>) => unknown | Promise<unknown>
): SupabaseService {
  return {
    feedbackOp: vi.fn(async (payload: Record<string, unknown>) =>
      handler(payload)
    ),
  } as unknown as SupabaseService;
}

beforeEach(resetStore);

describe('runFeedbackSearch', () => {
  it('runs the list op for an empty query and marks the store loaded', async () => {
    const supabase = fakeSupabase((payload) => {
      expect(payload).toEqual({ op: 'list' });
      return { reports: [report('a'), report('b')] };
    });
    await runFeedbackSearch(supabase);
    expect(feedbackStore.results.map((r) => r.id)).toEqual(['a', 'b']);
    expect(feedbackStore.loaded).toBe(true);
    expect(feedbackStore.loading).toBe(false);
    expect(feedbackStore.error).toBeNull();
    expect(feedbackStore.note).toBeNull();
  });

  it('runs the search op for a non-empty query and keeps the cap note', async () => {
    feedbackStore.query = '  caps  ';
    const supabase = fakeSupabase((payload) => {
      expect(payload).toEqual({ op: 'search', query: 'caps' });
      return { reports: [report('hit')], note: 'At the 20-result cap' };
    });
    await runFeedbackSearch(supabase);
    expect(feedbackStore.results.map((r) => r.id)).toEqual(['hit']);
    expect(feedbackStore.note).toBe('At the 20-result cap');
  });

  it('discards a late list response superseded by a search', async () => {
    const listGate = deferred<unknown>();
    let calls = 0;
    const supabase = fakeSupabase((payload) => {
      calls += 1;
      if (payload.op === 'list') return listGate.promise;
      return { reports: [report('hit')] };
    });
    const list = runFeedbackSearch(supabase);
    feedbackStore.query = 'caps';
    await runFeedbackSearch(supabase);
    expect(feedbackStore.results.map((r) => r.id)).toEqual(['hit']);
    listGate.resolve({ reports: [report('stale')] });
    await list;
    expect(feedbackStore.results.map((r) => r.id)).toEqual(['hit']);
    expect(calls).toBe(2);
  });

  it('surfaces a route failure as the store error', async () => {
    const supabase = fakeSupabase(() => {
      throw new Error('the feedback tool is available to the administrator account only.');
    });
    await runFeedbackSearch(supabase);
    expect(feedbackStore.error).toContain('administrator account only');
    expect(feedbackStore.loaded).toBe(true);
  });
});

describe('loadFeedbackReport', () => {
  it('fetches the get op and lands on the ok state, upserting the list row', async () => {
    const supabase = fakeSupabase((payload) => {
      expect(payload).toEqual({ op: 'get', id: 'a' });
      return {
        found: true,
        report: report('a'),
        replies: [],
        transitions: [],
      };
    });
    await loadFeedbackReport(supabase, 'a');
    expect(feedbackStore.detailId).toBe('a');
    expect(feedbackStore.detailState).toBe('ok');
    expect(feedbackStore.detail?.found).toBe(true);
    expect(feedbackStore.results.map((r) => r.id)).toEqual(['a']);
  });

  it('lands on the missing state for the honest-miss shape', async () => {
    const supabase = fakeSupabase(() => ({ found: false }));
    await loadFeedbackReport(supabase, 'ghost');
    expect(feedbackStore.detailState).toBe('missing');
    expect(feedbackStore.detail).toEqual({ found: false });
  });

  it('lands on the error state and keeps the message', async () => {
    const supabase = fakeSupabase(() => {
      throw new Error('feedback get failed: boom');
    });
    await loadFeedbackReport(supabase, 'a');
    expect(feedbackStore.detailState).toBe('error');
    expect(feedbackStore.detailError).toContain('boom');
  });

  it('carries the desk_seen_at watermark through to the detail row', async () => {
    // The store is a passthrough (whole-row upserts, no field
    // picking) - the receipt rides the coercion into the detail the
    // panel renders markers from. Absence coerces to null.
    const supabase = fakeSupabase(() => ({
      found: true,
      report: report('a', { desk_seen_at: '2026-12-17T10:05:00Z' }),
      replies: [],
      transitions: [],
    }));
    await loadFeedbackReport(supabase, 'a');
    expect(
      feedbackStore.detail?.found && feedbackStore.detail.report.desk_seen_at
    ).toBe('2026-12-17T10:05:00Z');
    const bare = fakeSupabase(() => ({
      found: true,
      report: report('b'),
      replies: [],
      transitions: [],
    }));
    await loadFeedbackReport(bare, 'b');
    expect(
      feedbackStore.detail?.found && feedbackStore.detail.report.desk_seen_at
    ).toBeNull();
  });
});

describe('fileFeedbackReport', () => {
  it('sends the report payload, upserts the row, and returns the new report', async () => {
    const fresh = report('new', { status: 'open' });
    const supabase = fakeSupabase((payload) => {
      expect(payload).toEqual({
        op: 'report',
        kind: 'bug',
        title: 't',
        body: 'b',
        tool_name: 'memory_search',
      });
      return { filed: true, report: fresh };
    });
    const out = await fileFeedbackReport(supabase, {
      kind: 'bug',
      title: 't',
      body: 'b',
      toolName: 'memory_search',
    });
    expect(out.id).toBe('new');
    expect(feedbackStore.results.map((r) => r.id)).toEqual(['new']);
  });

  it('throws the route refusal through to the caller', async () => {
    const supabase = fakeSupabase(() => {
      throw new Error('title is required for op=report');
    });
    await expect(
      fileFeedbackReport(supabase, { kind: 'bug', title: 't', body: 'b' })
    ).rejects.toThrow('title is required');
  });
});

describe('replyToFeedbackReport', () => {
  it('replies then quietly refetches the open report', async () => {
    const ops: Array<Record<string, unknown>> = [];
    let replyDone = false;
    const supabase = fakeSupabase((payload) => {
      ops.push(payload);
      if (payload.op === 'reply') {
        replyDone = true;
        return { replied: true };
      }
      // get: the refetch must observe the reply (i.e. run AFTER it).
      expect(replyDone).toBe(true);
      return {
        found: true,
        report: report('a'),
        replies: [
          {
            id: 'r1',
            report_id: 'a',
            author: 'human',
            body: 'still broken',
            created_at: '2026-12-17T01:00:00Z',
          },
        ],
        transitions: [],
      };
    });
    await loadFeedbackReport(supabase, 'a');
    await replyToFeedbackReport(supabase, 'a', 'still broken');
    expect(ops.map((p) => p.op)).toEqual(['get', 'reply', 'get']);
    expect(feedbackStore.detailState).toBe('ok');
    expect(
      feedbackStore.detail?.found ? feedbackStore.detail.replies : []
    ).toHaveLength(1);
  });

  it('skips the refetch when the replied report is no longer the open one', async () => {
    const ops: Array<Record<string, unknown>> = [];
    const supabase = fakeSupabase((payload) => {
      ops.push(payload);
      if (payload.op === 'reply') return { replied: true };
      return { found: true, report: report('b'), replies: [], transitions: [] };
    });
    await loadFeedbackReport(supabase, 'b');
    await replyToFeedbackReport(supabase, 'a', 'late reply');
    expect(ops.map((p) => p.op)).toEqual(['get', 'reply']);
  });
});

describe('closeFeedbackReport / reopenFeedbackReport', () => {
  it('closes, then refetches and patches the list row status', async () => {
    const supabase = fakeSupabase((payload) => {
      if (payload.op === 'close') {
        expect(payload).toEqual({
          op: 'close',
          report_id: 'a',
          resolution: 'done',
          note: 'moot',
        });
        return { closed: true, status: 'done' };
      }
      return {
        found: true,
        report: report('a', { status: 'done', status_note: 'moot' }),
        replies: [],
        transitions: [],
      };
    });
    feedbackStore.results = [report('a')];
    await loadFeedbackReport(supabase, 'a');
    await closeFeedbackReport(supabase, 'a', 'done', 'moot');
    expect(feedbackStore.results[0].status).toBe('done');
    expect(feedbackStore.detailState).toBe('ok');
  });

  it('auto-refetches on the lost-race refusal before rethrowing (SF-6)', async () => {
    const ops: Array<Record<string, unknown>> = [];
    let closeDone = false;
    const supabase = fakeSupabase((payload) => {
      ops.push(payload);
      if (payload.op === 'close') {
        closeDone = true;
        throw new Error(
          'the report\'s status moved off "open" before this close landed - re-read with op=get and try again'
        );
      }
      // The refetch must observe the close attempt (run after it) and
      // return the desk's winning status.
      expect(closeDone).toBe(true);
      return {
        found: true,
        report: report('a', { status: 'in_progress' }),
        replies: [],
        transitions: [],
      };
    });
    await loadFeedbackReport(supabase, 'a');
    await expect(
      closeFeedbackReport(supabase, 'a', 'done', 'moot')
    ).rejects.toThrow('moved off');
    expect(ops.map((p) => p.op)).toEqual(['get', 'close', 'get']);
    // The panel now shows the desk's status, not the stale one.
    expect(
      feedbackStore.detail?.found ? feedbackStore.detail.report.status : null
    ).toBe('in_progress');
  });

  it('rethrows a non-lost-race failure without a refetch', async () => {
    const ops: Array<Record<string, unknown>> = [];
    const supabase = fakeSupabase((payload) => {
      ops.push(payload);
      if (payload.op === 'close') {
        throw new Error('feedback close failed: db down');
      }
      return { found: true, report: report('a'), replies: [], transitions: [] };
    });
    await loadFeedbackReport(supabase, 'a');
    await expect(
      closeFeedbackReport(supabase, 'a', 'done', 'moot')
    ).rejects.toThrow('db down');
    expect(ops.map((p) => p.op)).toEqual(['get', 'close']);
  });

  it('reopens with the same guard, then refetches', async () => {
    const supabase = fakeSupabase((payload) => {
      if (payload.op === 'reopen') {
        expect(payload).toEqual({
          op: 'reopen',
          report_id: 'a',
          note: 'live again',
        });
        return { closed: false, status: 'open' };
      }
      return {
        found: true,
        report: report('a', { status: 'open', status_note: 'live again' }),
        replies: [],
        transitions: [],
      };
    });
    feedbackStore.results = [report('a', { status: 'done' })];
    await loadFeedbackReport(supabase, 'a');
    await reopenFeedbackReport(supabase, 'a', 'live again');
    expect(feedbackStore.results[0].status).toBe('open');
  });
});

describe('list row helpers', () => {
  it('patchReportRow updates one row in place', () => {
    feedbackStore.results = [report('a'), report('b')];
    patchReportRow('b', { status: 'done' });
    expect(feedbackStore.results[0].status).toBe('open');
    expect(feedbackStore.results[1].status).toBe('done');
  });

  it('upsertReportRow prepends an unseen row and replaces a known one', () => {
    feedbackStore.results = [report('a')];
    const fresh = report('a', { status: 'done' });
    upsertReportRow(fresh);
    expect(feedbackStore.results.map((r) => r.status)).toEqual(['done']);
    upsertReportRow(report('b'));
    expect(feedbackStore.results.map((r) => r.id)).toEqual(['b', 'a']);
  });
});

describe('handleFeedbackLogEvent (live refresh from the log relay)', () => {
  it('quietly refetches the open detail and the list row when the event names the viewed report, without marking unseen', async () => {
    const ops: Array<Record<string, unknown>> = [];
    const supabase = fakeSupabase((payload) => {
      ops.push(payload);
      return {
        found: true,
        report: report('a', { status: 'in_progress' }),
        replies: [],
        transitions: [],
      };
    });
    feedbackStore.results = [report('a')];
    await loadFeedbackReport(supabase, 'a');
    await handleFeedbackLogEvent(supabase, 'a');
    // The event's refetch is the second get; the detail lands without
    // a loading state change (quiet), and the sidebar row catches up.
    expect(ops.map((p) => p.op)).toEqual(['get', 'get']);
    expect(feedbackStore.detailState).toBe('ok');
    expect(
      feedbackStore.detail?.found ? feedbackStore.detail.report.status : null
    ).toBe('in_progress');
    expect(feedbackStore.results[0].status).toBe('in_progress');
    // The report is open on screen - the activity is seen by definition.
    expect(feedbackStore.unseenReportIds).toEqual([]);
  });

  it('refreshes only the named list row for a non-viewed report and marks it unseen', async () => {
    const ops: Array<Record<string, unknown>> = [];
    const supabase = fakeSupabase((payload) => {
      ops.push(payload);
      const id = payload.id as string;
      return {
        found: true,
        report: report(id, { status: 'in_progress' }),
        replies: [],
        transitions: [],
      };
    });
    feedbackStore.results = [report('a'), report('b')];
    await handleFeedbackLogEvent(supabase, 'a');
    expect(ops.map((p) => p.op)).toEqual(['get']);
    expect(ops[0].id).toBe('a');
    expect(feedbackStore.results[0].status).toBe('in_progress');
    expect(feedbackStore.results[1].status).toBe('open');
    expect(feedbackStore.detailId).toBeNull();
    expect(feedbackStore.unseenReportIds).toEqual(['a']);
  });

  it('lands a quiet refresh newest-first, whole-replaced (the ORDER CONVENTION)', async () => {
    // The ops module returns replies newest-first (created_at
    // descending); the store renders query order as-is and never
    // appends. A desk reply arriving over the log relay must leave
    // the open thread showing exactly the refreshed arrays - the
    // new reply leading, the old one below it, no duplicated rows.
    let deskReplied = false;
    const supabase = fakeSupabase((payload) => {
      if (payload.op === 'get' && deskReplied) {
        return {
          found: true,
          report: report('a', { status: 'in_progress' }),
          replies: [
            {
              id: 'r-new',
              report_id: 'a',
              author: 'desk',
              body: 'confirmed fixed',
              created_at: '2026-12-17T03:00:00Z',
            },
            {
              id: 'r-old',
              report_id: 'a',
              author: 'human',
              body: 'still broken',
              created_at: '2026-12-17T01:00:00Z',
            },
          ],
          transitions: [
            {
              id: 't-new',
              report_id: 'a',
              actor: 'desk',
              from_status: 'open',
              to_status: 'in_progress',
              note: 'picked up',
              created_at: '2026-12-17T02:00:00Z',
            },
          ],
        };
      }
      return {
        found: true,
        report: report('a'),
        replies: [
          {
            id: 'r-old',
            report_id: 'a',
            author: 'human',
            body: 'still broken',
            created_at: '2026-12-17T01:00:00Z',
          },
        ],
        transitions: [],
      };
    });
    await loadFeedbackReport(supabase, 'a');
    deskReplied = true;
    await handleFeedbackLogEvent(supabase, 'a');
    const detail = feedbackStore.detail;
    expect(detail?.found).toBe(true);
    if (detail?.found) {
      expect(detail.replies.map((r) => r.id)).toEqual(['r-new', 'r-old']);
      expect(detail.transitions.map((t) => t.id)).toEqual(['t-new']);
    }
  });

  it('a desk_seen event refreshes the open detail quietly and never marks unseen', async () => {
    // The read receipt (report 20ac0d7e): the desk's read advances
    // the watermark, so the open thread's Seen markers land live.
    // The report is open on screen - the activity is already seen -
    // and a desk READ adds nothing to catch up on anyway.
    const ops: Array<Record<string, unknown>> = [];
    const supabase = fakeSupabase((payload) => {
      ops.push(payload);
      return {
        found: true,
        report: report('a', { desk_seen_at: '2026-12-18T10:00:00Z' }),
        replies: [],
        transitions: [],
      };
    });
    feedbackStore.results = [report('a')];
    await loadFeedbackReport(supabase, 'a');
    ops.length = 0;
    await handleFeedbackLogEvent(supabase, 'a', 'desk_seen');
    expect(ops.map((p) => p.op)).toEqual(['get']);
    expect(feedbackStore.detailState).toBe('ok');
    expect(feedbackStore.unseenReportIds).toEqual([]);
  });

  it('a desk_seen event for a non-open report does nothing (no fetch, no dot)', async () => {
    // The sidebar row shows no Seen state, so there is no surface to
    // refresh - and "the desk read my report" is not unseen activity.
    // The markers arrive with the next open.
    const supabase = fakeSupabase(() => {
      throw new Error('no IO expected for a quiet desk read');
    });
    feedbackStore.results = [report('a')];
    await handleFeedbackLogEvent(supabase, 'a', 'desk_seen');
    expect(feedbackStore.unseenReportIds).toEqual([]);
  });

  it('marks an unknown report unseen without fetching anything (the dot waits for a row)', async () => {
    const supabase = fakeSupabase(() => {
      throw new Error('no IO expected for a report with no surfaces');
    });
    await handleFeedbackLogEvent(supabase, 'ghost');
    expect(feedbackStore.unseenReportIds).toEqual(['ghost']);
  });

  it('an event for a list row never disturbs the open detail of another report', async () => {
    const ops: Array<Record<string, unknown>> = [];
    const supabase = fakeSupabase((payload) => {
      ops.push(payload);
      const id = payload.id as string;
      return {
        found: true,
        report: report(id, { status: 'in_progress' }),
        replies: [],
        transitions: [],
      };
    });
    feedbackStore.results = [report('a'), report('b')];
    await loadFeedbackReport(supabase, 'b');
    ops.length = 0;
    await handleFeedbackLogEvent(supabase, 'a');
    expect(ops.map((p) => p.id)).toEqual(['a']);
    expect(feedbackStore.detailId).toBe('b');
    expect(feedbackStore.detailState).toBe('ok');
    expect(feedbackStore.unseenReportIds).toEqual(['a']);
  });

  it('marks the same report once and refetches again for a repeat event', async () => {
    const supabase = fakeSupabase(() => ({
      found: true,
      report: report('a', { status: 'in_progress' }),
      replies: [],
      transitions: [],
    }));
    feedbackStore.results = [report('a')];
    await handleFeedbackLogEvent(supabase, 'a');
    await handleFeedbackLogEvent(supabase, 'a');
    expect(feedbackStore.unseenReportIds).toEqual(['a']);
    expect(feedbackStore.results[0].status).toBe('in_progress');
  });

  it('swallows a failed row refetch but still marks the activity unseen', async () => {
    const supabase = fakeSupabase(() => {
      throw new Error('feedback get failed: boom');
    });
    feedbackStore.results = [report('a')];
    await expect(handleFeedbackLogEvent(supabase, 'a')).resolves.toBeUndefined();
    expect(feedbackStore.error).toBeNull();
    expect(feedbackStore.unseenReportIds).toEqual(['a']);
  });

  it('clears the unseen flag when the report is opened (both load shapes)', async () => {
    const supabase = fakeSupabase((payload) => {
      if (payload.id === 'ghost') return { found: false };
      return {
        found: true,
        report: report(payload.id as string),
        replies: [],
        transitions: [],
      };
    });
    feedbackStore.results = [report('a'), report('ghost')];
    await handleFeedbackLogEvent(supabase, 'a');
    await handleFeedbackLogEvent(supabase, 'ghost');
    expect(feedbackStore.unseenReportIds).toEqual(['a', 'ghost']);
    await loadFeedbackReport(supabase, 'a');
    expect(feedbackStore.unseenReportIds).toEqual(['ghost']);
    await loadFeedbackReport(supabase, 'ghost');
    expect(feedbackStore.unseenReportIds).toEqual([]);
  });

  it('keeps the unseen flag when the open fetch errors (nothing was seen)', async () => {
    const supabase = fakeSupabase(() => {
      throw new Error('feedback get failed: boom');
    });
    await handleFeedbackLogEvent(supabase, 'a');
    await loadFeedbackReport(supabase, 'a');
    expect(feedbackStore.detailState).toBe('error');
    expect(feedbackStore.unseenReportIds).toEqual(['a']);
  });
});
