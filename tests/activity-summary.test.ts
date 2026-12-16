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
import { buildActivitySummary } from '../src/lib/ui/activity-summary';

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
    expect(s.glyph).toBe('pending');
  });

  it('is done-error once nothing is pending and a call failed', () => {
    const calls = [makeCall('c1'), makeCall('c2')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 100, error: true },
      c2: { startedAt: 0, endedAt: 150 },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.state).toBe('done-error');
    expect(s.glyph).toBe('error');
    expect(s.failedNote).toBe('1 failed');
  });

  it('is done-ok with timings and no failures', () => {
    const calls = [makeCall('c1')];
    const timings: Record<string, CallTiming> = {
      c1: { startedAt: 0, endedAt: 120 },
    };
    const s = buildActivitySummary(calls, {}, timings, false, 0);
    expect(s.state).toBe('done-ok');
    expect(s.glyph).toBe('ok');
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

describe('buildActivitySummary failed note', () => {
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
});
