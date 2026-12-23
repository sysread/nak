/**
 * UI-behavior primitives for the ActivityCard's collapsed summary
 * line - the one-line state of a delivered tool round ("thought,
 * memory_search ×2, wiki_search · 800 ms"). Pure functions
 * only - no runes, no Svelte imports, no DOM. The companion
 * `src/components/ActivityCard.svelte` composes these with its own
 * reactivity and the markup.
 *
 * The collapsed row carries no status glyph: the card-level status
 * (pending/ok/error) is redundant with the per-call rows' own glyphs
 * inside the expanded body, and the glyph's fixed width budget
 * flipped borderline enumerations into wrapping the pill + chevron
 * tail to a second line on phones. Liveness reads from the activity
 * sentence and the ticking pill; failure reads from the failed note.
 * The `state` field stays in the summary contract as the matrix's
 * vocabulary (docs/dev/plans/activity-card-plan.md):
 *
 *   - State precedence is pending > error > ok, so a round with a
 *     failed call and an in-flight call stays `live` until nothing
 *     is pending.
 *   - The live phrase is the FIRST still-pending call's activity
 *     sentence in call order (stable under parallel dispatch - it
 *     reads as a queue draining, not flickering with each start),
 *     falling back to the tool name when the call carries no
 *     `activity` key.
 *   - The done phrase lists reasoning first (a "thought" entry,
 *     same repeat-count rule as the tool names), then the tool
 *     names with their counts - or the total past three distinct
 *     names.
 *   - The duration pill appears whenever session-local timings
 *     exist, regardless of outcome; it is null on history renders,
 *     where latency was not persisted.
 */
import type { OpenAIToolCall } from '../tools';
import type { Message } from '../supabase';
import { activityFor, statusFor, type CallTiming } from './tool-calls';

/** The collapsed card's state - the matrix's non-overlay rows. */
export type ActivityState = 'live' | 'done-ok' | 'done-ok-cold' | 'done-error';

export interface ActivitySummary {
  state: ActivityState;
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
 * Whether a reasoning trace carries readable text. Shared by the
 * builder (the summary's thought entry) and the component (the
 * disclosure row) so the two can never disagree about whether a
 * round "thought" - a whitespace-only trace renders nothing.
 */
export function hasReasoning(reasoning: string | null | undefined): boolean {
  return reasoning != null && reasoning.trim().length > 0;
}

/**
 * Distinct tool names in first-appearance order with their repeat
 * counts. Past three distinct names the collapsed line collapses to
 * "N tools" (N = total calls) instead of an unreadable list.
 */
const MAX_LISTED_NAMES = 3;

/**
 * The done phrase's entry list. Reasoning participates as a leading
 * "thought" entry - the reasoning happens before the calls in a
 * round, so its entry keeps that chronological position rather than
 * being appended. The count rule is uniform (a count of one elides
 * the ×N suffix; a round carries at most one reasoning trace today,
 * so the thought entry is bare), and the thought entry is exempt
 * from the tool-name cap: the "N tools" fallback counts calls, so
 * the thought must stay listed beside it or the summary would drop
 * the reasoning it just promised.
 */
function countPhrase(
  calls: readonly OpenAIToolCall[],
  withThought: boolean
): string {
  const counts = new Map<string, number>();
  for (const call of calls) {
    counts.set(call.function.name, (counts.get(call.function.name) ?? 0) + 1);
  }
  const entries: string[] = [];
  if (withThought) entries.push('thought');
  if (counts.size > MAX_LISTED_NAMES) {
    entries.push(`${calls.length} ${calls.length === 1 ? 'tool' : 'tools'}`);
  } else {
    for (const [name, n] of counts.entries()) {
      entries.push(n === 1 ? name : `${name} ×${n}`);
    }
  }
  return entries.join(', ');
}

/**
 * Append the merged-round count to a done phrase. A single-round card
 * (the default) passes through unchanged.
 */
function withRoundCount(phrase: string, roundCount: number): string {
  return roundCount > 1 ? `${phrase} · ${roundCount} rounds` : phrase;
}

/**
 * Build the collapsed summary for one delivered tool-group block.
 * `calls` is the narrowed visible-call list (block construction
 * guarantees non-empty), `resultsByCallId` the persisted result
 * rows, `timings` the session-local timings (empty on history
 * renders), `sending` the turn's live flag, `nowMs` the parent's
 * monotonic now for in-flight elapsed math, and `reasoning` the
 * round's reasoning trace - when it carries readable text, the done
 * phrase leads with the "thought" entry. The live phrase is the
 * first still-pending call's activity sentence and does not list
 * reasoning (it is a "happening now" sentence, not a list).
 */
export function buildActivitySummary(
  calls: readonly OpenAIToolCall[],
  resultsByCallId: Record<string, Message>,
  timings: Record<string, CallTiming>,
  sending: boolean,
  nowMs: number,
  reasoning?: string | null,
  /**
   * How many completion rounds the card merged (1 for a single-round
   * card). Above 1 the done phrase appends the count so a merged card
   * still says it spans several rounds - the call list alone reads as
   * one continuous round. The live phrase never carries it (it is a
   * "happening now" sentence, not an inventory).
   */
  roundCount: number = 1
): ActivitySummary {
  const withThought = hasReasoning(reasoning);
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
      phrase: activityFor(pending) ?? pending.function.name,
      pill: hasTimings ? totalPill(calls, timings, nowMs) : null,
      failedNote: null,
    };
  }

  if (failedCount > 0) {
    return {
      state: 'done-error',
      phrase: withRoundCount(countPhrase(calls, withThought), roundCount),
      pill: hasTimings ? totalPill(calls, timings, nowMs) : null,
      failedNote: `${failedCount} failed`,
    };
  }

  return {
    state: hasTimings ? 'done-ok' : 'done-ok-cold',
    phrase: withRoundCount(countPhrase(calls, withThought), roundCount),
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
