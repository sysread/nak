/**
 * Coverage for the send-entry guard primitive (src/lib/ui/send-guard.ts).
 * Pure functions - plain vitest, no mount; the flag and slot reads
 * live in Chat.svelte and feed this predicate its inputs.
 */
import { describe, it, expect } from 'vitest';
import { sendGuardDecision } from '../src/lib/ui/send-guard';

describe('sendGuardDecision', () => {
  it('allows an idle thread with no setup in flight', () => {
    expect(
      sendGuardDecision({
        targetIsDraft: false,
        targetSlotSending: false,
        setupInFlight: false,
      })
    ).toEqual({ allowed: true });
  });

  it('blocks a second send to a thread whose exchange is running', () => {
    const d = sendGuardDecision({
      targetIsDraft: false,
      targetSlotSending: true,
      setupInFlight: false,
    });
    expect(d).toEqual({ allowed: false, reason: 'thread-streaming' });
  });

  it('blocks any send while the setup window is open', () => {
    const d = sendGuardDecision({
      targetIsDraft: false,
      targetSlotSending: false,
      setupInFlight: true,
    });
    expect(d).toEqual({ allowed: false, reason: 'setup-in-flight' });
  });

  it('blocks a second click on the same draft during materialization - the double-materialization guard', () => {
    const d = sendGuardDecision({
      targetIsDraft: true,
      targetSlotSending: false,
      setupInFlight: true,
    });
    expect(d).toEqual({ allowed: false, reason: 'setup-in-flight' });
  });

  it('the per-thread reason wins when both layers would refuse', () => {
    const d = sendGuardDecision({
      targetIsDraft: false,
      targetSlotSending: true,
      setupInFlight: true,
    });
    expect(d).toEqual({ allowed: false, reason: 'thread-streaming' });
  });

  it('allows a draft send with no setup in flight - the parallel-streams fix: a draft send while ANOTHER thread streams must land', () => {
    expect(
      sendGuardDecision({
        targetIsDraft: true,
        targetSlotSending: false,
        setupInFlight: false,
      })
    ).toEqual({ allowed: true });
  });

  it('allows a foreign-thread send while that thread idles, even under a running exchange elsewhere (setup flag released at the runExchange handoff)', () => {
    expect(
      sendGuardDecision({
        targetIsDraft: false,
        targetSlotSending: false,
        setupInFlight: false,
      })
    ).toEqual({ allowed: true });
  });
});
