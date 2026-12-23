/**
 * Coverage for the desk-liveness watch store (the single poller's
 * state). The verdict logic itself is deskLiveness's, covered in
 * tests/feedback-ui.test.ts; here the contract is the store: who may
 * read a verdict (only an active watch), what a failed read records
 * (null - honest gray), and what teardown clears. The registry pill
 * and the Feedback panel's pill both derive from this one store, so
 * these semantics are the shared ground under both renders.
 */
import { describe, it, expect } from 'vitest';
import { deskLivenessWatch } from '../src/lib/desk-liveness.svelte';

const STAMP = '2026-12-22T10:00:00+00:00';

describe('deskLivenessWatch', () => {
  it('has no verdict before the watch starts', () => {
    deskLivenessWatch.reset();
    expect(deskLivenessWatch.active).toBe(false);
    expect(deskLivenessWatch.verdict).toBeNull();
  });

  it('an active watch with no read yet renders the honest gray', () => {
    // Start-before-first-record: lastSeen is still null, and the
    // verdict is "No desk watching" - never a live-looking guess.
    deskLivenessWatch.reset();
    deskLivenessWatch.start();
    expect(deskLivenessWatch.active).toBe(true);
    expect(deskLivenessWatch.verdict).toEqual({
      state: 'unattended',
      label: 'No desk watching',
    });
  });

  it('record(stamp) advances the clock so the label re-derives', () => {
    deskLivenessWatch.reset();
    deskLivenessWatch.start();
    // The stamp is 2 minutes old at record time; the injected now makes
    // the age deterministic.
    const now = Date.parse('2026-12-22T10:02:00Z');
    deskLivenessWatch.record(STAMP, now);
    expect(deskLivenessWatch.verdict).toEqual({
      state: 'watching',
      label: 'Desk on watch · seen 2 min ago',
    });
    // A later record with the SAME stamp (the heartbeat has not moved)
    // still re-ages the label - the tick's other job.
    const later = Date.parse('2026-12-22T10:20:00Z');
    deskLivenessWatch.record(STAMP, later);
    expect(deskLivenessWatch.verdict).toEqual({
      state: 'quiet',
      label: 'Desk quiet · last seen 20 min ago',
    });
  });

  it('record(null) is a first-class state: a failed read degrades to gray', () => {
    // getFeedbackDeskLastSeen returns null on error or missing row;
    // passing that through verbatim is the honest-absence posture -
    // the store must never keep the previous stamp to paper over a
    // failed read.
    deskLivenessWatch.reset();
    deskLivenessWatch.start();
    deskLivenessWatch.record(STAMP, Date.parse('2026-12-22T10:02:00Z'));
    expect(deskLivenessWatch.verdict?.state).toBe('watching');
    deskLivenessWatch.record(null, Date.parse('2026-12-22T10:03:00Z'));
    expect(deskLivenessWatch.verdict).toEqual({
      state: 'unattended',
      label: 'No desk watching',
    });
  });

  it('reset clears both the active flag and the recorded stamp', () => {
    deskLivenessWatch.start();
    deskLivenessWatch.record(STAMP, Date.parse('2026-12-22T10:02:00Z'));
    expect(deskLivenessWatch.verdict).not.toBeNull();
    deskLivenessWatch.reset();
    expect(deskLivenessWatch.active).toBe(false);
    expect(deskLivenessWatch.lastSeen).toBeNull();
    expect(deskLivenessWatch.verdict).toBeNull();
  });
});
