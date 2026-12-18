// Unit coverage for the priming fire pair (venice/priming/samskara.ts:
// queryFiredSamskaras + fireSamskaras) - the pair the D3 embed hoist
// gave a shared-embed seam. Nothing stubbed the pair before (the
// orchestration test stubs BOTH functions), so the null contracts and
// the embed-reuse semantics were unpinned exactly where the hoist
// lands. The admin client is a stub capturing rpc args; the embed
// seam (the queryEmbedding promise) means the tests never touch
// localEmbed.
import { assert, assertEquals } from 'jsr:@std/assert';
import { type SupabaseClient } from '@supabase/supabase-js';
import { fireSamskaras, queryFiredSamskaras } from '../venice/priming/samskara.ts';

// deno-lint-ignore no-explicit-any
function makeAdmin(rpcResults: Array<{ data: unknown; error: unknown }>) {
  const calls: Array<{ rpc: string; args: Record<string, unknown> }> = [];
  let i = 0;
  const admin: any = {
    rpc: (rpc: string, args: Record<string, unknown>) => {
      calls.push({ rpc, args });
      const result = rpcResults[i] ?? { data: [], error: null };
      i += 1;
      return Promise.resolve(result);
    },
  };
  return { admin: admin as SupabaseClient, calls };
}

function log() {
  return { trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, notify: () => {}, flush: () => Promise.resolve() };
}

const BASE_ARGS = {
  userId: 'u-1',
  apiKey: 'k',
  log: log(),
};

Deno.test('queryFiredSamskaras: empty text returns null before any embed', async () => {
  const { admin, calls } = makeAdmin([]);
  const out = await queryFiredSamskaras({
    ...BASE_ARGS,
    admin,
    queryText: '   ',
    queryEmbedding: Promise.resolve([0.1]),
  });
  assertEquals(out, null);
  assertEquals(calls.length, 0, 'empty text never reaches the fire RPC');
});

Deno.test('queryFiredSamskaras: a shared embed REUSES the promise (no second embed call)', async () => {
  let awaited = 0;
  const embed = (async () => {
    awaited += 1;
    return Array.from({ length: 384 }, () => 0.1);
  })();
  const { admin, calls } = makeAdmin([
    { data: [{ id: 's-1', prediction: 'P', inner_voice: null, valence: 0, confidence: 0.5, health: 0.9, score: 0.9 }], error: null },
  ]);
  const out = await queryFiredSamskaras({
    ...BASE_ARGS,
    admin,
    queryText: 'hello there',
    queryEmbedding: embed,
  });
  assertEquals(awaited, 1, 'the hoisted promise is awaited once');
  assertEquals(out?.length, 1);
  const call = calls[0];
  assertEquals(call.rpc, 'samskara_fire_top_k');
  // The padded query vector: 384 raw zero-padded to the 2048 storage dim.
  const padded = call.args.p_query_embedding as number[];
  assertEquals(padded.length, 2048);
  assertEquals(padded.slice(384).every((v) => v === 0), true);
});

Deno.test('queryFiredSamskaras: a failed shared embed returns null (no RPC)', async () => {
  const { admin, calls } = makeAdmin([]);
  const out = await queryFiredSamskaras({
    ...BASE_ARGS,
    admin,
    queryText: 'hello there',
    queryEmbedding: Promise.reject(new Error('embed down')),
  });
  assertEquals(out, null);
  assertEquals(calls.length, 0);
});

Deno.test('queryFiredSamskaras: a null shared embed returns null (no RPC)', async () => {
  const { admin, calls } = makeAdmin([]);
  const out = await queryFiredSamskaras({
    ...BASE_ARGS,
    admin,
    queryText: 'hello there',
    queryEmbedding: Promise.resolve(null),
  });
  assertEquals(out, null);
  assertEquals(calls.length, 0);
});

Deno.test('queryFiredSamskaras: an RPC error and an empty result both return null', async () => {
  const errCase = makeAdmin([{ data: null, error: { message: 'rpc down' } }]);
  assertEquals(
    await queryFiredSamskaras({
      ...BASE_ARGS,
      admin: errCase.admin,
      queryText: 'hello there',
      queryEmbedding: Promise.resolve([0.1]),
    }),
    null,
  );
  const emptyCase = makeAdmin([{ data: [], error: null }]);
  assertEquals(
    await queryFiredSamskaras({
      ...BASE_ARGS,
      admin: emptyCase.admin,
      queryText: 'hello there',
      queryEmbedding: Promise.resolve([0.1]),
    }),
    null,
  );
});

Deno.test('queryFiredSamskaras: sub-floor rows drop before the caller sees them', async () => {
  const fireRows = {
    data: [
      { id: 's-live', prediction: 'P', inner_voice: null, valence: 0, confidence: 0.5, health: 0.9, score: 0.9 },
      { id: 's-dead', prediction: 'Q', inner_voice: null, valence: 0, confidence: 0.5, health: 0.01, score: 0.001 },
    ],
    error: null,
  };
  // Three RPC results: the probe's fire call, fireSamskaras' own fire
  // call (it re-fires internally), and the cohort record.
  const { admin, calls } = makeAdmin([fireRows, fireRows, { data: null, error: null }]);
  const out = await queryFiredSamskaras({
    ...BASE_ARGS,
    admin,
    queryText: 'hello there',
    queryEmbedding: Promise.resolve([0.1]),
  });
  assertEquals(out?.map((r) => r.id), ['s-live']);
  // The dead row never joins the cohort.
  const fire = await fireSamskaras({
    ...BASE_ARGS,
    admin,
    threadId: 't-1',
    userRound: 1,
    userText: 'hello there',
    queryEmbedding: Promise.resolve([0.1]),
  });
  assertEquals(fire?.fired.length, 1);
  assertEquals(calls.some((c) => c.rpc === 'samskara_record_fires'), true);
});

Deno.test('fireSamskaras: forwards the shared embed and persists the cohort with user_round', async () => {
  const { admin, calls } = makeAdmin([
    {
      data: [
        { id: 's-1', prediction: 'P', inner_voice: null, valence: 0, confidence: 0.5, health: 0.9, score: 0.8 },
      ],
      error: null,
    },
    { data: null, error: null },
  ]);
  let awaited = 0;
  const embed = (async () => {
    awaited += 1;
    return [0.2];
  })();
  const out = await fireSamskaras({
    ...BASE_ARGS,
    admin,
    threadId: 't-1',
    userRound: 3,
    userText: 'hello there',
    queryEmbedding: embed,
  });
  assertEquals(awaited, 1);
  assertEquals(out?.fired.length, 1);
  const record = calls.find((c) => c.rpc === 'samskara_record_fires');
  assert(record !== undefined, 'the cohort must persist');
  assertEquals(record.args.p_user_round, 3);
  assertEquals((record.args.p_fires as unknown[]).length, 1);
});

Deno.test('fireSamskaras: a cohort-log write failure still returns the fire (never fails the turn)', async () => {
  const { admin } = makeAdmin([
    {
      data: [
        { id: 's-1', prediction: 'P', inner_voice: null, valence: 0, confidence: 0.5, health: 0.9, score: 0.8 },
      ],
      error: null,
    },
    { data: null, error: { message: 'write failed' } },
  ]);
  const out = await fireSamskaras({
    ...BASE_ARGS,
    admin,
    threadId: 't-1',
    userRound: 1,
    userText: 'hello there',
    queryEmbedding: Promise.resolve([0.1]),
  });
  assert(out !== null && out.fired.length === 1);
});
