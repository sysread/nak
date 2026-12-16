/**
 * UI-behavior primitive for `send()`'s entry guard (Chat.svelte).
 *
 * Pure functions only - no runes, no Svelte imports, no DOM access.
 * The screen owns the flag and slot reads; this module owns the
 * ALLOW/BLOCK decision so both the guard and its debug logging name
 * one reason, and so the semantics are testable without mounting the
 * screen.
 *
 * The two-layer guard's contract (see docs/dev/exchange.md,
 * "Per-thread send guard semantics"): concurrent exchanges on
 * DIFFERENT threads are the intended behavior; the guard exists to
 * block (1) a second send to a thread whose exchange is already
 * running, and (2) a second send while this screen is still in the
 * SETUP WINDOW - the span between the first send's entry and its
 * runExchange handoff, where threadId isn't known yet (createThread /
 * materializeIfDraft / the pre-exchange persists). Two sends racing
 * one draft's materialization would mint two threads. Once
 * runExchange takes over, per-thread dedup owns everything - which is
 * exactly what makes cross-thread parallel sends possible after the
 * handoff releases the setup flag.
 */

export type SendGuardReason = 'thread-streaming' | 'setup-in-flight';

export type SendGuardDecision =
  | { allowed: true }
  | { allowed: false; reason: SendGuardReason };

export interface SendGuardInputs {
  /**
   * True when the composer targets an unmaterialized draft (or no
   * thread at all). A draft has no slot, so the per-thread guard
   * cannot fire for it - the setup flag is its only protection
   * against double-materialization.
   */
  targetIsDraft: boolean;
  /** The target thread's slot reports an in-flight exchange. */
  targetSlotSending: boolean;
  /** The screen's setup window is open (a send is between entry and its runExchange handoff). */
  setupInFlight: boolean;
}

/**
 * Resolve whether a send may enter, and name the reason when not. The
 * per-thread check runs first so its log line names the real blocker
 * when both layers would refuse.
 */
export function sendGuardDecision(inputs: SendGuardInputs): SendGuardDecision {
  const { targetIsDraft, targetSlotSending, setupInFlight } = inputs;
  if (!targetIsDraft && targetSlotSending) {
    return { allowed: false, reason: 'thread-streaming' };
  }
  if (setupInFlight) {
    return { allowed: false, reason: 'setup-in-flight' };
  }
  return { allowed: true };
}
