// Behavioral tests for the function-side `rules` combination tool
// (venice/tools/rules.ts) - the skills_tool.test.ts stub shape: a
// fake admin client whose .from('rules') chains record every filter,
// patch, and payload, plus an .rpc queue for the nearest/adjust/stamp
// RPCs. Asserts the exact query shapes (b-strict user_id discipline,
// the quoted search pattern, last_author stamping, changelog
// inserts) with no network and no Supabase.
//
// localEmbed is exercised for real against a FAKE Supabase global
// (the module reads Supabase.ai.Session lazily, so injecting the
// global before the first call works): a deterministic per-input
// vector, so identical situation texts produce identical embeddings
// and the dedup-hit path is drivable in a bare deno test.

import { assert, assertEquals, assertRejects } from '@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ToolContext } from '../venice/performToolCall.ts';
import { rulesTool } from '../venice/tools/rules.ts';

// --- the Supabase.ai global fake (module-level: localEmbed caches the
// session, so the fake must be installed before the first call and
// stay deterministic for the whole file; `embedMode` flips run() to
// reject for the D5 embed-failure test, since a cached session cannot
// be swapped out later) ---
const EMBED_INPUTS: string[] = [];
let embedMode: 'ok' | 'fail' = 'ok';
// deno-lint-ignore no-explicit-any
(globalThis as any).Supabase = {
  ai: {
    Session: class {
      run(input: string) {
        if (embedMode === 'fail') return Promise.reject(new Error('embed down'));
        EMBED_INPUTS.push(input);
        // Deterministic 384-dim vector derived from the input length,
        // normalized-ish; the tool only cares that the same input
        // yields the same vector.
        return Promise.resolve(
          Array.from({ length: 384 }, (_, i) => ((input.length % 7) + i) / 4096),
        );
      }
    },
  },
};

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
  maybeRow?: Record<string, unknown> | null;
  listRows?: Record<string, unknown>[];
  searchRows?: Record<string, unknown>[];
  deleteRows?: Record<string, unknown>[];
  insertRow?: Record<string, unknown> | null;
  // Queued results for admin.rpc calls in order:
  // rules_nearest_by_statement / rules_adjust_confidence /
  // rules_stamp_fires.
  rpcResults?: Array<{ data: unknown; error: unknown }>;
}

interface Fake {
  ctx: ToolContext;
  chains: ChainRecord[];
  rpcCalls: Array<{ rpc: string; args: Record<string, unknown> }>;
  changelogInserts: Array<Record<string, unknown>>;
}

function fake(config: StubConfig = {}): Fake {
  const chains: ChainRecord[] = [];
  const rpcCalls: Array<{ rpc: string; args: Record<string, unknown> }> = [];
  const changelogInserts: Array<Record<string, unknown>> = [];
  let rpcIndex = 0;

  const adminClient = {
    from: (table: string) => {
      if (table !== 'rules' && table !== 'rules_changelog') {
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
      c.update = (patch: Record<string, unknown>) => {
        rec.updatePatch = patch;
        return c;
      };
      c.insert = (payload: Record<string, unknown>) => {
        rec.insertPayload = payload;
        // The changelog table's inserts are the fixture the
        // changelog assertions read; rules inserts stay on the chain.
        if (table === 'rules_changelog') changelogInserts.push(payload);
        return c;
      };
      c.delete = () => {
        rec.deleted = true;
        return c;
      };
      c.maybeSingle = () =>
        Promise.resolve({ data: config.maybeRow ?? null, error: null });
      c.single = () =>
        Promise.resolve({ data: config.insertRow ?? null, error: null });
      c.then = (
        res: (v: unknown) => unknown,
        rej?: (e: unknown) => unknown,
      ) => {
        let data: unknown[];
        if (rec.deleted) data = config.deleteRows ?? [];
        else if (rec.orClause !== null) data = config.searchRows ?? [];
        else data = config.listRows ?? [];
        return Promise.resolve({ data, error: null }).then(res, rej);
      };
      return c;
    },
    rpc: (rpc: string, args: Record<string, unknown>) => {
      rpcCalls.push({ rpc, args });
      const result =
        config.rpcResults?.[rpcIndex] ?? { data: null, error: null };
      rpcIndex += 1;
      return Promise.resolve(result);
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
    rpcCalls,
    changelogInserts,
  };
}

const FULL_ROW = {
  id: 'r-1',
  statement: 'lead with the diff',
  situation: 'when I ask for code',
  rationale: 'Jeff corrected a prose-first answer',
  enabled: true,
  confidence: 0.5,
  confirm_count: 0,
  disconfirm_count: 0,
  fire_count: 0,
  last_fired_at: null,
  last_author: 'user',
  status: 'active',
  created_at: '2026-12-16T00:00:00Z',
  updated_at: '2026-12-16T00:00:00Z',
};

// --- validation -----------------------------------------------------------

Deno.test('per-op validation: required fields, unknown op, all problems in one pass', async () => {
  const f = fake();
  const err = await assertRejects(() =>
    rulesTool.execute({ op: 'save' }, f.ctx)
  );
  // One pass, both problems named (the ArgErrors contract).
  assert(String(err).includes('statement is required'));
  assert(String(err).includes('situation is required'));
  await assertRejects(
    () => rulesTool.execute({ op: 'confirm', id: 'r-1' }, f.ctx),
    Error,
    'requires a message',
  );
  await assertRejects(
    () => rulesTool.execute({ op: 'explode' }, f.ctx),
    Error,
    'op must be one of',
  );
  await assertRejects(
    () => rulesTool.execute({ op: 'get' }, f.ctx),
    Error,
    'get requires a rule id',
  );
});

Deno.test('char limits report the actual length so the fix is obvious', async () => {
  const f = fake();
  const err = await assertRejects(() =>
    rulesTool.execute(
      { op: 'save', statement: 'x'.repeat(401), situation: 's' },
      f.ctx,
    )
  );
  assert(String(err).includes('(got 401)'));
});

// --- save-create ------------------------------------------------------------

Deno.test('save create: dedup hit is a NO-OP - returns the existing rule, inserts nothing, moves confidence', async () => {
  const f = fake({
    // The nearest RPC reports a 0.87 centered cosine - well over the
    // 0.50 bar.
    rpcResults: [{ data: [{ id: 'r-1', cosine: 0.87 }], error: null }],
    maybeRow: FULL_ROW,
  });
  const result = (await rulesTool.execute(
    {
      op: 'save',
      statement: 'lead with the diff',
      situation: 'when I ask for code',
      rationale: 'repeat of an existing rule',
    },
    f.ctx,
  )) as Record<string, unknown>;
  assertEquals(result.dedup_hit, true);
  assertEquals(result.id, 'r-1');
  // No insert, no adjust, no stamp, no changelog - a duplicate save
  // is not evidence (D5), it is noise.
  const writeChains = f.chains.filter(
    (ch) => ch.insertPayload !== null || ch.updatePatch !== null || ch.deleted,
  );
  assertEquals(writeChains.length, 0);
  assertEquals(
    f.rpcCalls.some((c) => c.rpc === 'rules_adjust_confidence'),
    false,
  );
  assertEquals(
    f.rpcCalls.some((c) => c.rpc === 'rules_stamp_fires'),
    false,
  );
  assertEquals(f.changelogInserts.length, 0);
  // The embed input is the situation text VERBATIM (the D6 shared-space
  // rule).
  assertEquals(EMBED_INPUTS[0], 'when I ask for code');
});

Deno.test('save create: a below-threshold nearest inserts and stamps last_author assistant', async () => {
  const f = fake({
    rpcResults: [{ data: [{ id: 'r-9', cosine: 0.3 }], error: null }],
    insertRow: { ...FULL_ROW, last_author: 'assistant' },
  });
  const result = (await rulesTool.execute(
    {
      op: 'save',
      statement: 'lead with the diff',
      situation: 'when I ask for Go code',
      rationale: 'r',
    },
    f.ctx,
  )) as Record<string, unknown>;
  assertEquals(result.last_author, 'assistant');
  const insert = f.chains.find((ch) => ch.insertPayload !== null);
  assert(insert !== undefined);
  assertEquals(insert.insertPayload!.user_id, 'u-1');
  assertEquals(insert.insertPayload!.last_author, 'assistant');
  // The saved row ships a NULL embedding (the backfill owns the
  // null->vector transition) - the create embed is for the CHECK only.
  assertEquals('embedding' in (insert.insertPayload as object), false);
  // The create lands a changelog row.
  assertEquals(f.changelogInserts.length, 1);
  assertEquals(f.changelogInserts[0].kind, 'create');
  // A create stamps known-empty before + the inserted length after
  // (the memory/wiki size-delta contract).
  assertEquals(f.changelogInserts[0].chars_before, 0);
  assertEquals(f.changelogInserts[0].chars_after, FULL_ROW.statement.length);
});

Deno.test('save create: a dedup hit on a PENDING row PROMOTES it - status flips, changelog records it, nothing else moves', async () => {
  // The promote path: the matched row is a mined candidate awaiting
  // review; the live save is the stronger evidence.
  const f = fake({
    rpcResults: [{ data: [{ id: 'r-1', cosine: 0.87 }], error: null }],
    maybeRow: { ...FULL_ROW, status: 'pending' },
  });
  const result = (await rulesTool.execute(
    {
      op: 'save',
      statement: 'lead with the diff',
      situation: 'when I ask for code',
      rationale: 'the user just said it live',
    },
    f.ctx,
  )) as Record<string, unknown>;
  assertEquals(result.dedup_hit, true);
  assertEquals(result.promoted, true);
  // The update chain carried ONLY the status flip: no content field,
  // no last_author stamp (the signal-ops contract).
  const updateChain = f.chains.find((ch) => ch.updatePatch !== null);
  assert(updateChain !== undefined);
  assertEquals(updateChain.updatePatch, { status: 'active' });
  // The promotion lands an update-kind changelog row (the op-to-changelog
  // mapping's one new entry).
  assertEquals(f.changelogInserts.length, 1);
  assertEquals(f.changelogInserts[0].kind, 'update');
  assert(
    String(f.changelogInserts[0].message).includes('Promoted pending candidate'),
  );
  // A promotion stamps the candidate's length on BOTH sides: the
  // size is known and unchanged (status-only change).
  assertEquals(f.changelogInserts[0].chars_before, FULL_ROW.statement.length);
  assertEquals(f.changelogInserts[0].chars_after, FULL_ROW.statement.length);
  // Confidence never moves on a dedup hit - promotion is status-only.
  assertEquals(
    f.rpcCalls.some((c) => c.rpc === 'rules_adjust_confidence'),
    false,
  );
});

Deno.test('save create: a dedup hit on a DECLINED row is a permanent no-op - never promotes, never captures', async () => {
  const f = fake({
    rpcResults: [{ data: [{ id: 'r-1', cosine: 0.87 }], error: null }],
    maybeRow: { ...FULL_ROW, status: 'declined' },
  });
  const result = (await rulesTool.execute(
    {
      op: 'save',
      statement: 'lead with the diff',
      situation: 'when I ask for code',
      rationale: 'the user said it again',
    },
    f.ctx,
  )) as Record<string, unknown>;
  // Returned untouched: no promotion, no changelog, no insert.
  assertEquals(result.dedup_hit, true);
  assertEquals(result.promoted, undefined);
  const writeChains = f.chains.filter(
    (ch) => ch.insertPayload !== null || ch.updatePatch !== null || ch.deleted
  );
  assertEquals(writeChains.length, 0);
  assertEquals(f.changelogInserts.length, 0);
});

Deno.test('save create: the embed-failure path saves WITHOUT the dedup check (D5 policy)', async () => {
  // Flip the fake session to rejecting: localEmbed caches its session
  // instance, so the failure mode is a mode flag on the fake, not a
  // global swap. The save must proceed (accepted twin risk), the
  // nearest RPC must never run, and the row still lands.
  embedMode = 'fail';
  try {
    const f = fake({ insertRow: FULL_ROW });
    const result = (await rulesTool.execute(
      { op: 'save', statement: 's', situation: 's', rationale: null },
      f.ctx,
    )) as Record<string, unknown>;
    assertEquals(result.id, 'r-1');
    assertEquals(
      f.rpcCalls.some((c) => c.rpc === 'rules_nearest_by_statement'),
      false,
    );
    const insert = f.chains.find((ch) => ch.insertPayload !== null);
    assert(insert !== undefined);
  } finally {
    embedMode = 'ok';
  }
});

// --- save-update ------------------------------------------------------------

Deno.test('save update: patches only the named fields, stamps assistant, logs the update', async () => {
  const f = fake({ maybeRow: { ...FULL_ROW, statement: 'new wording' } });
  const result = (await rulesTool.execute(
    { op: 'save', id: 'r-1', statement: 'new wording' },
    f.ctx,
  )) as Record<string, unknown>;
  const update = f.chains.find((ch) => ch.updatePatch !== null);
  assert(update !== undefined);
  assertEquals(update.updatePatch, {
    statement: 'new wording',
    last_author: 'assistant',
  });
  assertEquals(update.eqFilters, [['id', 'r-1'], ['user_id', 'u-1']]);
  assertEquals(result.statement, 'new wording');
  const log = f.changelogInserts[0];
  assertEquals(log.kind, 'update');
  // The sizes stamp from a pre-read that lands BEFORE the update
  // chain. The fake returns the same row for both reads, so before
  // equals after here - the pin is that both sides carry real values.
  assertEquals(log.chars_before, 'new wording'.length);
  assertEquals(log.chars_after, 'new wording'.length);
  const preRead = f.chains.findIndex((ch) => ch.selectCols === 'statement');
  const updateAt = f.chains.findIndex((ch) => ch.updatePatch !== null);
  assert(preRead !== -1);
  assert(updateAt !== -1);
  assert(preRead < updateAt, 'the prior-length read must precede the update');
});

// --- signals ------------------------------------------------------------------

Deno.test('confirm: routes through the adjust RPC (b-strict), logs the signal with the message', async () => {
  const f = fake({
    rpcResults: [{ data: { confidence: 0.58, confirm_count: 1, disconfirm_count: 0 }, error: null }],
    maybeRow: FULL_ROW,
  });
  const result = (await rulesTool.execute(
    { op: 'confirm', id: 'r-1', message: 'user said "exactly like that"' },
    f.ctx,
  )) as Record<string, unknown>;
  assertEquals(result.confidence, 0.58);
  const call = f.rpcCalls.find((c) => c.rpc === 'rules_adjust_confidence');
  assert(call !== undefined);
  assertEquals(call.args, { p_rule_id: 'r-1', p_signal: 'confirm', p_user_id: 'u-1' });
  const log = f.changelogInserts[0];
  assertEquals(log.kind, 'confirm');
  assertEquals(log.message, 'user said "exactly like that"');
  // Signals change no content: the sizes land null (unknown, not
  // zero - the appendChangelog `?? null` coercion).
  assertEquals(log.chars_before, null);
  assertEquals(log.chars_after, null);
  // Signal ops change no content: no update chain with last_author.
  assertEquals(
    f.chains.some((ch) => ch.updatePatch !== null),
    false,
  );
});

Deno.test('disconfirm on an unknown id is an agent-readable error (the re-find recovery)', async () => {
  const f = fake({ rpcResults: [{ data: null, error: null }] });
  await assertRejects(
    () => rulesTool.execute({ op: 'disconfirm', id: 'r-404', message: 'm' }, f.ctx),
    Error,
    'op=list',
  );
});

// --- delete -------------------------------------------------------------------

Deno.test('delete: snapshots the statement, logs with rule_id null, reports honestly', async () => {
  const f = fake({
    maybeRow: { statement: FULL_ROW.statement },
    deleteRows: [{ id: 'r-1' }],
  });
  const result = (await rulesTool.execute(
    { op: 'delete', id: 'r-1', message: 'no longer applies' },
    f.ctx,
  )) as Record<string, unknown>;
  assertEquals(result.deleted, true);
  const del = f.chains.find((ch) => ch.deleted);
  assert(del !== undefined);
  assertEquals(del.eqFilters, [['id', 'r-1'], ['user_id', 'u-1']]);
  const log = f.changelogInserts[0];
  assertEquals(log.kind, 'delete');
  assertEquals(log.rule_id, null, 'the row is gone; the log survives');
  assertEquals(log.statement_at_change, FULL_ROW.statement);
  // A delete stamps the doomed statement's length before, known-empty
  // after.
  assertEquals(log.chars_before, FULL_ROW.statement.length);
  assertEquals(log.chars_after, 0);

  const miss = fake({ maybeRow: null, deleteRows: [] });
  const notDeleted = (await rulesTool.execute(
    { op: 'delete', id: 'r-404', message: 'm' },
    miss.ctx,
  )) as Record<string, unknown>;
  assertEquals(notDeleted.deleted, false);
});

// --- reads ----------------------------------------------------------------------

Deno.test('search builds the quoted three-column logic tree, scoped to the owner, capped at 20', async () => {
  const f = fake({ searchRows: [FULL_ROW] });
  const result = (await rulesTool.execute(
    { op: 'search', query: 'code, diff' },
    f.ctx,
  )) as Record<string, unknown>;
  const chain = f.chains[0];
  assert(chain.orClause !== null);
  assert(chain.orClause.includes('"%code, diff%"'));
  assertEquals(chain.eqFilters, [['user_id', 'u-1']]);
  assertEquals(chain.limitArg, 20);
  assertEquals((result.rules as unknown[]).length, 1);
});

Deno.test('list orders created_at desc (rules have no name key)', async () => {
  const f = fake({ listRows: [FULL_ROW] });
  await rulesTool.execute({ op: 'list' }, f.ctx);
  const chain = f.chains[0];
  assertEquals(chain.orderArgs, [['created_at', { ascending: false }]]);
});

Deno.test('get by id reports found false on a miss (never a silent success)', async () => {
  const f = fake({ maybeRow: null });
  const result = (await rulesTool.execute({ op: 'get', id: 'r-404' }, f.ctx)) as Record<string, unknown>;
  assertEquals(result.found, false);
});
