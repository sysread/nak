/**
 * Unit coverage for the activity-summary builder - the collapsed
 * summary line of the ActivityCard (one per delivered tool-group
 * block). Pure functions, no runes, no DOM. The state and phrase
 * shapes pin the plan's state-and-transition matrix
 * (docs/dev/plans/activity-card-plan.md): state precedence is
 * pending > error > ok, the live phrase shows the first
 * still-pending call's activity, and the duration pill appears
 * whenever session-local timings exist regardless of outcome.
 */
import { describe, it, expect } from 'vitest';
import type { OpenAIToolCall } from '../src/lib/tools';
import type { Message } from '../src/lib/supabase';
import type { CallTiming } from '../src/lib/ui/tool-calls';
import { buildActivitySummary, collapsedTimerLine } from '../src/lib/ui/activity-summary';

function makeCall(
  id: string,
  name: string = 'memory_search',
  activity: string | null = 'Searching your memories'
): OpenAIToolCall {
  const args = activity
    ? JSON.stringify({ activity, query: 'x' })
    : JSON.stringify({ query: 'x' });
  return { id, type: 'function', function: { name, arguments: args } };
}

function okResult(): Message {
  return { content: '{"ok":true}' } as Message;
}

describe('buildActivitySummary state precedence', () => {
  it('is live when any call is pending, even alongside an errored one', () => {
    // The state-precedence rule (pending > error > ok): a round with
    // one failed and one in-flight call keeps the spinner until
    // nothing is pending, so the red state never competes with the
    // live one.
    const calls = [makeCall('c1'), makeCall('c2')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 100, error: true },
      c2: { startedAt: 50 },
    };
    const s = buildActivitySummary(calls, {}, timings, true, 200);
    expect(s.state).toBe('live');
    expect('glyph' in s).toBe(false);
  });

  it('is done-error once nothing is pending and a call failed', () => {
    const calls = [makeCall('c1'), makeCall('c2')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 100, error: true },
      c2: { startedAt: 0, endedAt: 150 },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.state).toBe('done-error');
    expect('glyph' in s).toBe(false);
    expect(s.failedNote).toBe('1 failed');
  });

  it('is done-ok with timings and no failures', () => {
    const calls = [makeCall('c1')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 120 },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.state).toBe('done-ok');
    expect('glyph' in s).toBe(false);
  });

  it('is done-ok-cold when there are no timings (history render)', () => {
    const calls = [makeCall('c1')];
    const results = { c1: okResult() };
    const s = buildActivitySummary(calls, results, {}, false, 0);
    expect(s.state).toBe('done-ok-cold');
    expect(s.pill).toBeNull();
  });
});

describe('buildActivitySummary done phrase', () => {
  it('shows the tool name for a single call', () => {
    const calls = [makeCall('c1', 'wiki_search')];
    const s = buildActivitySummary(calls, {}, {}, false, 0);
    expect(s.phrase).toBe('wiki_search');
  });

  it('counts repeats of one name', () => {
    const calls = [makeCall('c1'), makeCall('c2')];
    const s = buildActivitySummary(calls, {}, {}, false, 0);
    expect(s.phrase).toBe('memory_search ×2');
  });

  it('lists distinct names in first-appearance order with counts', () => {
    const calls = [
      makeCall('c1', 'memory_search'),
      makeCall('c2', 'wiki_search'),
      makeCall('c3', 'memory_search'),
    ];
    const s = buildActivitySummary(calls, {}, {}, false, 0);
    expect(s.phrase).toBe('memory_search ×2, wiki_search');
  });

  it('collapses to the total call count past three distinct names', () => {
    // "N tools" counts CALLS, not distinct names - the honest
    // reading of the opencode-style count line.
    const calls = [
      makeCall('c1', 'a'),
      makeCall('c2', 'b'),
      makeCall('c3', 'c'),
      makeCall('c4', 'd'),
      makeCall('c5', 'a'),
    ];
    const s = buildActivitySummary(calls, {}, {}, false, 0);
    expect(s.phrase).toBe('5 tools');
  });

  it('pluralizes the collapsed count correctly for one call', () => {
    // Unreachable via block construction (a single call renders its
    // name), but the pluralization helper must not produce "1 tools"
    // if a future caller reaches it.
    const calls = [makeCall('c1', 'a')];
    const s = buildActivitySummary(calls, {}, {}, false, 0);
    expect(s.phrase).not.toContain('1 tools');
  });
});

describe('buildActivitySummary live phrase', () => {
  it('shows the first still-pending call in call order', () => {
    const calls = [
      makeCall('c1', 'memory_search', 'Searching first'),
      makeCall('c2', 'wiki_search', 'Searching second'),
      makeCall('c3', 'doc_read', 'Reading third'),
    ];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 100 },
      c2: { startedAt: 100 },
      c3: { startedAt: 120 },
    };
    const s = buildActivitySummary(calls, {}, timings, true, 200);
    expect(s.state).toBe('live');
    expect(s.phrase).toBe('Searching second');
  });

  it('falls back to the tool name when the pending call has no activity key', () => {
    const calls = [makeCall('c1', 'memory_search', null)];
    const timings: Record<string, CallTiming> = { c1: { startedAt: 0 } };
    const s = buildActivitySummary(calls, {}, timings, true, 100);
    expect(s.phrase).toBe('memory_search');
  });
});

describe('buildActivitySummary duration pill', () => {
  it('is null with no timings', () => {
    const calls = [makeCall('c1')];
    const s = buildActivitySummary(calls, {}, {}, false, 0);
    expect(s.pill).toBeNull();
  });

  it('totals from the first start to the last end', () => {
    const calls = [makeCall('c1'), makeCall('c2')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 100, endedAt: 300 },
      c2: { startedAt: 250, endedAt: 900 },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.pill).toBe('800 ms');
  });

  it('runs against nowMs while a call is in flight', () => {
    const calls = [makeCall('c1'), makeCall('c2')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 100, endedAt: 300 },
      c2: { startedAt: 250 },
    };
    const s = buildActivitySummary(calls, {}, timings, true, 1050);
    expect(s.pill).toBe('950 ms');
  });

  it('shows on done-error when timings exist (same rule as done-ok)', () => {
    const calls = [makeCall('c1')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 400, error: true },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.state).toBe('done-error');
    expect(s.pill).toBe('400 ms');
  });

  it('is null on done-error with no timings', () => {
    const calls = [makeCall('c1')];
    const results = { c1: { content: '{"error":"boom"}' } as Message };
    const s = buildActivitySummary(calls, results, {}, false, 0);
    expect(s.state).toBe('done-error');
    expect(s.pill).toBeNull();
  });
});

describe('buildActivitySummary thought entry', () => {
  // The count rule is uniform across entries: a count of one elides
  // the ×N suffix, so a single thought reads as a bare "thought" (a
  // round carries at most one reasoning trace today - the ×N form
  // exists for the tool entries that share the mechanism).
  it('leads the done phrase, keeping the reasoning-first chronological position', () => {
    // Reasoning happens BEFORE the calls in a round, so the thought
    // entry heads the list - never appended at the end.
    const calls = [
      makeCall('c1', 'memory_search'),
      makeCall('c2', 'wiki_search'),
      makeCall('c3', 'memory_search'),
    ];
    const s = buildActivitySummary(calls, {}, {}, false, 0, 'let me think');
    expect(s.phrase).toBe('thought, memory_search ×2, wiki_search');
  });

  it('elides the count for a single thought and for single-use tools', () => {
    const calls = [makeCall('c1', 'wiki_search')];
    const s = buildActivitySummary(calls, {}, {}, false, 0, 'hmm');
    expect(s.phrase).toBe('thought, wiki_search');
    expect(s.phrase).not.toContain('×1');
  });

  it('is absent without reasoning', () => {
    const calls = [makeCall('c1', 'wiki_search')];
    for (const reasoning of [null, undefined, '', '   ']) {
      const s = buildActivitySummary(calls, {}, {}, false, 0, reasoning);
      expect(s.phrase).not.toContain('thought');
    }
  });

  it('survives the past-three-names collapse without counting as a tool', () => {
    // The "N tools" fallback counts CALLS, not entries - the thought
    // stays listed alongside it rather than erasing the thought.
    const calls = [
      makeCall('c1', 'a'),
      makeCall('c2', 'b'),
      makeCall('c3', 'c'),
      makeCall('c4', 'd'),
    ];
    const s = buildActivitySummary(calls, {}, {}, false, 0, 'hmm');
    expect(s.phrase).toBe('thought, 4 tools');
  });

  it('joins the done-error phrase too', () => {
    const calls = [makeCall('c1')];
    const results = { c1: { content: '{"error":"boom"}' } as Message };
    const s = buildActivitySummary(calls, results, {}, false, 0, 'hmm');
    expect(s.state).toBe('done-error');
    expect(s.phrase).toBe('thought, memory_search');
  });

  it('does not disturb the live phrase (the activity sentence has no list)', () => {
    const calls = [makeCall('c1')];
    const timings: Record<string, CallTiming> = { c1: { startedAt: 0 } };
    const s = buildActivitySummary(calls, {}, timings, true, 100, 'hmm');
    expect(s.state).toBe('live');
    expect(s.phrase).toBe('Searching your memories');
  });
});

describe('buildActivitySummary failed note', () => {
  // The failed note stays in the summary contract but no longer
  // renders on the collapsed row: the expanded body's top line
  // carries it (next to the rounds count). The note is the data the
  // component renders there.
  it('is null when nothing failed', () => {
    const calls = [makeCall('c1')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 10 },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.failedNote).toBeNull();
  });

  it('pluralizes past one failure', () => {
    const calls = [makeCall('c1'), makeCall('c2'), makeCall('c3')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 10, error: true },
      c2: { startedAt: 0, endedAt: 20, error: true },
      c3: { startedAt: 0, endedAt: 30 },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.failedNote).toBe('2 failed');
  });

  it('never appears inside the collapsed phrase itself', () => {
    const calls = [makeCall('c1'), makeCall('c2')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 10, error: true },
      c2: { startedAt: 0, endedAt: 20 },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.phrase).not.toContain('failed');
    expect(s.failedNote).toBe('1 failed');
  });
});

describe('buildActivitySummary collapsed timer line', () => {
  // While the stretch is in flight the running duration ticks on its
  // OWN line beneath the summary (the liveness cue the status glyph
  // used to carry) - collapsedTimerLine carries the pill's value for
  // that line, and the tail drops its pill while it is present.
  // Settled cards get null: their pill stays in the tail, as shipped.
  it('carries the ticking pill on a live card with timings', () => {
    const calls = [makeCall('c1'), makeCall('c2')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 100, endedAt: 300 },
      c2: { startedAt: 250 },
    };
    const s = buildActivitySummary(calls, {}, timings, true, 1050);
    expect(s.state).toBe('live');
    expect(collapsedTimerLine(s)).toBe('950 ms');
    expect(s.pill).toBe('950 ms');
  });

  it('is null on a live card whose first call has not started', () => {
    const calls = [makeCall('c1')];
    const s = buildActivitySummary(calls, {}, {}, true, 100);
    expect(s.state).toBe('live');
    expect(collapsedTimerLine(s)).toBeNull();
  });

  it('is null on every settled state (the pill stays in the tail)', () => {
    const timings = { c1: { startedAt: 0, endedAt: 120 } };
    const ok = buildActivitySummary([makeCall('c1')], {}, timings, false, 0);
    expect(ok.state).toBe('done-ok');
    expect(collapsedTimerLine(ok)).toBeNull();
    expect(ok.pill).toBe('120 ms');
    const cold = buildActivitySummary([makeCall('c1')], { c1: okResult() }, {}, false, 0);
    expect(cold.state).toBe('done-ok-cold');
    expect(collapsedTimerLine(cold)).toBeNull();
    const err = buildActivitySummary(
      [makeCall('c1')],
      { c1: { content: '{"error":"boom"}' } as Message },
      {},
      false,
      0
    );
    expect(err.state).toBe('done-error');
    expect(collapsedTimerLine(err)).toBeNull();
  });
});

describe('buildActivitySummary glyph absence', () => {
  // The collapsed row carries no status glyph: the card-level status
  // is redundant with the per-call rows' glyphs inside the expanded
  // body, and the glyph's fixed width budget wrapped borderline
  // enumerations on phones (the tail stranded to a second line).
  // Liveness reads from the activity sentence + ticking pill;
  // failure reads from the failed note at the top of the expanded
  // body.
  it('carries no glyph in any state', () => {
    // live
    const live = buildActivitySummary(
      [makeCall('c1')],
      {},
      { c1: { startedAt: 0 } },
      true,
      100
    );
    expect('glyph' in live).toBe(false);
    // done-ok (session timings)
    const ok = buildActivitySummary(
      [makeCall('c1')],
      {},
      { c1: { startedAt: 0, endedAt: 10 } },
      false,
      0
    );
    expect('glyph' in ok).toBe(false);
    // done-ok-cold (history render)
    const cold = buildActivitySummary([makeCall('c1')], { c1: okResult() }, {}, false, 0);
    expect('glyph' in cold).toBe(false);
    // done-error
    const err = buildActivitySummary(
      [makeCall('c1')],
      { c1: { content: '{"error":"boom"}' } as Message },
      {},
      false,
      0
    );
    expect('glyph' in err).toBe(false);
  });
});

describe('buildActivitySummary collapsed phrase carries no counts', () => {
  // The rounds suffix left the collapsed string when the counts moved
  // to the expanded body's top line (the component takes the round
  // count as a prop and renders it there). The collapsed row is the
  // tool summary alone - the builder no longer even takes the round
  // count.
  it('a multi-round card\'s done phrase omits the rounds count', () => {
    const calls = [makeCall('c1'), makeCall('c2', 'read_file')];
    const results = { c1: okResult(), c2: okResult() };
    const s = buildActivitySummary(calls, results, {}, false, 0);
    expect(s.phrase).toBe('memory_search, read_file');
    expect(s.phrase).not.toContain('rounds');
  });

  it('the done-error phrase omits the rounds count too', () => {
    const calls = [makeCall('c1')];
    const results = { c1: { content: '{"error":"boom"}' } as Message };
    const s = buildActivitySummary(calls, results, {}, false, 0);
    expect(s.phrase).toBe('memory_search');
    expect(s.phrase).not.toContain('rounds');
    expect(s.failedNote).toBe('1 failed');
  });

  it('the live phrase never named the count and still does not', () => {
    const calls = [makeCall('c1')];
    const timings: Record<string, CallTiming> = { c1: { startedAt: 0 } };
    const s = buildActivitySummary(calls, {}, timings, true, 100);
    expect(s.phrase).toBe('Searching your memories');
    expect(s.phrase).not.toContain('rounds');
  });

  it('the summary contract carries no roundCount field', () => {
    const s = buildActivitySummary([makeCall('c1')], { c1: okResult() }, {}, false, 0);
    expect('roundCount' in s).toBe(false);
    expect('rounds' in s).toBe(false);
  });
});
