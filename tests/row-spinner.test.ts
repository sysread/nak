/**
 * Coverage for the thread-row spinner predicate
 * (src/lib/ui/row-spinner.ts). Pure functions - plain vitest, no
 * mount; Chat.svelte feeds the predicate per row and owns the tick
 * that supplies `nowMs`.
 */
import { describe, it, expect } from 'vitest';
import { rowShowsSpinner } from '../src/lib/ui/row-spinner';

const NOW = 1_800_000_000_000;
const FRESH = NOW - 15_000;
const STALE = NOW - 61_000;

const IDLE = {
  slotSending: false,
  heartbeatAt: null,
  claimHolderId: null,
  claimExpiresAt: null,
  nowMs: NOW,
};

describe('rowShowsSpinner', () => {
  it('an idle row with no signals shows nothing', () => {
    expect(rowShowsSpinner(IDLE)).toBe(false);
  });

  it('this device producing lights the spinner', () => {
    expect(rowShowsSpinner({ ...IDLE, slotSending: true })).toBe(true);
  });

  it('a fresh heartbeat lights the spinner - any device, including before the streaming row exists', () => {
    expect(rowShowsSpinner({ ...IDLE, heartbeatAt: new Date(FRESH).toISOString() })).toBe(true);
  });

  it('a stale heartbeat does not - the turn is dead (hard kill) and the tick retires the spinner', () => {
    expect(rowShowsSpinner({ ...IDLE, heartbeatAt: new Date(STALE).toISOString() })).toBe(false);
  });

  it('a held, unexpired claim lights the spinner', () => {
    expect(
      rowShowsSpinner({
        ...IDLE,
        claimHolderId: 'holder',
        claimExpiresAt: new Date(NOW + 30_000).toISOString(),
      })
    ).toBe(true);
  });

  it('an expired claim does not - the TTL is the authority when heartbeats stop', () => {
    expect(
      rowShowsSpinner({
        ...IDLE,
        claimHolderId: 'holder',
        claimExpiresAt: new Date(NOW - 1_000).toISOString(),
      })
    ).toBe(false);
  });

  it('a claim with an unparseable expiry reads as no claim, not as a stuck spinner', () => {
    expect(rowShowsSpinner({ ...IDLE, claimHolderId: 'holder', claimExpiresAt: 'garbage' })).toBe(
      false
    );
  });

  it('a null heartbeat stamp reads as no turn', () => {
    expect(rowShowsSpinner({ ...IDLE, heartbeatAt: null })).toBe(false);
  });

  it('one live signal outvotes the others being absent or stale', () => {
    expect(
      rowShowsSpinner({
        slotSending: false,
        heartbeatAt: new Date(STALE).toISOString(),
        claimHolderId: 'holder',
        claimExpiresAt: new Date(NOW + 30_000).toISOString(),
        nowMs: NOW,
      })
    ).toBe(true);
  });
});
