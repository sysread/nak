// Pure-logic coverage for the context-recall candidates block: source
// numbering, the rendered block the chat model reads, citation
// projection, the suppression filter chain, and the drill-down parse.
// The pipeline has no LLM in it (the narrative-smoothing pass was
// removed for latency), so everything here is deterministic.
import { assert, assertEquals } from 'jsr:@std/assert';
import { __test } from '../venice/priming/context-recall.ts';
import { type ContextIndex } from '../venice/priming/context-recall.ts';

const {
  citationsFromSources,
  numberRecallSources,
  renderCandidatesBlock,
  renderFollowupBlock,
  renderRecallNote,
  filterCandidates,
  parseDrilldowns,
  suppressIdsFromRows,
} = __test;

function sampleIndex(): ContextIndex {
  return {
    memories: [
      {
        id: 'm1',
        label: 'Besan ratio',
        data: 'Uses 25g besan.',
        confidence_tag: null,
        created_at: '2026-05-27T10:00:00.000Z',
        similarity: 0.61,
      },
      {
        id: 'm2',
        label: 'Hydration',
        data: 'Prefers high hydration.',
        confidence_tag: 'shaky',
        created_at: '2026-03-02T00:00:00.000Z',
        similarity: 0.55,
      },
    ],
    conversations: [
      {
        id: 'c1',
        title: 'Prior bake',
        similarity: 0.52,
        excerpt: 'the starter smelled like acetone after day 4',
      },
    ],
    wiki: [{ id: 'w1', title: 'Tangzhong', similarity: 0.44, excerpt: null }],
    followups: [],
  };
}

Deno.test('numberRecallSources numbers memories, then conversations, then wiki', () => {
  const sources = numberRecallSources(sampleIndex());
  assertEquals(
    sources.map((s) => [s.index, s.kind, s.id]),
    [
      [1, 'memory', 'm1'],
      [2, 'memory', 'm2'],
      [3, 'conversation', 'c1'],
      [4, 'wiki', 'w1'],
    ],
  );
});

Deno.test('numberRecallSources anchors memory dates and carries confidence', () => {
  const sources = numberRecallSources(sampleIndex());
  assertEquals(sources[0].recordedDate, '2026-05-27');
  assertEquals(sources[1].recordedDate, '2026-03-02');
  assertEquals(sources[1].confidenceTag, 'shaky');
  // Refs carry no date or confidence.
  assertEquals(sources[2].recordedDate, null);
  assertEquals(sources[2].confidenceTag, null);
});

Deno.test('renderCandidatesBlock formats each kind with its drill-down, flagging low confidence', () => {
  const block = renderCandidatesBlock(numberRecallSources(sampleIndex()));
  assertEquals(
    block,
    [
      '[1] (memory, recorded 2026-05-27) Besan ratio: Uses 25g besan. (memory_get id: m1)',
      '[2] (memory, recorded 2026-03-02, shaky) Hydration: Prefers high hydration. (memory_get id: m2)',
      '[3] (prior conversation) Prior bake (conversation_get id: c1): "the starter smelled like acetone after day 4"',
      '[4] (wiki article) Tangzhong (wiki tool, op=get, id: w1)',
    ].join('\n'),
  );
});

Deno.test('renderCandidatesBlock truncates long bodies and excerpts at the note budget', () => {
  const long = 'x'.repeat(400);
  const index = sampleIndex();
  index.memories[0].data = long;
  index.conversations[0].excerpt = long;
  const block = renderCandidatesBlock(numberRecallSources(index));
  // 240-char cap + the ellipsis, on both the body and the excerpt.
  const bodyHit = block.split('\n')[0];
  const excerptHit = block.split('\n')[2];
  assert(bodyHit.includes(`${'x'.repeat(240)}...`));
  assert(!bodyHit.includes(`${'x'.repeat(241)}`));
  assert(excerptHit.includes(`${'x'.repeat(240)}...`));
});

Deno.test('citationsFromSources projects to persisted citation rows', () => {
  const citations = citationsFromSources(numberRecallSources(sampleIndex()));
  assertEquals(citations, [
    { index: 1, kind: 'memory', id: 'm1', label: 'Besan ratio' },
    { index: 2, kind: 'memory', id: 'm2', label: 'Hydration' },
    { index: 3, kind: 'conversation', id: 'c1', label: 'Prior bake' },
    { index: 4, kind: 'wiki', id: 'w1', label: 'Tangzhong' },
  ]);
});

Deno.test('renderRecallNote frames candidates + followups; empty index renders empty', () => {
  const note = renderRecallNote(sampleIndex(), numberRecallSources(sampleIndex()));
  assert(note.includes('POSSIBLY-RELATED RECALL'));
  assert(note.includes('confirm each against their actual needs'));
  // The sample index carries no follow-ups - the follow-ups section is
  // conditional on the index, and its rendering is covered by its own
  // test below.
  assert(!note.includes('OPEN FOLLOW-UPS'));

  const empty: ContextIndex = {
    memories: [],
    conversations: [],
    wiki: [],
    followups: [],
  };
  assertEquals(renderRecallNote(empty, []), '');
});

Deno.test('filterCandidates: suppression first, then floor, then top-k', () => {
  const hits = [
    { id: 'a', similarity: 0.9 },
    { id: 'b', similarity: 0.8 },
    { id: 'c', similarity: 0.7 },
    { id: 'd', similarity: 0.2 },
    { id: 'e', similarity: null },
    { id: 'f', similarity: 0.6 },
  ];
  // 'a' suppressed (recently reported): 'b' backfills into slot one and
  // the freed slot pulls 'e' in - input order is the ranking (the RPC
  // already ranked; null-similarity rows ride after scored ones), and
  // the floor-exempt 'e' fills the third slot before 'f' is reached.
  const out = filterCandidates(hits, new Set(['a']), 0.35, 3);
  assertEquals(out.map((h) => h.id), ['b', 'c', 'e']);
  // 'd' is below the floor; 'e' (null similarity) is floor-exempt.
  const noSuppression = filterCandidates(hits, new Set(), 0.35, 6);
  assertEquals(noSuppression.map((h) => h.id), ['a', 'b', 'c', 'e', 'f']);
  // The cut at k=2 holds even when nothing is suppressed.
  const cut = filterCandidates(hits, new Set(), 0.35, 2);
  assertEquals(cut.map((h) => h.id), ['a', 'b']);
});

Deno.test('parseDrilldowns recovers ids from persisted tool_calls shapes', () => {
  const rows = [
    {
      id: 'call-1',
      type: 'function',
      function: {
        name: 'memory_get',
        arguments: JSON.stringify({ id: 'm1' }),
      },
    },
    {
      id: 'call-2',
      type: 'function',
      function: {
        name: 'wiki',
        arguments: JSON.stringify({ op: 'get', id: 'w1' }),
      },
    },
    {
      id: 'call-3',
      type: 'function',
      function: {
        name: 'wiki',
        // A wiki SAVE also carries an id - it is not a lookup.
        arguments: JSON.stringify({ op: 'save', id: 'w2', title: 'x' }),
      },
    },
    {
      id: 'call-4',
      type: 'function',
      function: {
        name: 'conversation_get',
        arguments: JSON.stringify({ id: 'c1', query: 'bakes' }),
      },
    },
    {
      id: 'call-5',
      type: 'function',
      function: { name: 'research_docs', arguments: JSON.stringify({ q: 'x' }) },
    },
    {
      id: 'call-6',
      type: 'function',
      function: { name: 'memory_get', arguments: 'not-json' },
    },
  ];
  const ids = parseDrilldowns(rows).map((l) => l.id);
  // m1 + w1 + c1; the wiki save and the non-drill-down tool are absent.
  assertEquals(ids.sort(), ['c1', 'm1', 'w1']);
});

Deno.test('suppressIdsFromRows walks newest-first and pairs lookups with the consuming usage row', () => {
  const rows = [
    // Newest terminal row: usage 5000 (the current context size).
    { tool_calls: null, usage: { prompt_tokens: 5000 } },
    // A mid-chain row (no usage): its drill-down consumed by the row
    // ABOVE (5000) - distance 0, suppressed.
    {
      tool_calls: [
        {
          id: 'c2',
          type: 'function',
          function: { name: 'wiki', arguments: JSON.stringify({ op: 'get', id: 'w1' }) },
        },
      ],
      usage: null,
    },
    // Older terminal row: usage 3000. Its drill-down consumed at 5000 -
    // distance 2000.
    {
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'memory_get', arguments: JSON.stringify({ id: 'm1' }) },
        },
      ],
      usage: { prompt_tokens: 3000 },
    },
  ];
  // Threshold 1500: 'w1' (distance 0) suppressed; 'm1' (distance 2000)
  // re-nominates - it aged out of attention.
  const out = __test.suppressIdsFromRows(rows, 1500);
  assertEquals(out.currentContextTokens, 5000);
  assertEquals([...out.suppressedIds], ['w1']);
});

Deno.test('suppressIdsFromRows: unknown and negative distance fail toward re-exposure', () => {
  // No usage row anywhere: nothing can be suppressed.
  const noUsage = [
    {
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'memory_get', arguments: JSON.stringify({ id: 'm1' }) },
        },
      ],
      usage: null,
    },
  ];
  assertEquals([...__test.suppressIdsFromRows(noUsage, 100).suppressedIds], []);

  // A shrunken context (newest usage row SMALLER than the consuming
  // row): negative distance re-nominates.
  const shrunk = [
    { tool_calls: null, usage: { prompt_tokens: 500 } },
    {
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'memory_get', arguments: JSON.stringify({ id: 'm1' }) },
        },
      ],
      usage: { prompt_tokens: 3000 },
    },
  ];
  assertEquals([...__test.suppressIdsFromRows(shrunk, 100).suppressedIds], []);
});

Deno.test('renderFollowupBlock labels the three epistemic states, uncited', () => {
  // Follow-ups never join the numbered source list - no citations, no
  // drill-down - and the state labels are computed by the gather, so
  // the render is a pure projection of (state, proactive).
  const block = renderFollowupBlock([
    {
      id: 'f1',
      question: 'Ask how the lasagna turned out',
      context: 'Planned a ricotta lasagna for Saturday',
      state: 'pending',
      proactive: true,
      surface_count: 1,
    },
    {
      id: 'f2',
      question: 'Ask how the VP meeting went',
      context: '',
      state: 'pending',
      proactive: false,
      surface_count: 0,
    },
    {
      id: 'f3',
      question: 'Ask about the half-marathon',
      context: 'Race is next month',
      state: 'upcoming',
      proactive: false,
      surface_count: 0,
    },
  ]);
  assertEquals(
    block,
    [
      '- [due - you have been meaning to ask] Ask how the lasagna turned out (Planned a ricotta lasagna for Saturday)',
      '- [outcome unknown] Ask how the VP meeting went',
      '- [upcoming - has not happened yet] Ask about the half-marathon (Race is next month)',
    ].join('\n'),
  );
});
