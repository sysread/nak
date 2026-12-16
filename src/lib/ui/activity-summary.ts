/**
 * UI-behavior primitives for the ActivityCard's collapsed summary
 * line - the one-line state of a delivered tool round ("✓
 * memory_search ×2, wiki_search · 800 ms"). Pure functions only -
 * no runes, no Svelte imports, no DOM. The companion
 * `src/components/ActivityCard.svelte` composes these with its own
 * reactivity and the markup.
 *
 * The shapes here pin the state-and-transition matrix in
 * docs/dev/plans/activity-card-plan.md:
 *
 *   - State precedence is pending > error > ok, so a round with a
 *     failed call and an in-flight call stays `live` until nothing
 *     is pending.
 *   - The live phrase is the FIRST still-pending call's activity
 *     sentence in call order (stable under parallel dispatch - it
 *     reads as a queue draining, not flickering with each start),
 *     falling back to the tool name when the call carries no
 *     `activity` key.
 *   - The duration pill appears whenever session-local timings
 *     exist, regardless of outcome; it is null on history renders,
 *     where latency was not persisted.
 */
import type { OpenAIToolCall } from '../tools';
import type { Message } from '../supabase';
import { activityFor, statusFor, type CallTiming, type Status } from './tool-calls';

/** The collapsed card's state - the matrix's non-overlay rows. */
export type ActivityState = 'live' | 'done-ok' | 'done-ok-cold' | 'done-error';

export interface ActivitySummary {
  state: ActivityState;
  /** Maps to the summary glyph: ↻ (pending), ✓ (ok), ✗ (error). */
  glyph: Status;
  /**
   * The collapsed line's text: the live activity sentence while any
   * call is pending, otherwise the count phrase (tool names with
   * repeat counts, or the total past three distinct names).
   */
  phrase: string;
  /** Total duration pill in ms, or null without session timings. */
  pill: string | null;
  /** "1 failed" / "2 failed", or null when nothing failed. */
  failedNote: string | null;
}

/**
 * Distinct tool names in first-appearance order with their repeat
 * counts. Past three distinct names the collapsed line collapses to
 * "N tools" (N = total calls) instead of an unreadable list.
 */
const MAX_LISTED_NAMES = 3;

function countPhrase(calls: readonly OpenAIToolCall[]): string {
  const counts = new Map<string, number>();
  for (const call of calls) {
    counts.set(call.function.name, (counts.get(call.function.name) ?? 0) + 1);
  }
  if (counts.size > MAX_LISTED_NAMES) {
    return `${calls.length} ${calls.length === 1 ? 'tool' : 'tools'}`;
  }
  return [...counts.entries()]
    .map(([name, n]) => (n === 1 ? name : `${name} ×${n}`))
    .join(', ');
}

/**
 * Build the collapsed summary for one delivered tool-group block.
 * `calls` is the narrowed visible-call list (block construction
 * guarantees non-empty), `resultsByCallId` the persisted result
 * rows, `timings` the session-local timings (empty on history
 * renders), `sending` the turn's live flag, and `nowMs` the
 * parent's monotonic now for in-flight elapsed math.
 */
export function buildActivitySummary(
  calls: readonly OpenAIToolCall[],
  resultsByCallId: Record<string, Message>,
  timings: Record<string, CallTiming>,
  sending: boolean,
  nowMs: number
): ActivitySummary {
  const statuses = calls.map((c) =>
    statusFor(c.id, timings, resultsByCallId, sending)
  );
  const pendingIdx = statuses.indexOf('pending');
  const failedCount = statuses.filter((s) => s === 'error').length;
  const hasTimings = calls.some((c) => timings[c.id] !== undefined);

  if (pendingIdx !== -1) {
    const pending = calls[pendingIdx];
    return {
      state: 'live',
      glyph: 'pending',
      phrase: activityFor(pending) ?? pending.function.name,
      pill: hasTimings ? totalPill(calls, timings, nowMs) : null,
      failedNote: null,
    };
  }

  if (failedCount > 0) {
    return {
      state: 'done-error',
      glyph: 'error',
      phrase: countPhrase(calls),
      pill: hasTimings ? totalPill(calls, timings, nowMs) : null,
      failedNote: `${failedCount} failed`,
    };
  }

  return {
    state: hasTimings ? 'done-ok' : 'done-ok-cold',
    glyph: 'ok',
    phrase: countPhrase(calls),
    pill: hasTimings ? totalPill(calls, timings, nowMs) : null,
    failedNote: null,
  };
}

/**
 * Round-total duration: first start to last end. In-flight rounds
 * run the end against the parent's monotonic `nowMs`, matching the
 * per-call pill's live behavior. Same raw-ms unit as the rest of
 * the pill family (tool duration pill, reasoning elapsed pill).
 */
function totalPill(
  calls: readonly OpenAIToolCall[],
  timings: Record<string, CallTiming>,
  nowMs: number
): string {
  let start = Infinity;
  let end = 0;
  for (const call of calls) {
    const t = timings[call.id];
    if (!t) continue;
    start = Math.min(start, t.startedAt);
    end = Math.max(end, t.endedAt ?? nowMs);
  }
  return `${Math.max(0, Math.round(end - start))} ms`;
}
