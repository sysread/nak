// Unit coverage for the samskara formation pipeline's pure parts.
//
// The prompt assertions pin the structural contract each phase's
// parser depends on, so a prompt edit that breaks the JSON shape
// fails here instead of silently degrading formation. The
// cluster/vector helpers get direct behavioural coverage - they shape
// what the minter sees and what provenance records.
import { assert, assertEquals } from 'jsr:@std/assert';
import probeSet from './fixtures/samskara-probe-set.json' with { type: 'json' };
import { __test } from '../venice/agents/samskara.ts';
import { VeniceError } from '../_shared/venice.ts';
import { EMBEDDING_MODEL } from '../_shared/backfill.ts';

const {
  ASSIMILATOR_PROMPT,
  RELATOR_PROMPT,
  MINTER_PROMPT,
  COMPOUND_SUMMARY_PROMPT,
  SMOOTHING_RUBRIC_PROMPT,
  SAMSKARA_MODEL,
  TAIL_ASSIMILATE_CAP,
  SWEEP_ASSIMILATE_CAP,
  STALE_REGEN_SWEEP_CAP,
  runStaleCompoundRegenLane,
  MINT_DEDUP_COSINE,
  MINT_CLUSTER_COSINE_FLOOR,
  PAIR_RELATE_COSINE_FLOOR,
  MINT_CLUSTER_MAX,
  MINT_CLUSTER_MIN,
  POPULATION_TRIPWIRE,
  DENSITY_FLOOR,
  DENSITY_K,
  ASSOC_HUBS_PER_TICK,
  buildTopicalCluster,
  buildAssociationCluster,
  cosine,
  subtractVector,
  doubtForAssimilation,
  isCleanSummaryParagraph,
  isCleanRubricBlock,
  insertMint,
  parseVector,
  stripJsonFence,
} = __test;

// --- prompt structural contracts ------------------------------------------

Deno.test('assimilator prompt names the three output fields', () => {
  for (const field of ['"situation"', '"outcome"', '"valence"']) {
    assert(ASSIMILATOR_PROMPT.includes(field), `missing ${field}`);
  }
  assert(ASSIMILATOR_PROMPT.includes('no markdown fence'));
});

Deno.test('assimilator prompt explains the optional second-thoughts doubt', () => {
  // The doubt payload field and its three dispositions must stay
  // named in the prompt - agentAssimilate attaches
  // `assistant_second_thoughts` and an unexplained field would read
  // as noise to the fast tier.
  assert(ASSIMILATOR_PROMPT.includes('assistant_second_thoughts'));
  for (const d of ['hedge', 'reframe', 'correct']) {
    assert(ASSIMILATOR_PROMPT.includes(`"${d}"`), `missing disposition ${d}`);
  }
  assert(ASSIMILATOR_PROMPT.includes('acted'));
});

Deno.test('doubtForAssimilation: doubts pass, conviction and junk read as null', () => {
  const doubt = doubtForAssimilation({
    v: 1,
    disposition: 'reframe',
    note: '  did they mean the other thing?  ',
    acted: true,
    model: 'm',
    computed_at: 1,
  });
  assert(doubt !== null);
  assertEquals(doubt!.disposition, 'reframe');
  assertEquals(doubt!.note, 'did they mean the other thing?');
  assertEquals(doubt!.acted, true);

  // Conviction is the base-rate no-op verdict - never forwarded.
  assertEquals(
    doubtForAssimilation({ v: 1, disposition: 'conviction', note: '', model: 'm', computed_at: 1 }),
    null,
  );
  // Absent / malformed / wrong-version shapes read as "no doubt".
  assertEquals(doubtForAssimilation(null), null);
  assertEquals(doubtForAssimilation('hedge'), null);
  assertEquals(doubtForAssimilation({ v: 2, disposition: 'hedge' }), null);
  assertEquals(doubtForAssimilation({ v: 1, disposition: 'unsure' }), null);
  // Missing note / acted coerce to safe defaults rather than dropping
  // the doubt.
  const bare = doubtForAssimilation({ v: 1, disposition: 'correct' });
  assert(bare !== null);
  assertEquals(bare!.note, '');
  assertEquals(bare!.acted, false);
});

Deno.test('relator prompt enumerates all five kinds', () => {
  for (const kind of ['pattern', 'contrast', 'prerequisite', 'consequence', 'orthogonal']) {
    assert(RELATOR_PROMPT.includes(`"${kind}"`), `missing kind ${kind}`);
  }
  assert(RELATOR_PROMPT.includes('Bias toward orthogonal'));
});

Deno.test('the minter prompt carries the confirm-gated output shape', () => {
  for (const field of [
    '"confirm"',
    '"prediction"',
    '"inner_voice"',
    '"valence"',
    '"confidence"',
  ]) {
    assert(MINTER_PROMPT.includes(field), `missing ${field}`);
  }
  assert(MINTER_PROMPT.includes('confirm:false'));
});

// The candor contract. Without it the minter drifts toward flattering,
// user-facing phrasing (the 2026-09 reset corpus: 72% warm-valence
// claims, zero about the assistant's own misfires, side-taking in the
// user's interpersonal disputes) because nothing told it the claim is
// private and exists to make a future assistant accurate.
Deno.test('minter prompts state the private audience and the candor rule', () => {
  assert(MINTER_PROMPT.includes('The user never sees it'));
  assert(MINTER_PROMPT.includes('the assistant tends to Y with this user'));
  assert(MINTER_PROMPT.includes('Do not take sides'));
  assert(MINTER_PROMPT.includes('welcomes correction or pushback'));
});

// The minter reads whole rounds. Outcomes are where corrections and
// assistant misfires are recorded; a prompt that only described
// situations would leave the model ignoring the half of the payload
// that carries friction.
Deno.test('minter prompt describes the observation payload with outcomes', () => {
  assert(MINTER_PROMPT.includes('"sample_observations"'));
  assert(MINTER_PROMPT.includes('"outcome"'));
  assert(MINTER_PROMPT.includes('"valence"'));
  assert(MINTER_PROMPT.includes('"sample_labels"'));
});

// Confidence used to be uninformative (50 of 54 fresh claims at 0.94
// to 0.97) because the prompt gave no scale.
Deno.test('minter prompt anchors the confidence scale', () => {
  assert(MINTER_PROMPT.includes('Confidence is a bet, not a courtesy'));
  assert(MINTER_PROMPT.includes('0.5 means'));
  assert(MINTER_PROMPT.includes('0.9 means'));
});

Deno.test('compound summary prompt forbids the leaky failure modes', () => {
  assert(COMPOUND_SUMMARY_PROMPT.includes('Do not mention the word\n"samskara"'));
  assert(COMPOUND_SUMMARY_PROMPT.includes('third person'));
  assert(COMPOUND_SUMMARY_PROMPT.includes('Do not enumerate or list'));
});

// The summary is honest but deliberately softer than the minter: it
// must carry the friction the claims show without turning the start of
// every conversation into a warning label.
Deno.test('compound summary prompt asks for candor without hostility', () => {
  assert(COMPOUND_SUMMARY_PROMPT.includes('private working model'));
  assert(COMPOUND_SUMMARY_PROMPT.includes('Do not invent\nfriction'));
  assert(COMPOUND_SUMMARY_PROMPT.includes('do not lead with it'));
  assert(COMPOUND_SUMMARY_PROMPT.includes('clear-eyed, not wary'));
});

Deno.test('the smoothing-rubric prompt carries the floor rule (specialize, never weaken)', () => {
  // The bless-the-disease guard: a per-user rubric built from the
  // user's own patterns could license softer behavior if it could
  // weaken the fleet standard. The prompt must name the fixed
  // standard as the MINIMUM and forbid weakening it.
  assert(SMOOTHING_RUBRIC_PROMPT.includes('MINIMUM'));
  assert(SMOOTHING_RUBRIC_PROMPT.includes('only ADD or SHARPEN'));
  assert(SMOOTHING_RUBRIC_PROMPT.includes('must not\nweaken, soften, or license exceptions'));
  // The grounding rule: tells come from the claims, not invention.
  assert(SMOOTHING_RUBRIC_PROMPT.includes('Ground every tell in the claims'));
});

Deno.test('rubric shape guard: short prose only - cap, no structure', () => {
  const clean =
    'This user reads primary sources and distrusts summaries; validating a ' +
    'surface-level claim about distributed systems would be smoothing for them.';
  assert(isCleanRubricBlock(clean));
  assert(isCleanRubricBlock('  A short clean block.  '));
  // The 1200-char cap (the prompt asks under 1000; the guard keeps
  // ~2x headroom over what the model actually writes).
  assert(!isCleanRubricBlock('x'.repeat(1201)));
  // Headings, lists, JSON braces, and the json word are structure leaks.
  assert(!isCleanRubricBlock('## Calibration\nThis user wants facts.'));
  assert(!isCleanRubricBlock('- tell one\n- tell two'));
  assert(!isCleanRubricBlock('1. First tell'));
  assert(!isCleanRubricBlock('{"tell": "x"}'));
  assert(!isCleanRubricBlock('The user prefers json output.'));
  // Empty never validates.
  assert(!isCleanRubricBlock('   '));
});

Deno.test('summary shape guard accepts a clean single third-person paragraph', () => {
  const clean =
    'This user digs beneath surfaces and probes underlying mechanisms, blending ' +
    'scientific curiosity with hard-won personal experience. They want depth as a ' +
    'means to clarity and respond best when complexity lands through a sharp analogy.';
  assert(isCleanSummaryParagraph(clean));
  assert(isCleanSummaryParagraph('  This user plans around weather windows.  '));
});

Deno.test('summary shape guard rejects reasoning-channel leak shapes', () => {
  // 2026-09-04 prod leak: deliberation blocks separated by blank lines.
  const blockLeak =
    'Let me analyze the samskaras to compose a paragraph about this user.\n\n' +
    'Key signals (strongest first):\n\n' +
    'Tensions to surface: depth vs clarity.\n\n' +
    'This user digs beneath surfaces.';
  assert(!isCleanSummaryParagraph(blockLeak));
  // Thinking preamble glued to the answer with no blank line.
  assert(!isCleanSummaryParagraph("Let me draft: This user digs beneath surfaces."));
  assert(!isCleanSummaryParagraph("I'll compose a paragraph. This user digs deep."));
  // Numbered/dashed list lines inside a single block.
  assert(!isCleanSummaryParagraph(
    'Signals:\n1. Weather and dog planning\n2. Deep analysis',
  ));
  assert(!isCleanSummaryParagraph('Plan:\n- probe mechanisms\n- distill'));
  // Empty input never validates.
  assert(!isCleanSummaryParagraph('   '));
});

// --- tuning constants -------------------------------------------------------

Deno.test('caps and thresholds hold their designed relationships', () => {
  assertEquals(SAMSKARA_MODEL, 'z-ai-glm-5-3-flash');
  // Tail cap stays small (the chain runs before reflection); the
  // sweep cap matches the fleet's per-tick queue convention.
  assert(TAIL_ASSIMILATE_CAP < SWEEP_ASSIMILATE_CAP);
  // The dedup threshold must sit ABOVE the cluster floor: rows that
  // merely share a topic (>= floor) must not auto-collapse as
  // duplicates (>= dedup).
  assert(MINT_DEDUP_COSINE > MINT_CLUSTER_COSINE_FLOOR);
  assert(MINT_CLUSTER_MIN >= 3);
  assert(MINT_CLUSTER_MAX >= MINT_CLUSTER_MIN);
  // Pinned to the exact value because it MUST mirror p_target_count on
  // samskara_collapse_by_cofiring (schema.sql). NOT a capacity limit:
  // density admission (samskara_density_check) is the routine limiter,
  // and this tripwire arms only on a pathological condition. Drift
  // re-opens the evidence-free overflow merge (RPC target higher than
  // this) or keeps the halt from arming (lower) - change both together.
  assertEquals(POPULATION_TRIPWIRE, 300);
  // Density admission: the entry gate. Floor calibrated on the
  // committed labeled probe set (claim-mean register): 0.40 counts
  // 71% of duplicate/same-topic pairs toward density while zero
  // unrelated pairs count. K=3 is conservative on the live corpus
  // (5/138 established claims K-dense). Floor must sit BELOW the
  // dedup bar on the same register - the density check exists to
  // catch the band the twin check deliberately lets through.
  assertEquals(DENSITY_FLOOR, 0.4);
  assertEquals(DENSITY_K, 3);
  assert(DENSITY_FLOOR < MINT_DEDUP_COSINE);
  // Bounded small on purpose: each hub is one minter call and the
  // probe runs every sweep tick - the cap IS the spend ceiling.
  assert(ASSOC_HUBS_PER_TICK >= 1 && ASSOC_HUBS_PER_TICK <= 5);
  // Centered-scale bars from the 2026-09-05 labeled probe set (80
  // pairs). Pinned exactly: drift here is recalibration drift. The
  // collapse RPC's p_cosine_floor (0.30 in schema.sql) must stay BELOW
  // MINT_DEDUP_COSINE so behaviourally-confirmed twins the mint bar
  // let through still get reaped; schema.sql moves in the same PR if
  // these move.
  assertEquals(MINT_DEDUP_COSINE, 0.5);
  assertEquals(MINT_CLUSTER_COSINE_FLOOR, 0.05);
  assertEquals(PAIR_RELATE_COSINE_FLOOR, -0.2);
});

Deno.test('probe-set fixture holds the labeled calibration data', () => {
  // The bars above were solved against this hand-labeled set; it lives
  // in the repo so the AUC claims stay verifiable and the next
  // embedding rotation re-scores instead of re-labeling from scratch.
  // Scored under CLAIM-mean centering - the scale
  // samskara_nearest_by_prediction applies. See the file's _meta block
  // and docs/dev/samskara.md "Similarity calibration".
  const fixture = probeSet as {
    _meta: { scored_under: string };
    pairs: { label: string; sim_claim_mean: number }[];
  };
  assertEquals(fixture.pairs.length, 80);
  assert(fixture._meta.scored_under.includes('CLAIM-mean'));
  const counts: Record<string, number> = {};
  for (const p of fixture.pairs) counts[p.label] = (counts[p.label] ?? 0) + 1;
  assertEquals(counts, { duplicate: 12, 'same-topic': 19, related: 28, unrelated: 21 });

  // The density floor's operating point, recomputed from the fixture
  // so the comment's calibration numbers stay verifiable rather than
  // folklore: at DENSITY_FLOOR the same-idea classes (duplicate +
  // same-topic) must keep the clear majority of their pairs above the
  // floor while NO unrelated pair counts (a related pair may - it
  // takes K of them to reject, and K same-idea neighbors are the
  // real signal).
  const sameIdeaAbove = fixture.pairs.filter(
    (p) => (p.label === 'duplicate' || p.label === 'same-topic') && p.sim_claim_mean >= DENSITY_FLOOR,
  ).length;
  const unrelatedAbove = fixture.pairs.filter(
    (p) => p.label === 'unrelated' && p.sim_claim_mean >= DENSITY_FLOOR,
  ).length;
  const sameIdeaTotal = counts['duplicate'] + counts['same-topic'];
  assertEquals(sameIdeaAbove, 22); // 71% of 31 - the floor keeps most of the occupied mass
  assertEquals(unrelatedAbove, 0); // the floor never counts an unrelated pair
  assert(sameIdeaAbove > sameIdeaTotal / 2);
});

Deno.test('insertMint stamps the embedding model on every mint row', async () => {
  // A mint is the one write path that lands a vector OUTSIDE the
  // backfill (inline at write time). An unstamped row is invisible to
  // the rotation audit's per-model grouping and only gets stamped by
  // the deploy-time repair block - a per-deploy bandage for a
  // write-time fact. This pins the stamp to the SAME EMBEDDING_MODEL
  // constant the embedder runs, so a rotation updates both in one
  // edit.
  const inserted: Record<string, unknown>[] = [];
  const fakeAdmin = {
    from: (table: string) => {
      // samskara_provenance follows the samskaras insert; its upsert
      // is best-effort in insertMint, so an empty success suffices.
      const c: Record<string, unknown> = {};
      c.insert = (row: Record<string, unknown>) => {
        if (table === 'samskaras') inserted.push(row);
        return c;
      };
      c.select = () => c;
      c.single = () =>
        Promise.resolve({ data: { id: 'mint-1' }, error: null });
      c.upsert = () => Promise.resolve({ data: null, error: null });
      return c;
    },
  } as unknown as Parameters<typeof insertMint>[0];

  // No Supabase env in tests: publishSamskaraMint probes
  // SUPABASE_URL/SERVICE_ROLE and returns early (no broadcast) - the
  // permission probe itself is granted by the test task's env access.
  const id = await insertMint(
    fakeAdmin,
    'user-1',
    // Logger: no env in tests -> broadcast skips; console mirror only.
    {
      trace: () => {},
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      notify: () => {},
      flush: () => Promise.resolve(),
    },
    { prediction: 'p', innerVoice: '', valence: 0.1, confidence: 0.9 },
    new Array(2048).fill(0),
    [],
  );
  assertEquals(id, 'mint-1');
  assertEquals(inserted.length, 1);
  assertEquals(inserted[0].embedding_model, EMBEDDING_MODEL);
});

// --- helpers ----------------------------------------------------------------

function unit(...vals: number[]): number[] {
  const norm = Math.sqrt(vals.reduce((s, v) => s + v * v, 0));
  return vals.map((v) => v / norm);
}

Deno.test('cosine: orthogonal, identical, and zero-norm inputs', () => {
  assertEquals(cosine([1, 0], [0, 1]), 0);
  assert(Math.abs(cosine([1, 2, 3], [1, 2, 3]) - 1) < 1e-9);
  // Zero-norm signals an unusable embedding and must read as
  // "maximally dissimilar", not NaN.
  assertEquals(cosine([], [1, 2]), -1);
  assertEquals(cosine([0, 0], [1, 2]), -1);
});

Deno.test('buildTopicalCluster keeps same-topic rows and drops strays (raw fallback)', () => {
  const seedEmb = unit(1, 0, 0);
  const near = unit(0.9, 0.1, 0); // cosine ~0.99 vs seed
  const far = unit(0, 1, 0); // cosine 0 vs seed
  const rows = [
    { id: 'seed', situation: 's', outcome: 'o', valence: 0, embedding: seedEmb },
    { id: 'near', situation: 's', outcome: 'o', valence: 0, embedding: near },
    { id: 'far', situation: 's', outcome: 'o', valence: 0, embedding: far },
    { id: 'broken', situation: 's', outcome: 'o', valence: 0, embedding: [] },
  ];
  // Null mean = the fresh-user fallback: raw cosine, no centering.
  const cluster = buildTopicalCluster(rows, null);
  assertEquals(
    cluster.map((r) => r.id),
    ['seed', 'near'],
  );
});

Deno.test('buildTopicalCluster caps the cluster at MINT_CLUSTER_MAX', () => {
  const emb = unit(1, 0);
  const rows = Array.from({ length: MINT_CLUSTER_MAX + 3 }, (_, i) => ({
    id: `r${i}`,
    situation: 's',
    outcome: 'o',
    valence: 0,
    embedding: emb,
  }));
  assertEquals(buildTopicalCluster(rows, null).length, MINT_CLUSTER_MAX);
});

Deno.test('buildTopicalCluster centers before the cosine when a mean is present', () => {
  // Both rows share a large common component (the anisotropy stand-in):
  // raw cosine says "near-duplicate", but the shared component IS the
  // corpus mean, so the centered vectors are orthogonal - the cluster
  // must drop the second row.
  const mean = [1, 0, 0];
  const a = [1, 0.3, 0];
  const b = [1, 0, 0.3];
  assert(cosine(a, b) > MINT_CLUSTER_COSINE_FLOOR, 'raw cosine must clear the floor for this test to bite');
  const rows = [
    { id: 'seed', situation: 's', outcome: 'o', valence: 0, embedding: a },
    { id: 'twin', situation: 's', outcome: 'o', valence: 0, embedding: b },
  ];
  const cluster = buildTopicalCluster(rows, mean);
  assertEquals(cluster.map((r) => r.id), ['seed']);
});

Deno.test('subtractVector subtracts element-wise and tolerates length mismatch', () => {
  assertEquals(subtractVector([2, 3, 4], [1, 1, 1]), [1, 2, 3]);
  assertEquals(subtractVector([1, 2], []), [1, 2]);
  assertEquals(subtractVector([1, 2], [1, 2, 3]), [1, 2]);
});

Deno.test('buildAssociationCluster: hub first, distinct partners, all labels, summed reinforcement', () => {
  const edge = (
    association_id: string,
    partner_id: string,
    label: string,
    reinforcement: number,
  ) => ({
    association_id,
    label,
    kind: 'pattern',
    reinforcement,
    hub_id: 'hub',
    hub_situation: 'hub-sit',
    hub_outcome: 'hub-out',
    hub_valence: 0.4,
    partner_id,
    partner_situation: `sit-${partner_id}`,
    partner_outcome: `out-${partner_id}`,
    partner_valence: -0.5,
  });
  // Two edges to partner A (different labels) + one to partner B.
  const edges = [
    edge('e1', 'A', 'both seek mechanisms', 3),
    edge('e2', 'A', 'both are terse', 2),
    edge('e3', 'B', 'both reference cost', 1),
  ];
  const cluster = buildAssociationCluster(edges);
  // Members dedup on partner: hub + A + B = 3 member rows / observations.
  // Each observation carries the whole round (situation, outcome,
  // valence) - the minter must see how rounds landed, not just what was
  // asked.
  assertEquals(cluster.memberIds, ['hub', 'A', 'B']);
  assertEquals(cluster.observations, [
    { situation: 'hub-sit', outcome: 'hub-out', valence: 0.4 },
    { situation: 'sit-A', outcome: 'out-A', valence: -0.5 },
    { situation: 'sit-B', outcome: 'out-B', valence: -0.5 },
  ]);
  // Labels are per-edge, partner-duplicates kept (A contributes two).
  assertEquals(cluster.labels, [
    'both seek mechanisms',
    'both are terse',
    'both reference cost',
  ]);
  // Reinforcement sums across every edge, not deduped.
  assertEquals(cluster.reinforcementSum, 6);
});

Deno.test('parseVector handles pgvector text, arrays, and garbage', () => {
  assertEquals(parseVector('[0.5,1.5]'), [0.5, 1.5]);
  assertEquals(parseVector([1, 2]), [1, 2]);
  assertEquals(parseVector('not json'), []);
  assertEquals(parseVector(null), []);
  assertEquals(parseVector('{"a":1}'), []);
});

Deno.test('stripJsonFence unwraps fenced and bare payloads alike', () => {
  assertEquals(stripJsonFence('```json\n{"a":1}\n```'), '{"a":1}');
  assertEquals(stripJsonFence('```\n{"a":1}\n```'), '{"a":1}');
  assertEquals(stripJsonFence('  {"a":1}  '), '{"a":1}');
});

// --- Stale-summary catch-up lane ------------------------------------------
//
// The lane's driver logic, pinned with injected deps: who gets probed
// (selection order is SQL-side - oldest first - so these pin the
// driver's cap, skip, and failure policy, not the ordering).

Deno.test('stale-summary lane: probes selected users, skipping this tick\'s rotation users', async () => {
  const probed: string[] = [];
  const result = await runStaleCompoundRegenLane(
    {
      selectStaleUsers: async (limit) => ['u-old', 'u-current', 'u-old2'].slice(0, limit),
      regen: async (u) => {
        probed.push(u);
        return true;
      },
    },
    { cap: 5, skipUserIds: new Set(['u-current']) },
  );
  // u-current was probed by the rotation this tick; re-probing buys
  // nothing (its regen landed or is claim-parked behind the TTL).
  assertEquals(probed, ['u-old', 'u-old2']);
  assertEquals(result, { probed: 2, regenerated: 2 });
});

Deno.test('stale-summary lane: the per-tick cap bounds probes even when the selector over-returns', async () => {
  const probed: string[] = [];
  const result = await runStaleCompoundRegenLane(
    {
      selectStaleUsers: async () => ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7'],
      regen: async (u) => {
        probed.push(u);
        return true;
      },
    },
    { cap: 5, skipUserIds: new Set() },
  );
  assertEquals(probed.length, 5);
  assertEquals(result.regenerated, 5);
});

Deno.test('stale-summary lane: a rate-limited regen stops the lane for the tick', async () => {
  const probed: string[] = [];
  const result = await runStaleCompoundRegenLane(
    {
      selectStaleUsers: async () => ['u1', 'u2', 'u3'],
      regen: async (u) => {
        probed.push(u);
        if (u === 'u1') throw new VeniceError('Venice 429', 'rate_limit');
        return true;
      },
    },
    { cap: 5, skipUserIds: new Set() },
  );
  assertEquals(probed, ['u1']);
  assertEquals(result, { probed: 1, regenerated: 0 });
});

Deno.test('stale-summary lane: a non-rate-limit regen failure skips the user, not the lane', async () => {
  const probed: string[] = [];
  const result = await runStaleCompoundRegenLane(
    {
      selectStaleUsers: async () => ['u-broken', 'u-fine'],
      regen: async (u) => {
        probed.push(u);
        if (u === 'u-broken') throw new Error('rpc boom');
        return true;
      },
    },
    { cap: 5, skipUserIds: new Set() },
  );
  assertEquals(probed, ['u-broken', 'u-fine']);
  assertEquals(result, { probed: 2, regenerated: 1 });
});

Deno.test('stale-summary lane cap stays small: one full regen per selected user per hour', () => {
  // The lane's spend ceiling. A lane user costs a whole regen (one
  // fast-model call plus reads), so it sits at half the queue-drain
  // cap the sweep's assimilate phase uses.
  assertEquals(STALE_REGEN_SWEEP_CAP, 5);
  assert(STALE_REGEN_SWEEP_CAP <= SWEEP_ASSIMILATE_CAP);
});
