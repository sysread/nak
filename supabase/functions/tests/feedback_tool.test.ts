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

interface ChainRecord {
  eqFilters: Array<[string, unknown]>;
  orClause: string | null;
  orderArgs: Array<[string, { ascending: boolean }]>;
  limitArg: number | null;
  selectCols: string | null;
  insertPayload: Record<string, unknown> | null;
  deleted: boolean;
}

interface StubConfig {
  // The app_config row the gate read resolves (admin_user_ids).
  gateRow?: Record<string, unknown> | null;
  maybeRow?: Record<string, unknown> | null;
  listRows?: Record<string, unknown>[];
  searchRows?: Record<string, unknown>[];
  // Replies rows the get op's second query returns.
  repliesRows?: Record<string, unknown>[];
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
      c.update = () => {
        throw new Error('feedback_reports has no tool-side update path');
      };
      c.maybeSingle = () => {
        if (table === 'app_config') {
          return Promise.resolve({
            data: config.gateRow !== undefined ? config.gateRow : null,
            error: null,
          });
        }
        return Promise.resolve({ data: config.maybeRow ?? null, error: null });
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
    thread_id: 't-1',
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

// --- status immutability --------------------------------------------

Deno.test('no op reaches an update or delete', async () => {
  // The fake's update() throws by design; every op here is a read or
  // an insert. A full pass over the op set proves the tool has no
  // path that mutates a row.
  const f = fake({ gateRow: ADMIN_ROW, maybeRow: { id: 'r-1' }, listRows: [] });
  await feedbackTool.execute({ op: 'report', kind: 'bug', title: 't', body: 'b' }, f.ctx);
  await feedbackTool.execute({ op: 'list' }, f.ctx);
  await feedbackTool.execute({ op: 'get', id: 'r-1' }, f.ctx);
  await feedbackTool.execute({ op: 'search', query: 'q' }, f.ctx);
  await feedbackTool.execute({ op: 'reply', report_id: 'r-1', body: 'still open' }, f.ctx);
  // Every insert payload stamps the caller's user_id - the real
  // b-strict teeth behind this test (the deleted/insert-count lines
  // carry the no-update/no-delete invariants).
  for (const rec of f.chains) {
    assertEquals(rec.deleted, false);
    if (rec.insertPayload !== null) {
      assertEquals(rec.insertPayload.user_id, 'u-1');
    }
  }
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    2,
  );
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
    author: 'assistant',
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
