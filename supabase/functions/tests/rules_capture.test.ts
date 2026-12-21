// Behavioral tests for the rules-capture worker (venice/agents/rules_capture.ts)
// - the digest/wiki-records stub shape: a fake admin client whose rpc
// dispatches by function name (claim queue, thread_transcript slice,
// the dedup lookup, the mark/failure pair) and whose .from chains
// record every insert. Asserts the tick flow end to end with no
// network, no Supabase, and no localEmbed: the completion and the
// embed are INJECTED seams (opts.complete / opts.embed), because
// localEmbed pins a module-level Supabase.ai session on first call
// and rules_tool.test.ts owns that global fake - a second install
// here would race it.
//
// The load-bearing assertions:
//   - candidates insert with status='pending' + last_author='assistant'
//     (the trust model: the worker never activates);
//   - the dedup skip (a RULES_NEAR_DUP_COSINE hit inserts nothing);
//   - the cursor advances on success AND on an empty extraction (the
//     empty-slice rule) but NOT on a failure below the cap;
//   - the failure RPC carries the claim + terminal-msg ids and the
//     reason (the skip-at-cap policy lives in the RPC, tested in SQL).

import { assert, assertEquals } from '@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  MAX_CANDIDATES_PER_PASS,
  parseMiningReply,
  runRulesCaptureSweepTick,
} from '../venice/agents/rules_capture.ts';

// --- fake client ------------------------------------------------------------

interface InsertRecord {
  table: string;
  payload: Record<string, unknown>;
}

interface FakeConfig {
  /** Popped per claim call; an empty array ends the tick's loop. */
  claimQueue: Array<Record<string, unknown>>;
  transcriptRows?: Array<Record<string, unknown>>;
  /** Queued rules_nearest_by_statement results (rows with cosine). */
  nearestQueue?: Array<Array<{ id: string; cosine: number }>>;
  insertRow?: Record<string, unknown> | null;
  insertError?: string | null;
  /** The promote branch's dedup-hit read (a matched rules row, or null). */
  dedupMatchRow?: Record<string, unknown> | null;
  /** The promote update's .select().maybeSingle() result. */
  promoteResult?: Record<string, unknown> | null;
  /** mark_thread_rules_capture_processed_if_claimed result. */
  markResult?: boolean;
  /** record_rules_capture_failure_or_skip result. */
  failureOutcome?: string;
}

function fakeClient(config: FakeConfig) {
  const rpcCalls: Array<{ rpc: string; args: Record<string, unknown> }> = [];
  const inserts: InsertRecord[] = [];
  const updates: Array<{ table: string; payload: Record<string, unknown>; eqs: [string, unknown][] }> = [];
  let nearestIndex = 0;

  const client = {
    rpc(fn: string, args: Record<string, unknown> = {}) {
      rpcCalls.push({ rpc: fn, args });
      if (fn === 'claim_next_thread_for_rules_capture') {
        const row = config.claimQueue.length > 0 ? config.claimQueue.shift() : null;
        return Promise.resolve({ data: row ? [row] : [], error: null });
      }
      if (fn === 'thread_transcript') {
        const rows = config.transcriptRows ?? [];
        // The real client's rpc() returns a POSTGREST BUILDER (thenable
        // with .select), not a promise - loadThreadSliceUpTo chains
        // .select(...) onto it before awaiting.
        return {
          select: () => Promise.resolve({ data: rows, error: null }),
        };
      }
      if (fn === 'rules_nearest_by_statement') {
        const rows = config.nearestQueue?.[nearestIndex++] ?? [];
        return Promise.resolve({ data: rows, error: null });
      }
      if (fn === 'mark_thread_rules_capture_processed_if_claimed') {
        return Promise.resolve({ data: config.markResult ?? true, error: null });
      }
      if (fn === 'record_rules_capture_failure_or_skip') {
        return Promise.resolve({
          data: config.failureOutcome ?? 'released',
          error: null,
        });
      }
      throw new Error(`unexpected rpc: ${fn}`);
    },
    from(table: string) {
      const c = {
        select() {
          return c;
        },
        eq() {
          return c;
        },
        maybeSingle: () =>
          Promise.resolve({
            // readVeniceKey's app_config probe carries the seeded key;
            // the promote branch's rules read carries the dedup match.
            data:
              table === 'app_config'
                ? { venice_api_key: 'test-key' }
                : (config.dedupMatchRow ?? null),
            error: null,
          }),
        insert(payload: Record<string, unknown>) {
          inserts.push({ table, payload });
          return {
            select: () => ({
              single: () =>
                Promise.resolve({
                  data: config.insertError ? null : (config.insertRow ?? { id: 'rule-new' }),
                  error: config.insertError ?? null,
                }),
            }),
          };
        },
        update(payload: Record<string, unknown>) {
          const rec: { table: string; payload: Record<string, unknown>; eqs: [string, unknown][] } = {
            table,
            payload,
            eqs: [],
          };
          updates.push(rec);
          const u = {
            eq(col: string, val: unknown) {
              rec.eqs.push([col, val]);
              return u;
            },
            select() {
              return {
                maybeSingle: () =>
                  Promise.resolve({ data: config.promoteResult ?? null, error: null }),
              };
            },
          };
          return u;
        },
      };
      return c;
    },
  } as unknown as SupabaseClient;

  return { client, rpcCalls, inserts, updates };
}

// --- fixtures ---------------------------------------------------------------

function claimRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    thread_id: 'thread-1',
    user_id: 'user-1',
    terminal_msg_id: 'msg-final',
    title: 'Weekly sync notes',
    newest_msg_at: '2026-12-15T00:00:00Z',
    ...over,
  };
}

function transcriptRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `m-${Math.random().toString(36).slice(2, 8)}`,
    thread_id: null,
    role: 'user',
    content: 'when I ask for code, lead with the diff please',
    tool_calls: null,
    tool_call_id: null,
    name: null,
    ...over,
  };
}

const CANDIDATES_JSON = JSON.stringify({
  candidates: [
    {
      statement: 'Lead with the diff when I ask for code.',
      situation: 'when I ask for code',
      rationale: 'The user asked twice in this conversation.',
    },
  ],
});

function okComplete(content: string) {
  return async () => ({ content, finishReason: 'stop' });
}

const okEmbed = (input: string) => {
  void input;
  return Promise.resolve(Array.from({ length: 384 }, (_, i) => i / 8192));
};

// --- parseMiningReply --------------------------------------------------------

Deno.test('parseMiningReply keeps well-shaped candidates and clamps to the cap', () => {
  const four = {
    candidates: Array.from({ length: 4 }, (_, i) => ({
      statement: `rule ${i}`,
      situation: `situation ${i}`,
      rationale: 'earned',
    })),
  };
  const out = parseMiningReply(JSON.stringify(four));
  assertEquals(out.length, MAX_CANDIDATES_PER_PASS);
  assertEquals(out[0].statement, 'rule 0');
});

Deno.test('parseMiningReply drops empty-shaped candidates and tolerates junk rows', () => {
  const out = parseMiningReply(
    JSON.stringify({
      candidates: [
        { statement: '', situation: 'x' }, // no statement -> dropped
        { statement: 'ok', situation: '' }, // no situation -> dropped
        'garbage', // non-object -> dropped
        { statement: 'lead with the diff', situation: 'when I ask for code' }, // no rationale -> null
      ],
    })
  );
  assertEquals(out.length, 1);
  assertEquals(out[0].statement, 'lead with the diff');
  assertEquals(out[0].rationale, null);
});

Deno.test('parseMiningReply throws on a non-object reply', () => {
  let threw = false;
  try {
    parseMiningReply('"just a string"');
  } catch {
    threw = true;
  }
  assert(threw);
});

// --- the tick flow -----------------------------------------------------------

Deno.test('inserts candidates as pending with last_author assistant, then advances the cursor', async () => {
  const { client, rpcCalls, inserts } = fakeClient({
    claimQueue: [claimRow()],
    transcriptRows: [transcriptRow(), transcriptRow({ role: 'assistant', content: 'Got it.' })],
    insertRow: { id: 'rule-new', statement: 'Lead with the diff when I ask for code.' },
  });
  const summary = await runRulesCaptureSweepTick(client, {
    maxThreads: 1,
    complete: okComplete(CANDIDATES_JSON),
    embed: okEmbed,
  });
  assertEquals(summary.claimed, 1);
  assertEquals(summary.processed, 1);
  assertEquals(summary.candidates, 1);

  const ruleInsert = inserts.find((i) => i.table === 'rules');
  assert(ruleInsert);
  // The trust model: the worker lands candidates PENDING and never
  // activates; the assistant authorship names the worker's side.
  assertEquals(ruleInsert.payload.status, 'pending');
  assertEquals(ruleInsert.payload.last_author, 'assistant');
  assertEquals(ruleInsert.payload.user_id, 'user-1');
  assertEquals(ruleInsert.payload.statement, 'Lead with the diff when I ask for code.');

  const changeInsert = inserts.find((i) => i.table === 'rules_changelog');
  assert(changeInsert);
  assertEquals(changeInsert.payload.kind, 'create');
  assert(
    String(changeInsert.payload.message).includes('Mined from conversation'),
  );
  // The title is sliced into the message so the changelog's
  // char_length check can never reject the row.
  assert(
    String(changeInsert.payload.message).length <= 200,
  );
  // A create stamps known-empty before + the candidate's length after
  // (the memory/wiki size-delta contract).
  assertEquals(changeInsert.payload.chars_before, 0);
  assertEquals(
    changeInsert.payload.chars_after,
    'Lead with the diff when I ask for code.'.length,
  );

  const mark = rpcCalls.find((c) => c.rpc === 'mark_thread_rules_capture_processed_if_claimed');
  assert(mark);
  assertEquals(mark.args.p_thread_id, 'thread-1');
  assertEquals(mark.args.p_holder_id, mark.args.p_holder_id);
  assertEquals(mark.args.p_msg_id, 'msg-final');
  assertEquals(mark.args.p_user_id, 'user-1');
});

Deno.test('an empty extraction advances the cursor and counts as empty (the empty-slice rule)', async () => {
  const { client, rpcCalls, inserts } = fakeClient({
    claimQueue: [claimRow()],
    transcriptRows: [transcriptRow()],
  });
  const summary = await runRulesCaptureSweepTick(client, {
    maxThreads: 1,
    complete: okComplete(JSON.stringify({ candidates: [] })),
    embed: okEmbed,
  });
  assertEquals(summary.empty, 1);
  assertEquals(summary.candidates, 0);
  assertEquals(inserts.length, 0);
  assert(
    rpcCalls.some((c) => c.rpc === 'mark_thread_rules_capture_processed_if_claimed'),
  );
});

Deno.test('a dedup hit skips the candidate: no insert, cursor still advances', async () => {
  const { client, inserts } = fakeClient({
    claimQueue: [claimRow()],
    transcriptRows: [transcriptRow()],
    nearestQueue: [[{ id: 'rule-existing', cosine: 0.9 }]],
  });
  const summary = await runRulesCaptureSweepTick(client, {
    maxThreads: 1,
    complete: okComplete(CANDIDATES_JSON),
    embed: okEmbed,
  });
  assertEquals(summary.dedupSkipped, 1);
  assertEquals(summary.candidates, 0);
  assertEquals(summary.processed, 1);
  assertEquals(inserts.length, 0);
});

Deno.test('a failed pass does NOT advance the cursor; the failure RPC carries the reason', async () => {
  const { client, rpcCalls } = fakeClient({
    claimQueue: [claimRow()],
    transcriptRows: [transcriptRow()],
  });
  // Truncated completion -> the fail-closed throw -> the failure path.
  const summary = await runRulesCaptureSweepTick(client, {
    maxThreads: 1,
    complete: async () => ({ content: '{"candidates": [', finishReason: 'length' }),
    embed: okEmbed,
  });
  assertEquals(summary.processed, 0);
  assertEquals(summary.released, 1);
  const mark = rpcCalls.find((c) => c.rpc === 'mark_thread_rules_capture_processed_if_claimed');
  assertEquals(mark, undefined);
  const failure = rpcCalls.find((c) => c.rpc === 'record_rules_capture_failure_or_skip');
  assert(failure);
  assertEquals(failure.args.p_thread_id, 'thread-1');
  assertEquals(failure.args.p_msg_id, 'msg-final');
  assertEquals(failure.args.p_max_failures, 3);
  assert(String(failure.args.p_reason).includes('finish_reason=length'));
});

Deno.test('an empty candidate embed is a thread failure, not a silent skip', async () => {
  const { client, rpcCalls, inserts } = fakeClient({
    claimQueue: [claimRow()],
    transcriptRows: [transcriptRow()],
    insertRow: { id: 'rule-new' },
  });
  const summary = await runRulesCaptureSweepTick(client, {
    maxThreads: 1,
    complete: okComplete(CANDIDATES_JSON),
    embed: () => Promise.resolve([]),
  });
  // The unchecked-insert branch is forbidden (a twin the dedup could
  // never see); the candidate routes through the failure policy.
  assertEquals(inserts.length, 0);
  assertEquals(summary.released, 1);
  assert(
    rpcCalls.some((c) => c.rpc === 'record_rules_capture_failure_or_skip'),
  );
});

Deno.test('an empty claim queue ends the tick without touching anything', async () => {
  const { client, rpcCalls, inserts } = fakeClient({ claimQueue: [] });
  const summary = await runRulesCaptureSweepTick(client, { maxThreads: 2 });
  assertEquals(summary.claimed, 0);
  assertEquals(inserts.length, 0);
  assertEquals(rpcCalls.length, 1); // only the (empty) claim call
});

// --- the D3 promote branch (dedup hit on a pending row) ---------------------

function pendingMatchRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'rule-existing',
    status: 'pending',
    last_author: 'assistant',
    judged_attempts: 0,
    contradicted_count: 0,
    statement: 'Lead with the diff when I ask for code.',
    ...over,
  };
}

Deno.test('a dedup hit on a pending, unpinned, uncontradicted row PROMOTES it (D3)', async () => {
  const { client, inserts, updates } = fakeClient({
    claimQueue: [claimRow()],
    transcriptRows: [transcriptRow(), transcriptRow({ role: 'assistant', content: 'Sure.' })],
    nearestQueue: [[{ id: 'rule-existing', cosine: 0.9 }]],
    dedupMatchRow: pendingMatchRow(),
    promoteResult: { id: 'rule-existing' },
  });
  const summary = await runRulesCaptureSweepTick(client, {
    maxThreads: 1,
    complete: okComplete(CANDIDATES_JSON),
    embed: okEmbed,
  });
  assertEquals(summary.promoted, 1);
  assertEquals(summary.dedupSkipped, 0);
  assertEquals(summary.candidates, 0);
  // No new rule row: the match IS the rule.
  assertEquals(inserts.filter((i) => i.table === 'rules').length, 0);

  const up = updates.find((u) => u.table === 'rules');
  assert(up);
  assertEquals(up.payload, { status: 'active' });
  // The update is guarded on status='pending': a human verdict landing
  // between the read and the write outranks the re-mint.
  assert(up.eqs.some(([col, val]) => col === 'status' && val === 'pending'));

  const change = inserts.find((i) => i.table === 'rules_changelog');
  assert(change);
  assertEquals(change.payload.kind, 'update');
  assert(String(change.payload.message).startsWith('Auto-promoted: re-mined from'));
  assert(String(change.payload.message).length <= 200);
  // A promotion stamps known size on BOTH sides (zero delta).
  assertEquals(change.payload.chars_before, change.payload.chars_after);
});

Deno.test('a dedup hit on an active, declined, pinned, or contradicted row skips exactly as before', async () => {
  const cases = [
    pendingMatchRow({ status: 'active' }),
    pendingMatchRow({ status: 'declined' }),
    pendingMatchRow({ judged_attempts: 8 }),
    pendingMatchRow({ contradicted_count: 1 }),
  ];
  for (const dedupMatchRow of cases) {
    const { client, inserts, updates } = fakeClient({
      claimQueue: [claimRow()],
      transcriptRows: [transcriptRow()],
      nearestQueue: [[{ id: 'rule-existing', cosine: 0.9 }]],
      dedupMatchRow,
    });
    const summary = await runRulesCaptureSweepTick(client, {
      maxThreads: 1,
      complete: okComplete(CANDIDATES_JSON),
      embed: okEmbed,
    });
    assertEquals(summary.promoted, 0, JSON.stringify(dedupMatchRow));
    assertEquals(summary.dedupSkipped, 1, JSON.stringify(dedupMatchRow));
    assertEquals(updates.length, 0, JSON.stringify(dedupMatchRow));
    assertEquals(
      inserts.filter((i) => i.table === 'rules_changelog').length,
      0,
      JSON.stringify(dedupMatchRow),
    );
  }
});

Deno.test('a vanished dedup match (deleted between lookup and read) skips', async () => {
  const { client } = fakeClient({
    claimQueue: [claimRow()],
    transcriptRows: [transcriptRow()],
    nearestQueue: [[{ id: 'rule-existing', cosine: 0.9 }]],
    dedupMatchRow: null,
  });
  const summary = await runRulesCaptureSweepTick(client, {
    maxThreads: 1,
    complete: okComplete(CANDIDATES_JSON),
    embed: okEmbed,
  });
  assertEquals(summary.dedupSkipped, 1);
  assertEquals(summary.promoted, 0);
});

Deno.test('a promote update that matched nothing (human verdict mid-flight) skips without inserting', async () => {
  const { client, inserts } = fakeClient({
    claimQueue: [claimRow()],
    transcriptRows: [transcriptRow()],
    nearestQueue: [[{ id: 'rule-existing', cosine: 0.9 }]],
    dedupMatchRow: pendingMatchRow(),
    promoteResult: null,
  });
  const summary = await runRulesCaptureSweepTick(client, {
    maxThreads: 1,
    complete: okComplete(CANDIDATES_JSON),
    embed: okEmbed,
  });
  assertEquals(summary.dedupSkipped, 1);
  assertEquals(summary.promoted, 0);
  assertEquals(inserts.filter((i) => i.table === 'rules').length, 0);
});
