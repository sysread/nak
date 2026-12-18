// Behavioral tests for the function-side `feedback` combination tool
// (venice/tools/feedback.ts) - the rules_tool.test.ts stub shape: a
// fake admin client whose .from('feedback_reports') chains record
// every filter, patch, and payload, plus a .from('app_config') chain
// for the admin-gate read. Asserts the exact query shapes (b-strict
// user_id discipline, thread_id stamping, the two-case admin
// refusal, the gate read happening FIRST, the quoted search
// pattern, status immutability) with no network and no Supabase.

import { assert, assertEquals, assertRejects } from '@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ToolContext } from '../venice/performToolCall.ts';
import { feedbackTool } from '../venice/tools/feedback.ts';
import { dispatchFeedbackOp } from '../venice/tools/feedback-ops.ts';

interface ChainRecord {
  eqFilters: Array<[string, unknown]>;
  orClause: string | null;
  orderArgs: Array<[string, { ascending: boolean }]>;
  limitArg: number | null;
  selectCols: string | null;
  updatePatch: Record<string, unknown> | null;
  insertPayload: Record<string, unknown> | null;
  deleted: boolean;
}

interface StubConfig {
  // The app_config row the gate read resolves (admin_user_ids).
  gateRow?: Record<string, unknown> | null;
  maybeRow?: Record<string, unknown> | null;
  // The current-status row a close/reopen's guard read resolves.
  guardRow?: Record<string, unknown> | null;
  // What the UPDATE's .select().maybeSingle() resolves - defaults to
  // guardRow (a landed update echoes the row); null drives the
  // zero-row lost-race path.
  updateMaybeRow?: Record<string, unknown> | null;
  listRows?: Record<string, unknown>[];
  searchRows?: Record<string, unknown>[];
  // Replies rows the get op's second query returns.
  repliesRows?: Record<string, unknown>[];
  // Transition rows the get op returns.
  transitionsRows?: Record<string, unknown>[];
}

interface Fake {
  ctx: ToolContext;
  chains: ChainRecord[];
}

function fake(config: StubConfig = {}): Fake {
  const chains: ChainRecord[] = [];

  const adminClient = {
    from: (table: string) => {
      if (
        table !== 'feedback_reports' &&
        table !== 'feedback_report_replies' &&
        table !== 'feedback_status_transitions' &&
        table !== 'app_config'
      ) {
        throw new Error(`unexpected table queried: ${table}`);
      }
      const rec: ChainRecord = {
        eqFilters: [],
        orClause: null,
        orderArgs: [],
        limitArg: null,
        selectCols: null,
        updatePatch: null,
        insertPayload: null,
        deleted: false,
      };
      chains.push(rec);
      const c: Record<string, unknown> = {};
      c.eq = (col: string, val: unknown) => {
        rec.eqFilters.push([col, val]);
        return c;
      };
      c.ilike = () => c;
      c.or = (clause: string) => {
        rec.orClause = clause;
        return c;
      };
      c.order = (col: string, opts: { ascending: boolean }) => {
        rec.orderArgs.push([col, opts]);
        return c;
      };
      c.limit = (n: number) => {
        rec.limitArg = n;
        return c;
      };
      c.select = (cols?: string) => {
        rec.selectCols = cols ?? null;
        return c;
      };
      c.insert = (payload: Record<string, unknown>) => {
        rec.insertPayload = payload;
        return c;
      };
      c.delete = () => {
        rec.deleted = true;
        return c;
      };
      // v2 governance: close/reopen legitimately update - the patch
      // is recorded so tests pin WHICH ops reach update and what
      // they write. A delete stays a tripwire (no path may delete).
      c.update = (patch: Record<string, unknown>) => {
        rec.updatePatch = patch;
        return c;
      };
      c.maybeSingle = () => {
        if (table === 'app_config') {
          return Promise.resolve({
            data: config.gateRow !== undefined ? config.gateRow : null,
            error: null,
          });
        }
        // An UPDATE chain's read returns its own row (updateMaybeRow,
        // so the zero-row lost-race path is drivable); the guard and
        // get reads return guardRow/maybeRow.
        if (rec.updatePatch !== null) {
          const v =
            'updateMaybeRow' in config
              ? config.updateMaybeRow
              : config.guardRow ?? config.maybeRow ?? null;
          return Promise.resolve({ data: v ?? null, error: null });
        }
        return Promise.resolve({
          data: config.guardRow ?? config.maybeRow ?? null,
          error: null,
        });
      };
      c.single = () => {
        if (table === 'feedback_reports' && rec.insertPayload !== null) {
          // Echo the payload as the inserted row, the way the real
          // .insert().select().single() round-trip reads.
          return Promise.resolve({ data: { ...rec.insertPayload }, error: null });
        }
        return Promise.resolve({ data: config.maybeRow ?? null, error: null });
      };
      c.then = (
        res: (v: unknown) => unknown,
        rej?: (e: unknown) => unknown,
      ) => {
        let data: unknown[];
        if (table === 'feedback_report_replies') {
          data = config.repliesRows ?? [];
        } else if (table === 'feedback_status_transitions') {
          data = config.transitionsRows ?? [];
        } else if (rec.orClause !== null) {
          data = config.searchRows ?? [];
        } else {
          data = config.listRows ?? [];
        }
        return Promise.resolve({ data, error: null }).then(res, rej);
      };
      return c;
    },
  } as unknown as SupabaseClient;

  return {
    ctx: {
      adminClient,
      userId: 'u-1',
      threadId: 't-1',
      signal: new AbortController().signal,
      depth: 0,
    } as ToolContext,
    chains,
  };
}

const ADMIN_ROW = { id: true, admin_user_ids: ['u-1'] };

// --- the gate -------------------------------------------------------

Deno.test('refuses when the allowlist is empty (no administrators configured)', async () => {
  const f = fake({ gateRow: { id: true, admin_user_ids: [] } });
  const err = await assertRejects(
    () => feedbackTool.execute({ op: 'list' }, f.ctx),
    Error,
  );
  assert(err.message.includes('admin-grant'), err.message);
  // The gate read is the only query: nothing touched feedback_reports.
  assertEquals(f.chains.length, 1);
  assertEquals(f.chains[0].selectCols, 'admin_user_ids');
});

Deno.test('refuses when the caller is not on the allowlist', async () => {
  const f = fake({ gateRow: { id: true, admin_user_ids: ['someone-else'] } });
  const err = await assertRejects(
    () => feedbackTool.execute({ op: 'list' }, f.ctx),
    Error,
  );
  assert(err.message.includes('administrator'), err.message);
  assertEquals(f.chains.length, 1);
});

Deno.test('refuses when the app_config row is unseeded', async () => {
  const f = fake({ gateRow: null });
  await assertRejects(() => feedbackTool.execute({ op: 'list' }, f.ctx), Error);
  assertEquals(f.chains.length, 1);
});

// --- report ---------------------------------------------------------

Deno.test('report stamps user_id and thread_id, never status', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  await feedbackTool.execute(
    {
      op: 'report',
      kind: 'bug',
      title: 'memory_search cap too tight',
      body: 'The 20-result cap fights multi-topic lookups.',
      tool_name: 'memory_search',
    },
    f.ctx,
  );
  assertEquals(f.chains.length, 2);
  assertEquals(f.chains[0].selectCols, 'admin_user_ids');
  const rec = f.chains[1];
  assertEquals(rec.insertPayload, {
    user_id: 'u-1',
    kind: 'bug',
    title: 'memory_search cap too tight',
    body: 'The 20-result cap fights multi-topic lookups.',
    tool_name: 'memory_search',
    // No attachment in v1's chat path - the pointer is null.
    attachment_path: null,
    thread_id: 't-1',
    filed_by: 'nak',
    // status is NOT in the insert payload: the DB default owns it.
  });
  assert(!('status' in (rec.insertPayload ?? {})));
});

Deno.test('report without thread context stores a null thread_id', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  const ctx = { ...f.ctx, threadId: null } as ToolContext;
  await feedbackTool.execute(
    { op: 'report', kind: 'idea', title: 't', body: 'b' },
    ctx,
  );
  const rec = f.chains[1];
  assertEquals(rec.insertPayload?.thread_id, null);
});

Deno.test('report rejects an unknown kind and a missing title', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'report', kind: 'vibe', title: 't', body: 'b' },
        f.ctx,
      ),
    Error,
  );
  await assertRejects(
    () => feedbackTool.execute({ op: 'report', kind: 'bug', body: 'b' }, f.ctx),
    Error,
  );
  // Both refusals happened at the gate+validation stage: no inserts.
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

// --- report attachments (v1: the admin UI's screenshot upload) -------

Deno.test('report stores an own-prefixed attachment_path (the /feedback route path)', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  // The route does not run the tool wire-schema validator - the ops
  // module is the only wall, so dispatchFeedbackOp is the surface
  // under test here.
  await dispatchFeedbackOp(
    {
      op: 'report',
      kind: 'bug',
      title: 't',
      body: 'b',
      attachment_path: 'u-1/9f1c2a40-1111-2222-3333-444455556666/shot.png',
    },
    f.ctx,
  );
  const rec = f.chains[1];
  assertEquals(
    rec.insertPayload?.attachment_path,
    'u-1/9f1c2a40-1111-2222-3333-444455556666/shot.png',
  );
});

Deno.test('report rejects a foreign-prefixed or traversing attachment_path', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  for (const bad of [
    'someone-else/uuid/shot.png',
    'u-1/../u-2/shot.png',
    '/etc/passwd',
    'shot.png',
    42,
  ]) {
    await assertRejects(
      () =>
        dispatchFeedbackOp(
          { op: 'report', kind: 'bug', title: 't', body: 'b', attachment_path: bad },
          f.ctx,
        ),
      Error,
    );
  }
  // Every refusal happened before any insert.
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

// --- list -----------------------------------------------------------

Deno.test('list is unfiltered newest-first with the cap', async () => {
  const f = fake({ gateRow: ADMIN_ROW, listRows: [{ id: 'r-1' }] });
  await feedbackTool.execute({ op: 'list' }, f.ctx);
  const rec = f.chains[1];
  assertEquals(rec.eqFilters, [['user_id', 'u-1']]);
  assertEquals(rec.orderArgs, [['created_at', { ascending: false }]]);
  assertEquals(rec.limitArg, 50);
  assertEquals(rec.orClause, null);
});

Deno.test('list with the optional status filter adds exactly one eq', async () => {
  const f = fake({ gateRow: ADMIN_ROW, listRows: [] });
  await feedbackTool.execute({ op: 'list', status: 'open' }, f.ctx);
  const rec = f.chains[1];
  assertEquals(rec.eqFilters, [
    ['user_id', 'u-1'],
    ['status', 'open'],
  ]);
});

// --- get ------------------------------------------------------------

Deno.test('get scopes by user and reports an honest miss', async () => {
  const f = fake({ gateRow: ADMIN_ROW, maybeRow: null });
  const out = (await feedbackTool.execute(
    { op: 'get', id: 'r-9' },
    f.ctx,
  )) as { found: boolean };
  const rec = f.chains[1];
  assertEquals(rec.eqFilters, [
    ['user_id', 'u-1'],
    ['id', 'r-9'],
  ]);
  assertEquals(out.found, false);
});

// --- search ---------------------------------------------------------

Deno.test('search uses the quoted logic tree and no status filter', async () => {
  const f = fake({ gateRow: ADMIN_ROW, searchRows: [{ id: 'r-2' }] });
  await feedbackTool.execute(
    { op: 'search', query: 'memory_search, cap' },
    f.ctx,
  );
  const rec = f.chains[1];
  // The FULL `field.ilike."<pattern>"` tree - a bare quoted pattern
  // is not a logic tree and PostgREST rejects the request (caught
  // live: the model's duplicate-check search failed before this pin
  // existed, which is the exact failure class this assertion is for).
  assert(
    rec.orClause !== null &&
      rec.orClause ===
        'title.ilike."%memory_search, cap%",body.ilike."%memory_search, cap%"',
    `or clause is not a valid quoted logic tree: ${rec.orClause}`,
  );
  assertEquals(rec.eqFilters, [['user_id', 'u-1']]);
  assertEquals(rec.limitArg, 20);
  // No status eq: search spans all statuses (the dedup guard must
  // see closed reports).
  assertEquals(
    rec.eqFilters.some(([col]) => col === 'status'),
    false,
  );
});

// The v1 "status immutability / no op reaches update" test retired
// here (r5): close/reopen legitimately update now. The WHO-tripwire
// test below is its replacement.

// --- status governance (the r5 authority) ---------------------------

Deno.test('only close/reopen reach update; nothing reaches delete', async () => {
  // The v1 "no op updates" tripwire became a WHO tripwire: report/
  // list/get/search/reply never touch update; close/reopen do.
  const f = fake({
    gateRow: ADMIN_ROW,
    guardRow: { id: 'r-1', status: 'open' },
    listRows: [],
  });
  await feedbackTool.execute({ op: 'report', kind: 'bug', title: 't', body: 'b' }, f.ctx);
  await feedbackTool.execute({ op: 'list' }, f.ctx);
  await feedbackTool.execute({ op: 'get', id: 'r-1' }, f.ctx);
  await feedbackTool.execute({ op: 'search', query: 'q' }, f.ctx);
  await feedbackTool.execute({ op: 'reply', report_id: 'r-1', body: 'x' }, f.ctx);
  assertEquals(f.chains.filter((c) => c.updatePatch !== null).length, 0);
  const updatesBefore = f.chains.filter((c) => c.updatePatch !== null).length;
  await feedbackTool.execute(
    { op: 'close', report_id: 'r-1', resolution: 'done', note: 'shipped' },
    f.ctx,
  );
  await feedbackTool.execute(
    { op: 'close', report_id: 'r-1', resolution: 'wontfix', note: 'moot' },
    f.ctx,
  );
  assertEquals(
    f.chains.filter((c) => c.updatePatch !== null).length,
    updatesBefore + 2,
  );
  for (const rec of f.chains) {
    assertEquals(rec.deleted, false);
  }
});

Deno.test('close guards on the current status, stamps status + note', async () => {
  const f = fake({ gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'open' } });
  const out = (await feedbackTool.execute(
    { op: 'close', report_id: 'r-1', resolution: 'done', note: 'shipped in 50b5d18' },
    f.ctx,
  )) as { closed: boolean; status: string };
  // Chain order: gate -> guard read -> update -> transition insert.
  assertEquals(f.chains.length, 4);
  const guard = f.chains[1];
  assertEquals(guard.eqFilters, [
    ['user_id', 'u-1'],
    ['id', 'r-1'],
  ]);
  const upd = f.chains[2];
  assertEquals(upd.updatePatch, {
    status: 'done',
    status_note: 'shipped in 50b5d18',
  });
  // The conditional-UPDATE guard: the WHERE carries the read status.
  assert(upd.eqFilters.some(([c, v]) => c === 'status' && v === 'open'));
  const audit = f.chains[3];
  assertEquals(audit.insertPayload, {
    report_id: 'r-1',
    actor: 'account',
    from_status: 'open',
    to_status: 'done',
    note: 'shipped in 50b5d18',
  });
  assertEquals(out.closed, true);
  assertEquals(out.status, 'done');
});

Deno.test('close rejects a non-terminal resolution and a missing note', async () => {
  const f = fake({ gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'open' } });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'close', report_id: 'r-1', resolution: 'in_progress', note: 'n' },
        f.ctx,
      ),
    Error,
  );
  await assertRejects(
    () => feedbackTool.execute({ op: 'close', report_id: 'r-1', resolution: 'done' }, f.ctx),
    Error,
  );
  // Both refusals happened before any write.
  assertEquals(f.chains.filter((c) => c.updatePatch !== null).length, 0);
});

Deno.test('close reports a lost race honestly when the guard write misses', async () => {
  // The guard read sees 'open' but the UPDATE matches zero rows - a
  // concurrent desk move between read and write.
  const f = fake({
    gateRow: ADMIN_ROW,
    guardRow: { id: 'r-1', status: 'open' },
    updateMaybeRow: null,
  });
  const err = await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'close', report_id: 'r-1', resolution: 'done', note: 'n' },
        f.ctx,
      ),
    Error,
  );
  assert(err.message.includes('moved off'), err.message);
  // The audit row must NOT land for a write that never happened.
  assertEquals(f.chains.filter((c) => c.insertPayload !== null).length, 0);
});

Deno.test('reopen moves a closed report back to open with an audit row', async () => {
  const f = fake({ gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'done' } });
  await feedbackTool.execute(
    { op: 'reopen', report_id: 'r-1', note: 'user says still broken' },
    f.ctx,
  );
  assertEquals(f.chains.length, 4);
  const upd = f.chains[2];
  assertEquals(upd.updatePatch, {
    status: 'open',
    status_note: 'user says still broken',
  });
  assert(upd.eqFilters.some(([c, v]) => c === 'status' && v === 'done'));
  assertEquals(f.chains[3].insertPayload, {
    report_id: 'r-1',
    actor: 'account',
    from_status: 'done',
    to_status: 'open',
    note: 'user says still broken',
  });
});

Deno.test('close with postReply (the UI path) posts the note as a human reply; the chat tool does not', async () => {
  // The thread is the reporter's status channel: a UI-side
  // close/reopen posts its note as a visible reply; the CHAT tool's
  // close never self-replies (the conversation was the channel).
  const base = { gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'open' } };
  const viaUi = fake({ ...base });
  await dispatchFeedbackOp(
    { op: 'close', report_id: 'r-1', resolution: 'done', note: 'shipped' },
    viaUi.ctx,
    { author: 'human', postReply: true },
  );
  // Audit row + the visible status reply (author='human').
  const uiInserts = viaUi.chains
    .filter((c) => c.insertPayload !== null)
    .map((c) => c.insertPayload as Record<string, unknown>);
  assertEquals(uiInserts.length, 2);
  assertEquals(uiInserts[0]!.actor, 'account');
  assertEquals(uiInserts[1], {
    report_id: 'r-1',
    user_id: 'u-1',
    author: 'human',
    body: 'shipped',
  });

  const viaChat = fake({ ...base });
  await dispatchFeedbackOp(
    { op: 'close', report_id: 'r-1', resolution: 'done', note: 'shipped' },
    viaChat.ctx,
    { author: 'nak' },
  );
  // The chat tool's close: the audit row only - the conversation was
  // the channel.
  assertEquals(
    viaChat.chains.filter((c) => c.insertPayload !== null).length,
    1,
  );
});

Deno.test('reopen refuses a report that is not closed', async () => {
  const f = fake({ gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'open' } });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'reopen', report_id: 'r-1', note: 'n' },
        f.ctx,
      ),
    Error,
  );
  assertEquals(f.chains.filter((c) => c.updatePatch !== null).length, 0);
});

// --- reply (the r4 reply-thread scope add) ----------------------------

Deno.test('reply checks the report exists under the caller, then inserts author=assistant', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    maybeRow: { id: 'r-1', user_id: 'u-1' },
  });
  await feedbackTool.execute(
    { op: 'reply', report_id: 'r-1', body: "still broken after the cap raise" },
    f.ctx,
  );
  // Chain order: gate -> existence check -> reply insert.
  assertEquals(f.chains.length, 3);
  const existence = f.chains[1];
  assertEquals(existence.eqFilters, [
    ['user_id', 'u-1'],
    ['id', 'r-1'],
  ]);
  const insert = f.chains[2];
  assertEquals(insert.insertPayload, {
    report_id: 'r-1',
    user_id: 'u-1',
    author: 'nak',
    body: 'still broken after the cap raise',
  });
});

Deno.test('reply refuses a foreign or missing report with no insert', async () => {
  const f = fake({ gateRow: ADMIN_ROW, maybeRow: null });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'reply', report_id: 'r-404', body: 'x' },
        f.ctx,
      ),
    Error,
  );
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

Deno.test('reply enforces the 2000-char body cap', async () => {
  const f = fake({ gateRow: ADMIN_ROW, maybeRow: { id: 'r-1' } });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'reply', report_id: 'r-1', body: 'x'.repeat(2001) },
        f.ctx,
      ),
    Error,
  );
  await assertRejects(
    () => feedbackTool.execute({ op: 'reply', report_id: 'r-1' }, f.ctx),
    Error,
  );
});

Deno.test('get returns the report with its replies, oldest first', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    maybeRow: { id: 'r-1', status: 'open' },
    repliesRows: [{ id: 'p-1' }],
  });
  const out = (await feedbackTool.execute(
    { op: 'get', id: 'r-1' },
    f.ctx,
  )) as { found: boolean; replies: unknown[] };
  assertEquals(out.found, true);
  assertEquals(out.replies, [{ id: 'p-1' }]);
  const repliesChain = f.chains[2];
  assertEquals(repliesChain.eqFilters, [['report_id', 'r-1']]);
  assertEquals(repliesChain.orderArgs, [['created_at', { ascending: true }]]);
});
