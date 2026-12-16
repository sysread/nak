/**
 * UI-behavior primitive for the thread-list row spinner: the `...`
 * actions button on a row whose thread is getting a response shows a
 * spinner in place of the glyph (clicking it still opens the menu -
 * the affordance survives the relabel).
 *
 * Pure functions only - no runes, no Svelte imports, no DOM. The row
 * markup lives in Chat.svelte and feeds this predicate per row; the
 * `now` clock is the widened claimNowTick, the only thing that makes
 * a hard-killed turn's staleness flip visible on a BACKGROUND row
 * (a killed function posts no terminal event - the heartbeat just
 * stops refreshing).
 *
 * Scope is ANY device: a turn produced on another device stamps the
 * same `threads.stream_heartbeat_at` and holds the same claim, so the
 * predicate reads only what the thread row already carries (initial
 * fetches map the fields through coerceThread; realtime UPDATE
 * patches deliver the full row). "Live" is the same freshness rule
 * the chat view's "Responding on another device" bubble uses.
 */

import { streamLikelyInFlight } from './stream-inflight';

export interface RowSpinnerInputs {
  /** This device's slot for the thread reports an in-flight exchange. */
  slotSending: boolean;
  /** threads.stream_heartbeat_at, as delivered on the row. */
  heartbeatAt: string | null | undefined;
  /** threads.response_holder_id - null when no claim is held. */
  claimHolderId: string | null | undefined;
  /** threads.response_claim_expires_at (ISO) - the claim's TTL stamp. */
  claimExpiresAt: string | null | undefined;
  nowMs: number;
}

/**
 * True when the thread is plausibly getting a response SOMEWHERE:
 * this device's slot is sending, the server heartbeat is fresh, or a
 * claim is held and unexpired. Any one signal is enough; a turn that
 * is producing has at least two.
 */
export function rowShowsSpinner(inputs: RowSpinnerInputs): boolean {
  const { slotSending, heartbeatAt, claimHolderId, claimExpiresAt, nowMs } = inputs;
  if (slotSending) return true;
  if (streamLikelyInFlight(heartbeatAt, nowMs)) return true;
  if (!claimHolderId) return false;
  const expires = claimExpiresAt ? Date.parse(claimExpiresAt) : NaN;
  if (Number.isNaN(expires)) return false;
  return expires > nowMs;
}
