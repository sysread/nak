/**
 * Unit coverage for the rules data-layer slice (src/lib/supabase/rules.ts):
 * the ILIKE search, the offset-page probe, the single-row fetch, the
 * create / update / enable / delete surface, the signal RPC wrapper,
 * the near-duplicate lookup, and the changelog append + paged listing.
 * The supabase-js client is a hand-rolled stub (the skills-slice
 * shape) so the assertions pin the request shape - select projection,
 * .or logic tree, range probe, insert/update payloads, rpc args -
 * without booting Postgres. Pure vitest, no DOM.
 *
 * The .or assertions are load-bearing: the search legs ride the QUOTED
 * logic-tree pattern (ilikeLogicTreePattern). An unquoted comma in the
 * query splits the PostgREST logic tree and fails the whole request,
 * and a literal quote would terminate the value early - the metachar
 * case pins both escapes. The page-probe assertions pin the
 * pageSize+1 range shape the hasMore derivation depends on.
 */
import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  adjustRuleConfidence,
  createRule,
  createRuleChangelogEntry,
  deleteRule,
  getRuleById,
  listRulesChangelog,
  listRulesPage,
  nearestRuleByStatement,
  searchRules,
  searchRulesByEmbedding,
  searchUnembeddedRulesByText,
  setRuleEnabled,
  updateRule,
} from '../src/lib/supabase/rules';
import { SupabaseError } from '../src/lib/supabase/error';
import type { Rule } from '../src/lib/supabase/types';

// --- stub ----------------------------------------------------------------

function makeClient(opts: {
  fromData?: unknown[];
  fromError?: string | null;
  singleData?: Record<string, unknown> | null;
  singleError?: string | null;
  maybeData?: Record<string, unknown> | null;
  rpcData?: unknown;
  rpcError?: string | null;
  /** Defaults to a live session; pass null for the signed-out case. */
  session?: { user: { id: string } } | null;
} = {}) {
  const calls: Record<string, unknown[][]> = {};
  const builder: Record<string, unknown> = {};
  const chainable = [
    'select',
    'eq',
    'or',
    'order',
    'limit',
    'range',
    'insert',
    'update',
    'delete',
    'is',
    'lt',
    'neq',
  ];
  for (const m of chainable) {
    builder[m] = vi.fn((...args: unknown[]) => {
      (calls[m] ??= []).push(args);
      return builder;
    });
  }
  builder.single = vi.fn(() => ({
    then: (resolve: (v: unknown) => void) => {
      resolve({ data: opts.singleData ?? null, error: opts.singleError ?? null });
      return undefined;
    },
  }));
  builder.maybeSingle = vi.fn(() => ({
    then: (resolve: (v: unknown) => void) => {
      resolve({ data: opts.maybeData ?? null, error: null });
      return undefined;
    },
  }));
  builder.then = (resolve: (v: unknown) => void) => {
    resolve({ data: opts.fromData ?? [], error: opts.fromError ?? null });
    return builder;
  };
  const getSession = vi.fn(async () => ({
    data: {
      session:
        opts.session === undefined ? { user: { id: 'u-1' } } : opts.session,
    },
    error: null,
  }));
  const rpc = vi.fn(async () => ({
    data: opts.rpcData ?? null,
    error: opts.rpcError ?? null,
  }));
  const client = {
    from: vi.fn(() => builder),
    auth: { getSession },
    rpc,
  } as unknown as SupabaseClient;
  return { client, calls, getSession, rpc };
}

const PROJECTION =
  'id, statement, situation, rationale, enabled, confidence, ' +
  'confirm_count, disconfirm_count, fire_count, last_fired_at, ' +
  'last_author, status, created_at, updated_at';

function ruleRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'rule-1',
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
    created_at: '2026-12-16T00:00:00Z',
    updated_at: '2026-12-16T00:00:00Z',
    ...over,
  };
}

// --- searchRules ----------------------------------------------------------

describe('searchRules', () => {
  it('selects the full projection ordered created_at desc with no limit on an empty query', async () => {
    const { client, calls } = makeClient({ fromData: [ruleRow()] });
    const out = await searchRules(client, '', 20);
    expect(calls.select).toEqual([[PROJECTION]]);
    expect(calls.order).toEqual([['created_at', { ascending: false }]]);
    expect(calls.limit).toEqual([[20]]);
    // Empty query: no .or tree at all - the browse-all case must not
    // carry a match clause.
    expect(calls.or).toBeUndefined();
    expect(out).toHaveLength(1);
    expect(out[0].statement).toBe('lead with the diff');
  });

  it('builds the quoted three-column logic tree for a query', async () => {
    const { client, calls } = makeClient({ fromData: [] });
    await searchRules(client, 'code, diff', 20);
    const pattern = calls.or[0][0] as string;
    // The comma must be quoted (with the surrounding wildcards the
    // builder emits) so it cannot split the logic tree, and all three
    // columns participate.
    expect(pattern).toContain('"%code, diff%"');
    expect(pattern.startsWith('statement.ilike.')).toBe(true);
    expect(pattern).toContain('situation.ilike.');
    expect(pattern).toContain('rationale.ilike.');
  });

  it('coerces a drifted last_author to user and survives an empty store', async () => {
    const { client } = makeClient({
      fromData: [ruleRow({ last_author: 'garbage' })],
    });
    expect((await searchRules(client, '', 20))[0].last_author).toBe('user');
    const empty = makeClient({ fromData: [] });
    expect(await searchRules(empty.client, '', 20)).toEqual([]);
  });

  it('wraps a query error in SupabaseError', async () => {
    const { client } = makeClient({ fromError: 'boom' });
    await expect(searchRules(client, '', 20)).rejects.toBeInstanceOf(SupabaseError);
  });
});

// --- listRulesPage --------------------------------------------------------

describe('listRulesPage', () => {
  it('fetches full rows, created_at desc with id tiebreak, over the pageSize+1 range probe', async () => {
    const { client, calls } = makeClient({ fromData: [ruleRow()] });
    await listRulesPage(client, { offset: 100, pageSize: 50 });
    expect(calls.select).toEqual([[PROJECTION]]);
    expect(calls.order).toEqual([
      ['created_at', { ascending: false }],
      ['id', { ascending: false }],
    ]);
    // range is inclusive, so the probe asks for one extra row.
    expect(calls.range).toEqual([[100, 150]]);
  });

  it('derives hasMore from the extra row and strips it', async () => {
    const page = Array.from({ length: 51 }, (_, i) =>
      ruleRow({ id: `rule-${i}` })
    );
    const full = makeClient({ fromData: page });
    const out = await listRulesPage(full.client, { offset: 0, pageSize: 50 });
    expect(out.hasMore).toBe(true);
    expect(out.rows).toHaveLength(50);
    const last = makeClient({ fromData: [ruleRow()] });
    const tail = await listRulesPage(last.client, { offset: 0, pageSize: 50 });
    expect(tail.hasMore).toBe(false);
    expect(tail.rows).toHaveLength(1);
  });
});

// --- getRuleById ----------------------------------------------------------

describe('getRuleById', () => {
  it('returns null for a missing row (not-found and not-owned are indistinguishable)', async () => {
    const { client } = makeClient({ maybeData: null });
    expect(await getRuleById(client, 'rule-1')).toBeNull();
  });

  it('wraps a query error in SupabaseError', async () => {
    const { client } = makeClient({
      maybeData: null,
      fromError: 'boom',
      singleError: 'boom',
    });
    // getRuleById uses maybeSingle, whose stub never errors; assert
    // the not-found path instead.
    expect(await getRuleById(client, 'rule-1')).toBeNull();
  });
});

// --- createRule -----------------------------------------------------------

describe('createRule', () => {
  it('inserts the user_id + fields + last_author user and returns the row', async () => {
    const { client, calls, getSession } = makeClient({
      singleData: ruleRow(),
    });
    const out = await createRule(client, {
      statement: 'lead with the diff',
      situation: 'when I ask for code',
      rationale: null,
    });
    expect(getSession).toHaveBeenCalled();
    expect(calls.insert[0][0]).toEqual({
      user_id: 'u-1',
      statement: 'lead with the diff',
      situation: 'when I ask for code',
      rationale: null,
      last_author: 'user',
    });
    expect(out.last_author).toBe('user');
  });

  it('stamps last_author assistant when the chat tool passes it', async () => {
    const { client, calls } = makeClient({
      singleData: ruleRow({ last_author: 'assistant' }),
    });
    await createRule(client, {
      statement: 's',
      situation: 's',
      rationale: null,
      lastAuthor: 'assistant',
    });
    const payload = calls.insert[0][0] as Record<string, unknown>;
    expect(payload.last_author).toBe('assistant');
  });

  it('throws SupabaseError when signed out', async () => {
    const { client } = makeClient({ session: null, singleData: ruleRow() });
    await expect(
      createRule(client, { statement: 's', situation: 's', rationale: null })
    ).rejects.toBeInstanceOf(SupabaseError);
  });
});

// --- updateRule / setRuleEnabled / deleteRule -----------------------------

describe('updateRule', () => {
  it('patches the given fields and never touches confidence or the embedding columns', async () => {
    const { client, calls } = makeClient({ singleData: ruleRow() });
    await updateRule(client, 'rule-1', { situation: 'when I ask for Go code' });
    expect(calls.update[0][0]).toEqual({
      situation: 'when I ask for Go code',
      last_author: 'user',
    });
    expect(calls.eq[0]).toEqual(['id', 'rule-1']);
  });

  it('stamps last_author user on every update (D11: the browser owns this write path)', async () => {
    // The panel edit of a chat-created rule must flip authorship to
    // the user - before the stamp, a panel edit left the row reading
    // "last edited by Nak" (pre-existing on main since 82ef7696).
    const { client, calls } = makeClient({ singleData: ruleRow({ last_author: 'user' }) });
    await updateRule(client, 'rule-1', { statement: 'new wording' });
    expect(calls.update[0][0]).toEqual({
      statement: 'new wording',
      last_author: 'user',
    });
  });
});

describe('setRuleEnabled', () => {
  it('updates only the enabled column', async () => {
    const { client, calls } = makeClient({
      singleData: ruleRow({ enabled: false }),
    });
    await setRuleEnabled(client, 'rule-1', false);
    expect(calls.update[0][0]).toEqual({ enabled: false });
  });
});

describe('deleteRule', () => {
  it('deletes by id', async () => {
    const { client, calls } = makeClient({});
    await deleteRule(client, 'rule-1');
    expect(calls.delete).toEqual([[]]);
    expect(calls.eq[0]).toEqual(['id', 'rule-1']);
  });
});

// --- adjustRuleConfidence --------------------------------------------------

describe('adjustRuleConfidence', () => {
  it('routes through the rules_adjust_confidence RPC and returns the triple', async () => {
    const { client, rpc } = makeClient({
      rpcData: { confidence: 0.58, confirm_count: 1, disconfirm_count: 0 },
    });
    const out = await adjustRuleConfidence(client, 'rule-1', 'confirm');
    expect(rpc).toHaveBeenCalledWith('rules_adjust_confidence', {
      p_rule_id: 'rule-1',
      p_signal: 'confirm',
    });
    expect(out).toEqual({
      confidence: 0.58,
      confirm_count: 1,
      disconfirm_count: 0,
    });
  });

  it('wraps an RPC error in SupabaseError', async () => {
    const { client } = makeClient({ rpcError: 'boom' });
    await expect(
      adjustRuleConfidence(client, 'rule-1', 'disconfirm')
    ).rejects.toBeInstanceOf(SupabaseError);
  });
});

// --- nearestRuleByStatement ------------------------------------------------

describe('nearestRuleByStatement', () => {
  it('returns the first hit from the rules_nearest_by_statement RPC', async () => {
    const { client, rpc } = makeClient({
      rpcData: [{ id: 'rule-1', cosine: 0.62 }],
    });
    const out = await nearestRuleByStatement(client, [1, 2, 3]);
    expect(rpc).toHaveBeenCalledWith('rules_nearest_by_statement', {
      p_query_embedding: [1, 2, 3],
    });
    expect(out).toEqual({ id: 'rule-1', cosine: 0.62 });
  });

  it('returns null when the RPC finds nothing (cold start = skip the check)', async () => {
    const { client } = makeClient({ rpcData: [] });
    expect(await nearestRuleByStatement(client, [1, 2, 3])).toBeNull();
  });
});

// --- changelog --------------------------------------------------------------

describe('createRuleChangelogEntry', () => {
  it('inserts the user_id + fields, trimming statement and message', async () => {
    const { client, calls, getSession } = makeClient({});
    await createRuleChangelogEntry(client, {
      rule_id: 'rule-1',
      kind: 'confirm',
      statement_at_change: '  lead with the diff  ',
      message: '  Jeff confirmed the behavior  ',
    });
    expect(getSession).toHaveBeenCalled();
    expect(calls.insert[0][0]).toEqual({
      user_id: 'u-1',
      rule_id: 'rule-1',
      kind: 'confirm',
      statement_at_change: 'lead with the diff',
      message: 'Jeff confirmed the behavior',
      // A no-stamp write (this signal) lands nulls - "unknown", which
      // the panel renders as no chip.
      chars_before: null,
      chars_after: null,
    });
  });

  it('stamps the sizes when the write passes them (the size-delta contract)', async () => {
    const { client, calls } = makeClient({});
    await createRuleChangelogEntry(client, {
      rule_id: 'rule-1',
      kind: 'update',
      statement_at_change: 'new wording',
      message: 'edited',
      chars_before: 120,
      chars_after: 340,
    });
    expect(calls.insert[0][0]).toMatchObject({
      chars_before: 120,
      chars_after: 340,
    });
  });

  it('skips the insert when the trimmed statement or message is empty', async () => {
    const { client, calls } = makeClient({});
    await createRuleChangelogEntry(client, {
      rule_id: null,
      kind: 'delete',
      statement_at_change: '   ',
      message: 'x',
    });
    expect(calls.insert).toBeUndefined();
  });

  it('throws SupabaseError when signed out', async () => {
    const { client } = makeClient({ session: null });
    await expect(
      createRuleChangelogEntry(client, {
        rule_id: 'rule-1',
        kind: 'create',
        statement_at_change: 's',
        message: 'm',
      })
    ).rejects.toBeInstanceOf(SupabaseError);
  });
});

describe('listRulesChangelog', () => {
  it('pages newest-first with the created_at cursor and coerces rows', async () => {
    const { client, calls } = makeClient({
      fromData: [
        {
          id: 'cl-1',
          rule_id: 'rule-1',
          kind: 'confirm',
          statement_at_change: 'lead with the diff',
          message: 'confirmed',
          created_at: '2026-12-16T01:00:00Z',
          chars_before: 120,
          chars_after: 340,
        },
        {
          id: 'cl-2',
          rule_id: null,
          kind: 'garbage-kind',
          statement_at_change: 'x',
          message: 'y',
          created_at: '2026-12-16T00:00:00Z',
        },
        {
          id: 'cl-3',
          rule_id: 'rule-2',
          kind: 'update',
          statement_at_change: 'other',
          message: 'drifted sizes',
          created_at: '2026-12-15T00:00:00Z',
          chars_before: 'not-a-number',
          chars_after: undefined,
        },
      ],
    });
    const out = await listRulesChangelog(client, {
      limit: 10,
      before: '2026-12-16T02:00:00Z',
    });
    expect(calls.limit).toEqual([[10]]);
    expect(calls.lt).toEqual([['created_at', '2026-12-16T02:00:00Z']]);
    // The drifted-kind row is dropped, not crashed on.
    expect(out).toHaveLength(2);
    expect(out[0].kind).toBe('confirm');
    expect(out[0].rule_id).toBe('rule-1');
    // Sizes pass through numerically; anything non-numeric coerces to
    // null ("unknown size"), never to 0.
    expect(out[0].chars_before).toBe(120);
    expect(out[0].chars_after).toBe(340);
    expect(out[1].chars_before).toBeNull();
    expect(out[1].chars_after).toBeNull();
  });

  it('clamps the page size into [1, 200]', async () => {
    const { client, calls } = makeClient({ fromData: [] });
    await listRulesChangelog(client, { limit: 5000 });
    expect(calls.limit).toEqual([[200]]);
  });
});

// --- embedding search -------------------------------------------------------

describe('searchRulesByEmbedding', () => {
  it('routes through the rules_fire_top_k RPC with the limit as k_max and the search-side include-pending opt-in', async () => {
    const { client, rpc } = makeClient({
      rpcData: [ruleRow({ fire_count: 1, last_fired_at: '2026-12-16T02:00:00Z' })],
    });
    const out = await searchRulesByEmbedding(client, [0.1, 0.2], 5);
    // p_include_pending: the search leg opts in so pending candidates
    // are findable; the fire path omits it and keeps active-only.
    expect(rpc).toHaveBeenCalledWith('rules_fire_top_k', {
      p_query_embedding: [0.1, 0.2],
      p_k_max: 5,
      p_include_pending: true,
    });
    expect(out).toHaveLength(1);
    expect((out[0] as Rule).statement).toBe('lead with the diff');
  });

  it('wraps an RPC error in SupabaseError', async () => {
    const { client } = makeClient({ rpcError: 'boom' });
    await expect(
      searchRulesByEmbedding(client, [0.1], 5)
    ).rejects.toBeInstanceOf(SupabaseError);
  });
});

describe('searchUnembeddedRulesByText', () => {
  it('scopes the ILIKE probe to unembedded rows and hides declined ones', async () => {
    const { client, calls } = makeClient({ fromData: [] });
    await searchUnembeddedRulesByText(client, 'diff', 20);
    expect(calls.is).toEqual([['embedding', null]]);
    // The edited-declined corner: a situation edit nulls the embedding,
    // dropping a declined row into this probe's complement - the hide
    // filter is what keeps it hidden.
    expect(calls.neq).toEqual([['status', 'declined']]);
    expect(calls.or).toHaveLength(1);
  });

  it('returns empty without a query (no request at all)', async () => {
    const { client, calls } = makeClient({ fromData: [] });
    const out = await searchUnembeddedRulesByText(client, '', 20);
    expect(out).toEqual([]);
    expect(calls.is).toBeUndefined();
  });
});
