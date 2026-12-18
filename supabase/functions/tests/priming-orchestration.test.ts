// Deno coverage for the priming orchestration (venice/priming.ts
// runServerPriming / runThinkChain). This is the new, load-bearing code
// the relocation introduced, and its bugs are behavioral (wrong <think>
// order, a missed event, a stale prime injected) - the type gate cannot
// catch them. We stub the Venice/RPC-coupled pipelines through the
// `deps` seam and drive the orchestration's pure logic: the splice
// order + index, the liveness/payload event sequence, and freshness
// suppression. The pipelines' own internals + the live timeout race are
// covered by docs/qa/use-cases/priming-disconnect-survival.md.
import { assert, assertEquals } from 'jsr:@std/assert';
import { type SupabaseClient } from '@supabase/supabase-js';
import {
  runServerPriming,
  type ServerPrimingDeps,
} from '../venice/priming.ts';
import { type BroadcastPublisher } from '../venice/broadcast.ts';
import {
  type IntuitionPayload,
  INTUITION_THINK_MARKER,
} from '../venice/priming/intuition-payload.ts';
import {
  type ContextRecallPayload,
  CONTEXT_RECALL_THINK_MARKER,
} from '../venice/priming/context-recall-payload.ts';
import {
  type FiredSamskara,
  type FireResult,
} from '../venice/priming/samskara-format.ts';
import { STALE_FUSE_MS, STALE_FUSE_ROUNDS } from '../_shared/priming-triggers.ts';
import { GATE_FIRE_THRESHOLD } from '../venice/priming/pivot-gate.ts';

interface Msg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
}

// Chainable fake admin client. readThreadCaches walks
// from().select().eq().eq().maybeSingle(); persistThreadCache walks
// from().update().eq().eq() and awaits the builder. The builder is
// thenable so the awaited persist path resolves {error:null}, and it
// records every update payload.
function makeAdmin(threadRow: Record<string, unknown> | null, updates: Record<string, unknown>[]) {
  // deno-lint-ignore no-explicit-any
  const builder: any = {
    select: () => builder,
    update: (obj: Record<string, unknown>) => {
      updates.push(obj);
      return builder;
    },
    eq: () => builder,
    maybeSingle: () => Promise.resolve({ data: threadRow, error: null }),
    then: (res: (v: { error: null }) => void) => res({ error: null }),
  };
  // deno-lint-ignore no-explicit-any
  const admin: any = { from: () => builder };
  return admin as SupabaseClient;
}

function makePublisher(events: Record<string, unknown>[]): BroadcastPublisher {
  // deno-lint-ignore no-explicit-any
  const pub: any = {
    publish: (e: Record<string, unknown>) => {
      events.push(e);
      return Promise.resolve();
    },
    notify: () => {},
    flush: () => Promise.resolve(),
    dispose: () => {},
    currentTier: () => 0,
  };
  return pub as BroadcastPublisher;
}

function baseHistory(): Msg[] {
  return [
    { role: 'system', content: 'BASELINE' },
    { role: 'user', content: 'hello there' },
    { role: 'system', content: 'METADATA' },
  ];
}

function intuitionPayload(over: Partial<IntuitionPayload> = {}): IntuitionPayload {
  return {
    v: 1,
    perception: 'Classification: technical',
    drives: {},
    synthesis: 'SYNTH',
    computed_at_round: 1,
    computed_at_band: null,
    computed_at_column: null,
    computed_at_at: Date.now(),
    trigger: 'cold',
    ...over,
  };
}
function recallPayload(over: Partial<ContextRecallPayload> = {}): ContextRecallPayload {
  return {
    v: 3,
    note: 'NOTE',
    citations: [],
    computed_at_round: 1,
    computed_at_band: null,
    computed_at_column: null,
    computed_at_at: Date.now(),
    trigger: 'cold',
    ...over,
  };
}
function firedList(): FiredSamskara[] {
  return [
    { id: crypto.randomUUID(), prediction: 'PRED', innerVoice: null, valence: 0, confidence: 0.7, health: 0.9, score: 0.8 },
  ];
}
function fireResult(): FireResult {
  return { cohortId: crypto.randomUUID(), fired: firedList() };
}

// A deps set whose pipelines all produce content, with overridable bits.
function makeDeps(over: Partial<ServerPrimingDeps> = {}): ServerPrimingDeps {
  return {
    applyBiasPriming: () => Promise.resolve(),
    applyIntentPriming: () => Promise.resolve(),
    getCompoundSummary: () => Promise.resolve('COMPOUND PROSE'),
    fireSamskaras: () => Promise.resolve(fireResult()),
    fireRules: () => Promise.resolve(null),
    queryFiredSamskaras: () => Promise.resolve(firedList()),
    runIntuitionPipeline: () => Promise.resolve(intuitionPayload()),
    runContextRecallPipeline: () => Promise.resolve(recallPayload()),
    runPivotGate: () => Promise.resolve(null),
    ...over,
  };
}

function count(events: Record<string, unknown>[], type: string, op?: string): number {
  return events.filter((e) => e.type === type && (op === undefined || e.op === op)).length;
}

Deno.test('full chain: splices <think> in contracted order before the metadata row', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' }, contextRecallEnabled: true },
    runId: 'test',
    deps: makeDeps(),
  });

  // [BASELINE, user, CR, compound, fire, intuition, METADATA]
  assertEquals(history.length, 7);
  assertEquals(history[0].content, 'BASELINE');
  assertEquals(history[6].content, 'METADATA', 'metadata must stay last on the wire');
  assert(history[2].content!.includes(CONTEXT_RECALL_THINK_MARKER), 'row 4 = context-recall');
  assert(history[3].content!.includes('COMPOUND PROSE'), 'row 5 = samskara compound');
  assert(history[4].content!.includes("Some things I've come to expect"), 'row 6 = samskara fire');
  assert(history[5].content!.includes(INTUITION_THINK_MARKER), 'row 7 = intuition');
  assert(history[5].content!.includes('SYNTH'));
});

Deno.test('bias and intent appendices are sequenced: intent renders after bias on row 0', async () => {
  // Both append to the row-0 system message; running them concurrently
  // would race and drop one. The orchestration must chain them, bias
  // first so the intent block's "guidance above" precedence resolves.
  const history = baseHistory();
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, []),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher([]),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' }, contextRecallEnabled: true },
    runId: 'test',
    deps: makeDeps({
      applyBiasPriming: ({ history }) => {
        history[0].content += '\n\nBIAS';
        return Promise.resolve();
      },
      applyIntentPriming: ({ history }) => {
        history[0].content += '\n\nINTENT';
        return Promise.resolve();
      },
    }),
  });
  const row0 = history[0].content!;
  assert(row0.startsWith('BASELINE'));
  assert(row0.indexOf('BIAS') < row0.indexOf('INTENT'), 'intent must append after bias');
});

Deno.test('full chain: 1:1 liveness pairs + payload events, and caches persisted', async () => {
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history: baseHistory(),
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' }, contextRecallEnabled: true },
    runId: 'test',
    deps: makeDeps(),
  });

  for (const op of ['samskara', 'intuition', 'recall']) {
    assertEquals(count(events, 'priming_start', op), 1, `one start for ${op}`);
    assertEquals(count(events, 'priming_end', op), 1, `one end for ${op}`);
  }
  assertEquals(count(events, 'intuition_payload'), 1);
  assertEquals(count(events, 'context_recall_payload'), 1);
  // Both fresh payloads were persisted to the thread row.
  assert(updates.some((u) => 'intuition_payload' in u), 'intuition cache persisted');
  assert(updates.some((u) => 'context_recall_payload' in u), 'context-recall cache persisted');
});

Deno.test('disabled pipelines never run, never flash a spinner; samskara still fires', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    // No intuition model, context recall off.
    priming: {},
    runId: 'test',
    // Samskara has no signal this turn (cold corpus).
    deps: makeDeps({
      getCompoundSummary: () => Promise.resolve(null),
      fireSamskaras: () => Promise.resolve(null),
    }),
  });

  assertEquals(count(events, 'priming_start', 'intuition'), 0);
  assertEquals(count(events, 'priming_start', 'recall'), 0);
  assertEquals(count(events, 'intuition_payload'), 0);
  assertEquals(count(events, 'context_recall_payload'), 0);
  // Samskara always attempts (its start/end bracket the fire).
  assertEquals(count(events, 'priming_start', 'samskara'), 1);
  assertEquals(count(events, 'priming_end', 'samskara'), 1);
  // Nothing to inject, nothing persisted.
  assertEquals(history.length, 3);
  assertEquals(updates.length, 0);
});

Deno.test('skipPriming without a doubt note runs nothing at all', async () => {
  // Old-client / conviction shape: the refinement opts out of the
  // standard stage and supplies no note, so no pipeline may run, no
  // spinner may flash, and history must be untouched.
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  let standardRan = 0;
  await runServerPriming({
    adminClient: makeAdmin(null, []),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { skipPriming: true },
    runId: 'test',
    deps: makeDeps({
      applyBiasPriming: () => { standardRan += 1; return Promise.resolve(); },
      getCompoundSummary: () => { standardRan += 1; return Promise.resolve(null); },
      fireSamskaras: () => { standardRan += 1; return Promise.resolve(null); },
      queryFiredSamskaras: () => { standardRan += 1; return Promise.resolve(firedList()); },
      runIntuitionPipeline: () => { standardRan += 1; return Promise.resolve(null); },
      runContextRecallPipeline: () => { standardRan += 1; return Promise.resolve(null); },
    }),
  });
  assertEquals(standardRan, 0, 'no pipeline may run');
  assertEquals(events.length, 0, 'no priming events');
  assertEquals(history.length, 3, 'history untouched');
});

Deno.test('refinement: doubt note drives one read-only probe spliced before the metadata row', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  let standardRan = 0;
  const queries: string[] = [];
  await runServerPriming({
    adminClient: makeAdmin(null, []),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { skipPriming: true, refinementDoubtNote: 'Was the asthma mention warranted?' },
    runId: 'test',
    deps: makeDeps({
      applyBiasPriming: () => { standardRan += 1; return Promise.resolve(); },
      getCompoundSummary: () => { standardRan += 1; return Promise.resolve(null); },
      fireSamskaras: () => { standardRan += 1; return Promise.resolve(null); },
      runIntuitionPipeline: () => { standardRan += 1; return Promise.resolve(null); },
      runContextRecallPipeline: () => { standardRan += 1; return Promise.resolve(null); },
      queryFiredSamskaras: ({ queryText }) => {
        queries.push(queryText);
        return Promise.resolve(firedList());
      },
    }),
  });

  assertEquals(standardRan, 0, 'standard pipelines must not run on a refinement');
  // The probe query keys to BOTH the original user text and the doubt.
  assertEquals(queries.length, 1);
  assert(queries[0].includes('hello there'), 'query carries the user text');
  assert(queries[0].includes('asthma'), 'query carries the doubt note');
  // One liveness pair for the probe, nothing else.
  assertEquals(count(events, 'priming_start', 'samskara'), 1);
  assertEquals(count(events, 'priming_end', 'samskara'), 1);
  assertEquals(count(events, 'priming_start', 'intuition'), 0);
  assertEquals(count(events, 'priming_start', 'recall'), 0);
  // [BASELINE, user, probe think, METADATA]
  assertEquals(history.length, 4);
  assertEquals(history[3].content, 'METADATA', 'metadata must stay last on the wire');
  assertEquals(history[2].role, 'assistant');
  assert(history[2].content!.includes('<think>'));
  assert(history[2].content!.includes('whether it holds'), 'refinement orientation sentence');
  assert(history[2].content!.includes('PRED'), 'fired prediction rendered');
});

Deno.test('refinement: a probe with nothing fired splices nothing', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin(null, []),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { skipPriming: true, refinementDoubtNote: 'hmm' },
    runId: 'test',
    deps: makeDeps({ queryFiredSamskaras: () => Promise.resolve(null) }),
  });
  assertEquals(history.length, 3, 'no splice on an empty probe');
  // The liveness pair still brackets the attempt.
  assertEquals(count(events, 'priming_start', 'samskara'), 1);
  assertEquals(count(events, 'priming_end', 'samskara'), 1);
});

Deno.test('a stale cached payload that did not refresh is suppressed from the splice', async () => {
  // Intuition disabled (no model) -> no trigger -> no refresh. The thread
  // carries a payload older than the fuse; it must NOT be injected (a
  // stale prime steers the model wrong).
  const stale = intuitionPayload({ computed_at_at: Date.now() - 2 * STALE_FUSE_MS });
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: stale, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: {},
    runId: 'test',
    deps: makeDeps({
      getCompoundSummary: () => Promise.resolve(null),
      fireSamskaras: () => Promise.resolve(null),
    }),
  });

  assert(
    !history.some((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER)),
    'stale intuition payload must not be spliced',
  );
  // The fallback pulse is eligibility-gated: no model id means the
  // pipeline never committed, so even a stale cache + no refresh may
  // not splice the generic monologue onto a disabled feature.
  assert(
    !history.some((m) => (m.content ?? '').includes('i need to focus')),
    'no fallback pulse with intuition disabled',
  );
  assertEquals(history.length, 3);
});

Deno.test('an intuition-off turn (no model id) does not splice a FRESH cached payload', async () => {
  // The intuition toggle's server contract: intuitionEnabled=false makes
  // the browser omit the model ids while the priming stage still runs
  // (context recall rides the same turn). The dormant-but-fresh cache
  // must not inject - a disabled feature must not appear (the principle
  // the pulse branch records); the cache branch keys on the model id
  // like every other intuition branch.
  const fresh = intuitionPayload({ synthesis: 'DORMANT SYNTH' });
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  let intuitionRuns = 0;
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: fresh, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { contextRecallEnabled: true },
    runId: 'test',
    deps: makeDeps({
      getCompoundSummary: () => Promise.resolve(null),
      fireSamskaras: () => Promise.resolve(null),
      runIntuitionPipeline: () => {
        intuitionRuns += 1;
        return Promise.resolve(intuitionPayload());
      },
    }),
  });

  assertEquals(intuitionRuns, 0, 'the intuition pipeline never runs');
  assert(
    !history.some((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER)),
    'a fresh intuition cache must not splice when the feature is off',
  );
  assert(
    !history.some((m) => (m.content ?? '').includes(FALLBACK_LINE)),
    'no fallback pulse with intuition off',
  );
  assertEquals(count(events, 'priming_start', 'intuition'), 0, 'no intuition liveness events');
  // Recall rides the same turn (cold cache -> its trigger fires) and
  // splices its own think block - "off intuition, on recall" holds.
  assert(
    history.some((m) => (m.content ?? '').includes(CONTEXT_RECALL_THINK_MARKER)),
    'context recall still runs and splices on the intuition-off turn',
  );
  assertEquals(history.length, 4, 'recall think + the 3 base rows');
});

Deno.test('an intuition-off turn with no cache injects nothing for intuition', async () => {
  // Pins the trivially-off shape: no ids, no cache -> no splice, no
  // events. The matrix's off|none row.
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, []),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: {},
    runId: 'test',
    deps: makeDeps({
      getCompoundSummary: () => Promise.resolve(null),
      fireSamskaras: () => Promise.resolve(null),
    }),
  });
  assert(
    !history.some((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER)),
    'no intuition think block without ids or cache',
  );
  assertEquals(count(events, 'priming_start', 'intuition'), 0);
});

Deno.test('the mood snapshot rides an intuition-off turn - recall\'s mood trigger still fires', async () => {
  // The mood input is SHARED between the pipelines' trigger evaluation
  // and the pivot gate: gating intuition must not gate the mood, or a
  // toggle-off turn would silently kill context recall's mood-shift
  // refresh (and stretch the follow-ups ask cadence that rides the
  // recall gather).
  const recallCache = recallPayload({ computed_at_round: 0, computed_at_band: 1 });
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  let recallRuns = 0;
  let intuitionRuns = 0;
  await runServerPriming({
    adminClient: makeAdmin(
      { intuition_payload: null, context_recall_payload: recallCache },
      updates,
    ),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: {
      contextRecallEnabled: true,
      intuitionMood: { band: 2, column: 'confident' },
    },
    runId: 'test',
    deps: makeDeps({
      getCompoundSummary: () => Promise.resolve(null),
      fireSamskaras: () => Promise.resolve(null),
      runContextRecallPipeline: () => {
        recallRuns += 1;
        return Promise.resolve(recallPayload({ computed_at_band: 2 }));
      },
      runIntuitionPipeline: () => {
        intuitionRuns += 1;
        return Promise.resolve(intuitionPayload());
      },
    }),
  });

  assertEquals(intuitionRuns, 0, 'intuition stays off');
  assertEquals(recallRuns, 1, 'the mood shift fired recall despite intuition being off');
  assertEquals(
    count(events, 'priming_start', 'recall'),
    1,
    'recall liveness events still publish',
  );
});

// --- The pregame deadline + fallback pulse -----------------------------------

const FALLBACK_LINE = 'i need to focus on clear writing';

// A deferred the test resolves manually - simulates a pipeline still
// running (or hung on Venice) past the injected deadline.
function deferredIntuition() {
  let resolve!: (v: IntuitionPayload) => void;
  const promise = new Promise<IntuitionPayload | null>((r) => {
    resolve = (v) => r(v);
  });
  return { promise, resolve };
}

Deno.test('deadline race: a hung intuition pipeline splices the fallback pulse and persists nothing', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  const hung = deferredIntuition();
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' } },
    runId: 'test',
    pregameWindowMs: 20,
    deps: makeDeps({ runIntuitionPipeline: () => hung.promise }),
  });

  // The fallback pulse is the intuition think row: same marker, generic
  // synthesis, spliced at the usual position.
  const intuitionRow = history.find((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER));
  assert(intuitionRow, 'fallback pulse spliced');
  assert(intuitionRow.content!.includes(FALLBACK_LINE), 'generic synthesis, not a hung payload');
  // This-turn-only: the pulse never persists and never publishes.
  assertEquals(updates.filter((u) => 'intuition_payload' in u).length, 0);
  assertEquals(count(events, 'intuition_payload'), 0);
  // The liveness pair still brackets the committed pipeline (the late
  // end event fires when the detached work settles, after BEGIN).
  assertEquals(count(events, 'priming_start', 'intuition'), 1);
});

Deno.test('deadline race: recall keeps its own deadline - a hung recall does not mask a fast intuition', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' }, contextRecallEnabled: true },
    runId: 'test',
    pregameWindowMs: 20,
    deps: makeDeps({
      runIntuitionPipeline: () => Promise.resolve(intuitionPayload()),
      runContextRecallPipeline: () => new Promise(() => {}),
    }),
  });

  // The intuition payload won its own race: persisted + published + the
  // real synthesis spliced, while recall is still hung.
  assert(updates.some((u) => 'intuition_payload' in u), 'intuition persisted');
  assertEquals(count(events, 'intuition_payload'), 1);
  const intuitionRow = history.find((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER));
  assert(intuitionRow?.content!.includes('SYNTH'), 'real intuition think spliced, not the pulse');
  assert(
    !history.some((m) => (m.content ?? '').includes(FALLBACK_LINE)),
    'no fallback pulse when the pipeline delivered',
  );
});

Deno.test('deadline race: the late payload lands via waitUntil with the round guard', async () => {
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  const hung = deferredIntuition();
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history: baseHistory(),
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' } },
    runId: 'test',
    pregameWindowMs: 20,
    deps: makeDeps({ runIntuitionPipeline: () => hung.promise }),
  });
  assertEquals(count(events, 'intuition_payload'), 0, 'nothing published at deadline time');

  // The pipeline settles after the turn moved on: the late continuation
  // persists + publishes it for the NEXT turn.
  hung.resolve(intuitionPayload({ computed_at_round: 2 }));
  await new Promise((r) => setTimeout(r, 10));
  assert(updates.some((u) => 'intuition_payload' in u), 'late persist landed');
  assertEquals(count(events, 'intuition_payload'), 1);

  // The round guard: a payload OLDER than the stored cache is dropped.
  const guardedUpdates: Record<string, unknown>[] = [];
  const guardedEvents: Record<string, unknown>[] = [];
  const newerHung = deferredIntuition();
  await runServerPriming({
    adminClient: makeAdmin(
      { intuition_payload: intuitionPayload({ computed_at_round: 5 }), context_recall_payload: null },
      guardedUpdates,
    ),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history: baseHistory(),
    publisher: makePublisher(guardedEvents),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' } },
    runId: 'test',
    pregameWindowMs: 20,
    deps: makeDeps({ runIntuitionPipeline: () => newerHung.promise }),
  });
  newerHung.resolve(intuitionPayload({ computed_at_round: 2 }));
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(
    guardedUpdates.filter((u) => 'intuition_payload' in u).length,
    0,
    'a late payload older than the stored cache must not regress it',
  );
  assertEquals(count(guardedEvents, 'intuition_payload'), 0);
});

Deno.test('deadline race: a timed-out pipeline over a fresh cache splices the cache, never the pulse', async () => {
  // The veto splice shape: the composed trigger fired (mood-shift here;
  // a gate veto composes to the same splice-time state - fresh null,
  // wall-fresh cache), so the cache branch of the injection guard wins
  // and the pulse must not join it.
  const cacheRound = 1;
  const currentRound = 1 + STALE_FUSE_ROUNDS;
  const history: Msg[] = [
    { role: 'system', content: 'BASELINE' },
    ...Array.from({ length: currentRound }, (): Msg => ({ role: 'user', content: 'turn' })),
    { role: 'system', content: 'METADATA' },
  ];
  const cached = intuitionPayload({
    synthesis: 'CACHED SYNTH',
    computed_at_round: cacheRound,
    computed_at_at: Date.now(),
  });
  const events: Record<string, unknown>[] = [];
  const hung = deferredIntuition();
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: cached, context_recall_payload: null }, []),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' } },
    runId: 'test',
    pregameWindowMs: 20,
    deps: makeDeps({ runIntuitionPipeline: () => hung.promise }),
  });

  const intuitionRows = history.filter((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER));
  assertEquals(intuitionRows.length, 1, 'exactly one intuition think row');
  assert(intuitionRows[0].content!.includes('CACHED SYNTH'), 'the fresh cache injected');
  assert(
    !intuitionRows[0].content!.includes(FALLBACK_LINE),
    'no double-splice: the pulse must not join a fresh cache',
  );
});

Deno.test('a fresh cache splices when no trigger fires (model id present) - D1b must not over-mask', async () => {
  // Guards the intuition-off splice fix against over-masking: with the
  // ids present and NO trigger firing (no mood, fresh cache past the
  // debounce), the cache branch is the injection path - quiet turns
  // serve the cache. Only the id-absent case suppresses it.
  const cached = intuitionPayload({
    synthesis: 'QUIET SYNTH',
    computed_at_round: 0,
  });
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  let intuitionRuns = 0;
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: cached, context_recall_payload: null }, []),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast' },
    runId: 'test',
    deps: makeDeps({
      getCompoundSummary: () => Promise.resolve(null),
      fireSamskaras: () => Promise.resolve(null),
      runIntuitionPipeline: () => {
        intuitionRuns += 1;
        return Promise.resolve(intuitionPayload());
      },
    }),
  });

  assertEquals(intuitionRuns, 0, 'no trigger -> no pipeline run');
  const intuitionRows = history.filter((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER));
  assertEquals(intuitionRows.length, 1, 'exactly one intuition think row');
  assert(
    intuitionRows[0].content!.includes('QUIET SYNTH'),
    'the fresh cache spliced on a quiet turn',
  );
});

Deno.test('deadline race: a pipeline that wins its race persists exactly once', async () => {
  const updates: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history: baseHistory(),
    publisher: makePublisher([]),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' }, contextRecallEnabled: true },
    runId: 'test',
    pregameWindowMs: 5000,
    deps: makeDeps(),
  });
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(updates.filter((u) => 'intuition_payload' in u).length, 1);
  assertEquals(updates.filter((u) => 'context_recall_payload' in u).length, 1);
});

// --- The shared window -------------------------------------------------------

// A stale-rounds cache that is wall-clock fresh: the deterministic
// verdict is 'stale' (round fuse), which is one of the two
// gate-eligible shapes (the other is a null verdict over a behind
// cache) - either way the gate runs.
function staleFuseHistory(): Msg[] {
  const currentRound = 1 + STALE_FUSE_ROUNDS;
  return [
    { role: 'system', content: 'BASELINE' },
    ...Array.from({ length: currentRound }, (): Msg => ({ role: 'user', content: 'turn' })),
    { role: 'system', content: 'METADATA' },
  ];
}

function wallFreshCache(): IntuitionPayload {
  // Band + column match the test mood so the MOOD trigger stays quiet
  // and the round fuse ('stale') is the deterministic verdict - the
  // only verdict shape the gate consumes.
  return intuitionPayload({
    computed_at_round: 1,
    computed_at_at: Date.now(),
    computed_at_band: 1,
    computed_at_column: 'confident',
  });
}

Deno.test('shared window: on a gate turn the pipelines start after the gate settles and still die at the shared instant', async () => {
  const history = staleFuseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  const hung = deferredIntuition();
  const order: string[] = [];
  const t0 = Date.now();
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: wallFreshCache(), context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' } },
    runId: 'test',
    pregameWindowMs: 60,
    deps: makeDeps({
      runIntuitionPipeline: () => {
        order.push('intuition-started');
        return hung.promise;
      },
      runPivotGate: async () => {
        await new Promise((r) => setTimeout(r, 60));
        order.push('gate-settled');
        return null;
      },
    }),
  });
  const elapsed = Date.now() - t0;

  assertEquals(order[0], 'gate-settled', 'intuition starts only after the gate settles');
  // The pipeline's budget is the REMAINING window, not a fresh one: the
  // stage ends at the shared instant (~60ms), never gate-wait + window
  // (~120ms).
  assert(elapsed < 110, `stage exceeded the shared window: ${elapsed}ms`);
  // The hung intuition degrades to the wall-fresh cache (present here),
  // not the pulse.
  const intuitionRow = history.find((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER));
  assert(intuitionRow, 'intuition think row spliced');
  assert(intuitionRow.content!.includes('SYNTH'), 'the fresh cache injected');
  assert(
    !intuitionRow.content!.includes(FALLBACK_LINE),
    'no fallback pulse when a fresh cache exists',
  );
});

Deno.test('shared window: a samskara window loser splices no thinks and does not throw', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: null, context_recall_payload: null }, []),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: {},
    runId: 'test',
    pregameWindowMs: 20,
    deps: makeDeps({
      getCompoundSummary: () => new Promise(() => {}),
    }),
  });

  // Intuition and recall are disabled here, so the only thinks would be
  // samskara's - and the bundle lost the window. The coalesce keeps the
  // never-throws contract: no compound/fire rows, nothing else touched.
  assertEquals(history.length, 3, 'no samskara think rows spliced');
  assertEquals(count(events, 'priming_start', 'samskara'), 1);
});

Deno.test('shared window: a gate veto splices the fresh cache, runs no pipeline, and never the pulse', async () => {
  const history = staleFuseHistory();
  const events: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  let pipelineRan = false;
  await runServerPriming({
    adminClient: makeAdmin({ intuition_payload: wallFreshCache(), context_recall_payload: null }, updates),
    userId: 'u',
    threadId: 't',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    priming: { intuitionModelId: 'fast', intuitionMood: { band: 1, column: 'confident' } },
    runId: 'test',
    pregameWindowMs: 5000,
    deps: makeDeps({
      runIntuitionPipeline: () => {
        pipelineRan = true;
        return Promise.resolve(intuitionPayload());
      },
      runPivotGate: () => Promise.resolve(GATE_FIRE_THRESHOLD - 0.5),
    }),
  });

  assertEquals(pipelineRan, false, 'a vetoed verdict must not start the pipeline');
  assertEquals(updates.filter((u) => 'intuition_payload' in u).length, 0, 'cache was already fresh - no persist');
  const intuitionRows = history.filter((m) => (m.content ?? '').includes(INTUITION_THINK_MARKER));
  assertEquals(intuitionRows.length, 1, 'exactly one intuition think row');
  assert(intuitionRows[0].content!.includes('SYNTH'), 'the fresh cache injected');
  assert(
    !intuitionRows[0].content!.includes(FALLBACK_LINE),
    'no fallback pulse joins a fresh cache',
  );
});

// --- the rules block --------------------------------------------------------
//
// The rules fire rides the same pregame window and splices a
// SYSTEM-role block (not a <think> row) BEFORE the think chain: both
// splices target history.length - 1 (the trailing metadata row's
// index), so splice ORDER decides the arrangement. The contracted wire
// order is [..., user, RULES, thinks..., metadata] - the think chain
// keeps its documented "closest to the generation point" position.

Deno.test('rules: block splices between the user message and the think chain', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin(null, []),
    userId: 'u-1',
    threadId: 't-1',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    runId: 'test',
    deps: makeDeps({
      fireRules: () =>
        Promise.resolve({
          body: 'RULES-BLOCK-BODY',
          rules: [{ id: 'r-1', statement: 'R1' }],
        }),
    }),
  });
  // [0]=BASELINE, [1]=user, [2]=RULES, [3]=COMPOUND, [4]=FIRE, [5]=INTUITION, [6]=METADATA
  assert(
    history[2].content!.includes('RULES-BLOCK-BODY'),
    'rules block lands right after the conversation tail',
  );
  assertEquals(history[2].role, 'system', 'rules are a system-role block, not a think row');
  assert(
    history[3].content!.includes('COMPOUND') && history[3].role === 'assistant',
    'the think chain follows the rules block (recency position preserved)',
  );
  assertEquals(history[history.length - 1].content, 'METADATA', 'metadata must stay last on the wire');
  assert(
    events.some((e) => e.type === 'rules_fired'),
    'the rules_fired payload event reaches the stream',
  );
});

Deno.test('rules: a null fire result splices nothing and publishes no event', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  await runServerPriming({
    adminClient: makeAdmin(null, []),
    userId: 'u-1',
    threadId: 't-1',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    runId: 'test',
    deps: makeDeps({ fireRules: () => Promise.resolve(null) }),
  });
  assert(
    !history.some((m) => m.content!.includes('RULES')),
    'no rules row on a null fire',
  );
  assert(
    !events.some((e) => e.type === 'rules_fired'),
    'no rules_fired event without a block',
  );
});

Deno.test('rules: the rulesEnabled=false gate suppresses the block even when the fire would render', async () => {
  const history = baseHistory();
  const events: Record<string, unknown>[] = [];
  // The settings gate reads the SAME profiles row readThreadCaches
  // does (one builder), so the thread row carries the settings blob.
  await runServerPriming({
    adminClient: makeAdmin({ settings: { rulesEnabled: false } }, []),
    userId: 'u-1',
    threadId: 't-1',
    apiKey: 'k',
    history,
    publisher: makePublisher(events),
    runId: 'test',
    deps: makeDeps({
      fireRules: () =>
        Promise.resolve({
          body: 'RULES-BLOCK-BODY',
          rules: [{ id: 'r-1', statement: 'R1' }],
        }),
    }),
  });
  assertEquals(
    history.filter((m) => m.content === 'RULES-BLOCK-BODY').length,
    0,
    'toggle off: no rules block on the wire',
  );
  assert(
    !events.some((e) => e.type === 'rules_fired'),
    'toggle off: no rules_fired event',
  );
});
