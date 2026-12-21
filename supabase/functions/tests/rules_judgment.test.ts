// Rules judgment worker - the autonomous triage of pending candidates
// (venice/agents/rules_judgment.ts). The SQL surfaces (claim filter,
// fold gate, reaper) are pinned by tests/rules-judgment-schema.test.ts
// and exercised live by docs/qa/use-cases/rules.md; what a unit test
// pins here is the worker's flow: the claim loop, the empty-fetch
// protocol (wait-release on embed lag vs exhaustion-pin), the
// per-exchange judging, the fold call's counts and exhaustion flag,
// the voided-fold handling, and the reaper ride-along. Same
// fake-admin-client shape as rules_capture.test.ts: rpc dispatch by
// name, injected completion seam, no network, no Supabase.
import { assert, assertEquals } from 'jsr:@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ATTEMPT_BUDGET,
  CLAIMS_PER_TICK,
  MIN_AGE_HOURS,
  MIN_GROUNDED,
  buildJudgmentRequest,
  parseRuleVerdict,
  runRulesJudgmentTick,
  type RuleVerdict,
} from '../venice/agents/rules_judgment.ts';
import { __test } from '../venice/agents/rules_judgment.ts';

const { JUDGE_SYSTEM_PROMPT } = __test;

// --- fake client ------------------------------------------------------------

interface FakeConfig {
  /** Popped per claim call; an empty array ends the tick's loop. */
  claimQueue: Array<Record<string, unknown>>;
  /** Popped per candidates call. */
  candidatesQueue?: Array<Array<Record<string, unknown>>>;
  /** The pool-state RPC's row (defaults to the empty corpus). */
  poolState?: { rounds_total: number; rounds_embedded: number };
  /** Popped per fold call (the RPC's text outcome). */
  foldOutcomes?: string[];
  transcriptRows?: Array<Record<string, unknown>>;
  /** rules_reap_never_evidenced's count. */
  reapCount?: number;
}

function fakeClient(config: FakeConfig) {
  const rpcCalls: Array<{ rpc: string; args: Record<string, unknown> }> = [];
  const updates: Array<{ table: string; payload: Record<string, unknown> }> = [];
  let candidatesIndex = 0;
  let foldIndex = 0;

  const client = {
    rpc(fn: string, args: Record<string, unknown> = {}) {
      rpcCalls.push({ rpc: fn, args });
      if (fn === 'rules_claim_next_pending_judgment') {
        const row = config.claimQueue.length > 0 ? config.claimQueue.shift() : null;
        return Promise.resolve({ data: row ? [row] : [], error: null });
      }
      if (fn === 'rules_judgment_candidates') {
        const rows = config.candidatesQueue?.[candidatesIndex++] ?? [];
        return Promise.resolve({ data: rows, error: null });
      }
      if (fn === 'rules_judgment_pool_state') {
        return Promise.resolve({
          data: [config.poolState ?? { rounds_total: 0, rounds_embedded: 0 }],
          error: null,
        });
      }
      if (fn === 'rules_apply_judgment') {
        const outcome = config.foldOutcomes?.[foldIndex++] ?? 'folded';
        return Promise.resolve({ data: outcome, error: null });
      }
      if (fn === 'rules_reap_never_evidenced') {
        return Promise.resolve({ data: config.reapCount ?? 0, error: null });
      }
      if (fn === 'thread_transcript') {
        const rows = config.transcriptRows ?? [];
        return {
          select: () => Promise.resolve({ data: rows, error: null }),
        };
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
        is() {
          return c;
        },
        // Awaitable directly (the wait-release's bare update) and via
        // maybeSingle (nothing here uses that on rules).
        then(resolve: (r: { data: unknown; error: unknown }) => unknown) {
          return resolve({ data: null, error: null });
        },
        maybeSingle: () =>
          Promise.resolve({
            data: table === 'app_config' ? { venice_api_key: 'test-key' } : null,
            error: null,
          }),
        update(payload: Record<string, unknown>) {
          updates.push({ table, payload });
          return c;
        },
      };
      return c;
    },
  } as unknown as SupabaseClient;

  return { client, rpcCalls, updates };
}

// --- fixtures ---------------------------------------------------------------

function claimRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'rule-1',
    user_id: 'user-1',
    statement: 'Lead with the diff when I ask for code.',
    situation: 'when I ask for code',
    rationale: 'earned twice',
    judged_attempts: 0,
    ...over,
  };
}

function candidate(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    thread_id: 'thread-1',
    user_message_id: 'msg-u1',
    assistant_message_id: 'msg-a1',
    cosine: 0.42,
    ...over,
  };
}

function transcriptRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `m-${Math.random().toString(36).slice(2, 8)}`,
    thread_id: 'thread-1',
    role: 'user',
    content: 'when I ask for code, lead with the diff please',
    tool_calls: null,
    tool_call_id: null,
    name: null,
    ...over,
  };
}

// A judgeable round pair whose user-message id matches a candidate
// fixture (the slice loader finds the target by id).
function round(userId: string): Record<string, unknown>[] {
  return [
    transcriptRow({ id: userId }),
    transcriptRow({ id: `${userId}-a`, role: 'assistant', content: 'Sure.' }),
  ];
}

const verdictComplete = (verdict: RuleVerdict | string, finishReason: string | null = 'stop') =>
  async () => ({ content: JSON.stringify({ verdict }), finishReason });

// --- constants --------------------------------------------------------------

Deno.test('the knob set matches the plan values (parity with the schema pins)', () => {
  assertEquals(ATTEMPT_BUDGET, 8);
  assertEquals(CLAIMS_PER_TICK, 4);
  assertEquals(MIN_GROUNDED, 2);
  assertEquals(MIN_AGE_HOURS, 48);
});

// --- prompt contract ----------------------------------------------------------

Deno.test('the judge prompt never discloses provenance (pending/mine/candidate/autonomous)', () => {
  for (const word of ['pending', 'mine', 'candidate', 'autonomous', 'quarantine', 'backfill']) {
    assertEquals(
      JUDGE_SYSTEM_PROMPT.toLowerCase().includes(word),
      false,
      `system prompt must not contain "${word}"`,
    );
    assertEquals(
      buildJudgmentRequest({ statement: 'x', situation: 'y' }).toLowerCase().includes(word),
      false,
      `judgment request must not contain "${word}"`,
    );
  }
});

Deno.test('the judgment request carries the skeptical two-step contract and the JSON shape', () => {
  const request = buildJudgmentRequest({
    statement: 'Lead with the diff when I ask for code.',
    situation: 'when I ask for code',
  });
  assertEquals(request.includes('RULE: Lead with the diff when I ask for code.'), true);
  assertEquals(request.includes('SITUATION: when I ask for code'), true);
  assertEquals(request.includes('STEP 1'), true);
  assertEquals(request.includes('STEP 2'), true);
  assertEquals(request.includes('"grounded"'), true);
  assertEquals(request.includes('"contradicted"'), true);
  assertEquals(request.includes('"not-engaged"'), true);
  assertEquals(request.includes('{"verdict":'), true);
});

// --- parseRuleVerdict (fail-closed) --------------------------------------------

Deno.test('parseRuleVerdict accepts exactly the three verdicts', () => {
  assertEquals(parseRuleVerdict('{"verdict": "grounded"}'), 'grounded');
  assertEquals(parseRuleVerdict('{"verdict": "contradicted"}'), 'contradicted');
  assertEquals(parseRuleVerdict('{"verdict": "not-engaged"}'), 'not-engaged');
});

Deno.test('parseRuleVerdict fails closed on every junk shape', () => {
  for (const junk of [
    '',
    'not json',
    '["grounded"]', // array: valid JSON, never a verdict map
    '"grounded"', // bare string
    '{"verdict": "held"}', // samskara's scale must not leak in
    '{"verdict": "GROUNDWOOD"}',
    '{"verdict": 1}',
    '{}',
    '{"verdict": null}',
  ]) {
    assertEquals(parseRuleVerdict(junk), null, `junk shape: ${junk}`);
  }
});

// --- the tick flow -----------------------------------------------------------

Deno.test('judges each exchange in its own completion and folds the counts; exhausted pool -> activation', async () => {
  // 2 candidates vs a budget of 8: the pool is exhausted (2 < 8), so
  // the gate fires in the RPC; two grounded verdicts -> 'activated'.
  const { client, rpcCalls } = fakeClient({
    claimQueue: [claimRow()],
    candidatesQueue: [[candidate(), candidate({ user_message_id: 'msg-u2' })]],
    foldOutcomes: ['activated'],
    transcriptRows: [...round('msg-u1'), ...round('msg-u2')],
    reapCount: 0,
  });
  let completions = 0;
  const summary = await runRulesJudgmentTick(client, {
    complete: async () => {
      completions++;
      return { content: JSON.stringify({ verdict: 'grounded' }), finishReason: 'stop' };
    },
  });
  assertEquals(summary.claimed, 1);
  assertEquals(summary.judged, 2);
  assertEquals(summary.activated, 1);
  assertEquals(completions, 2); // one completion per exchange, never batched

  const fold = rpcCalls.find((c) => c.rpc === 'rules_apply_judgment');
  assert(fold);
  assertEquals(fold.args.p_rule_id, 'rule-1');
  assertEquals(fold.args.p_grounded, 2);
  assertEquals(fold.args.p_contradicted, 0);
  assertEquals(fold.args.p_not_engaged, 0);
  assertEquals(fold.args.p_pool_exhausted, true);

  const reap = rpcCalls.find((c) => c.rpc === 'rules_reap_never_evidenced');
  assert(reap, 'the reaper pass runs after the claim loop');
  assertEquals(summary.reaped, 0);
});

Deno.test('a delete verdict folds contradicted=2 grounded=0 -> deleted', async () => {
  const { client } = fakeClient({
    claimQueue: [claimRow()],
    candidatesQueue: [[candidate(), candidate({ user_message_id: 'msg-u2' })]],
    foldOutcomes: ['deleted'],
    transcriptRows: [...round('msg-u1'), ...round('msg-u2')],
  });
  const summary = await runRulesJudgmentTick(client, {
    complete: verdictComplete('contradicted'),
  });
  assertEquals(summary.deleted, 1);
  assertEquals(summary.activated, 0);
});

Deno.test('mixed evidence folds to the pin path', async () => {
  const { client, rpcCalls } = fakeClient({
    claimQueue: [claimRow()],
    candidatesQueue: [[candidate(), candidate({ user_message_id: 'msg-u2' })]],
    foldOutcomes: ['pinned'],
    transcriptRows: [...round('msg-u1'), ...round('msg-u2')],
  });
  let n = 0;
  const summary = await runRulesJudgmentTick(client, {
    complete: async () => ({ content: JSON.stringify({ verdict: n++ === 0 ? 'grounded' : 'contradicted' }), finishReason: 'stop' }),
  });
  assertEquals(summary.pinned, 1);
  const fold = rpcCalls.find((c) => c.rpc === 'rules_apply_judgment');
  assert(fold);
  assertEquals(fold.args.p_grounded, 1);
  assertEquals(fold.args.p_contradicted, 1);
});

Deno.test('the requested candidate count honors the remaining budget', async () => {
  const { client, rpcCalls } = fakeClient({
    claimQueue: [claimRow({ judged_attempts: 7 })],
    candidatesQueue: [[candidate()]],
    foldOutcomes: ['activated'],
    transcriptRows: round('msg-u1'),
  });
  await runRulesJudgmentTick(client, { complete: verdictComplete('grounded') });
  const cand = rpcCalls.find((c) => c.rpc === 'rules_judgment_candidates');
  assert(cand);
  assertEquals(cand.args.p_k, 1); // budget 8 - attempts 7
  // A full fetch (1 of 1) is NOT exhaustion - the gate rides on the
  // attempts reaching the budget, which the fold RPC owns.
  assertEquals(cand.args.p_user_id, 'user-1');
  const fold = rpcCalls.find((c) => c.rpc === 'rules_apply_judgment');
  assert(fold);
  assertEquals(fold.args.p_pool_exhausted, false);
});

Deno.test('an embed-lag pool waits: claim released, no fold, attempts untouched', async () => {
  const { client, rpcCalls, updates } = fakeClient({
    claimQueue: [claimRow()],
    candidatesQueue: [[]],
    poolState: { rounds_total: 5, rounds_embedded: 0 },
  });
  const summary = await runRulesJudgmentTick(client, { complete: verdictComplete('grounded') });
  assertEquals(summary.waited, 1);
  assertEquals(summary.judged, 0);
  assert(
    rpcCalls.every((c) => c.rpc !== 'rules_apply_judgment'),
    'a waiting rule must not fold',
  );
  const release = updates.find((u) => u.table === 'rules');
  assert(release);
  assertEquals(release.payload.judgment_claim_holder, null);
  assertEquals(release.payload.judgment_claim_expires, null);
});

Deno.test('an empty corpus pins through the exhausted fold (never activates)', async () => {
  const { client, rpcCalls } = fakeClient({
    claimQueue: [claimRow()],
    candidatesQueue: [[]],
    poolState: { rounds_total: 0, rounds_embedded: 0 },
    foldOutcomes: ['pinned'],
  });
  const summary = await runRulesJudgmentTick(client, { complete: verdictComplete('grounded') });
  assertEquals(summary.pinned, 1);
  const fold = rpcCalls.find((c) => c.rpc === 'rules_apply_judgment');
  assert(fold);
  assertEquals(fold.args.p_pool_exhausted, true);
  assertEquals(fold.args.p_grounded, 0);
});

Deno.test('embedded rounds all below the floor pin through the exhausted fold', async () => {
  const { client, rpcCalls } = fakeClient({
    claimQueue: [claimRow()],
    candidatesQueue: [[]],
    poolState: { rounds_total: 6, rounds_embedded: 6 },
    foldOutcomes: ['pinned'],
  });
  const summary = await runRulesJudgmentTick(client, { complete: verdictComplete('grounded') });
  assertEquals(summary.pinned, 1);
  const fold = rpcCalls.find((c) => c.rpc === 'rules_apply_judgment');
  assert(fold);
  assertEquals(fold.args.p_pool_exhausted, true);
});

Deno.test('a voided fold (human landed mid-flight) counts and never crashes the tick', async () => {
  const { client } = fakeClient({
    claimQueue: [claimRow()],
    candidatesQueue: [[candidate()]],
    foldOutcomes: ['void'],
    transcriptRows: round('msg-u1'),
  });
  const summary = await runRulesJudgmentTick(client, { complete: verdictComplete('grounded') });
  assertEquals(summary.voided, 1);
  assertEquals(summary.activated, 0);
});

Deno.test('a failed or truncated judge completion skips that exchange (unjudged, not not-engaged)', async () => {
  const { client, rpcCalls } = fakeClient({
    claimQueue: [claimRow()],
    candidatesQueue: [[candidate(), candidate({ user_message_id: 'msg-u2' })]],
    foldOutcomes: ['activated'],
    transcriptRows: [transcriptRow()],
  });
  let n = 0;
  const summary = await runRulesJudgmentTick(client, {
    complete: async () => {
      n++;
      if (n === 1) return { content: '{"verdict": "ground', finishReason: 'length' }; // truncated
      return { content: 'garbage', finishReason: 'stop' }; // unparseable
    },
  });
  assertEquals(summary.judged, 0);
  const fold = rpcCalls.find((c) => c.rpc === 'rules_apply_judgment');
  assert(fold);
  assertEquals(fold.args.p_grounded, 0);
  assertEquals(fold.args.p_not_engaged, 0);
});

Deno.test('a vanished user message skips the candidate; an empty queue ends the tick', async () => {
  // No transcript rows: loadExchangeSlice finds no bounds -> skip.
  const { client, rpcCalls } = fakeClient({
    claimQueue: [claimRow(), claimRow({ id: 'rule-2' })],
    candidatesQueue: [[candidate()], []],
    foldOutcomes: ['folded'],
    transcriptRows: [],
  });
  const summary = await runRulesJudgmentTick(client, { complete: verdictComplete('grounded') });
  // First claim: slice missing -> no verdicts -> fold(folded). Second
  // claim: empty candidates queue -> pool empty-corpus -> pin.
  assertEquals(summary.claimed, 2);
  assertEquals(summary.judged, 0);
  const folds = rpcCalls.filter((c) => c.rpc === 'rules_apply_judgment');
  assertEquals(folds.length, 2);
});

Deno.test('the reaper pass collects and counts even when the claim queue was empty', async () => {
  const { client, rpcCalls } = fakeClient({ claimQueue: [], reapCount: 3 });
  const summary = await runRulesJudgmentTick(client);
  assertEquals(summary.claimed, 0);
  assertEquals(summary.reaped, 3);
  assert(rpcCalls.some((c) => c.rpc === 'rules_reap_never_evidenced'));
});
