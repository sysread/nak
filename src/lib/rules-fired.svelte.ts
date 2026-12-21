/**
 * This turn's fired-rules state, shared between the chat loop's
 * `onRulesFired` handler (the writer, in Chat.svelte) and the rules
 * diagnostic pill + its modal (the readers, in DiagnosticPills.svelte
 * and RulesFired.svelte). Lifting the pair to a single Svelte 5 rune
 * keeps the pill and the modal perfectly aligned with what the priming
 * stage actually spliced - no prop-drilled copy to go stale.
 *
 * Parallel to `samskara/mood.svelte.ts` (the pill-and-modal shared
 * rune pattern). Two fields:
 *
 *   - `threadId`: the thread the payload belongs to. Null on the
 *     brand-new-chat screen - the pill is ABSENT there (it has no
 *     turn to describe), not merely disabled.
 *   - `rules`: the rendered (id, statement) pairs from this turn's
 *     fire, in render order. Null until a `rules_fired` event
 *     arrives - the pill holds its slot, present-but-disabled (the
 *     recall-pill pattern).
 *
 * Chat.svelte writes: `set` on each new turn's event (replace, not
 * accumulate), `clearTurn` at exchange start (see below), and `reset`
 * on a thread switch (threadId tracks the now-open thread, rules
 * cleared). Everything else is a passive observer.
 *
 * Lives in its own .svelte.ts module rather than the pill registry
 * because the registry is deliberately rune-free (plain functions,
 * loadable from tests without a Svelte compile).
 */
import type { FiredRulePayload } from './venice';

let _threadId = $state<string | null>(null);
let _rules = $state<FiredRulePayload[] | null>(null);

export const rulesFiredState = {
  /** The thread this turn's payload belongs to; null = no active
   *  thread (the brand-new-chat screen). */
  get threadId(): string | null {
    return _threadId;
  },
  /** This turn's rendered (id, statement) pairs, or null before the
   *  turn's rules_fired event arrives. */
  get rules(): FiredRulePayload[] | null {
    return _rules;
  },
  /** A turn on `threadId` published its rendered rule set. Replaces
   *  any prior payload - each new turn's event clears the last. */
  set(threadId: string, rules: FiredRulePayload[]): void {
    _threadId = threadId;
    _rules = rules;
  },
  /**
   * Thread switch: track the now-open thread (null = brand-new-chat
   * screen) and drop its payload. The pill reads presence off
   * threadId, so passing the new id keeps it present-but-disabled on
   * an ordinary thread and absent on the new-chat screen.
   */
  reset(threadId: string | null): void {
    _threadId = threadId;
    _rules = null;
  },
  /**
   * Exchange start on the active thread: drop the PREVIOUS turn's
   * payload so the pill can only describe the turn now running. A
   * turn that fires zero rules publishes no rules_fired event (the
   * priming stage publishes only when it splices a block), so waiting
   * for an event leaves the pill advertising rules that fired on some
   * earlier turn. Nulling here instead makes "rules null" mean
   * "nothing fired this turn yet" - the pill's own present-but-
   * disabled slot (the recall-pill pattern) - which is exactly the
   * end state a zero-fire turn wants. Clearing at exchange start (not
   * on event presence) is the shape that cannot go stale: the payload
   * is nulled before the server could publish anything for this turn.
   */
  clearTurn(): void {
    _rules = null;
  },
};
