/**
 * The desk-liveness watch's shared state: the single rune both desk
 * liveness renders derive from - the Feedback panel's top pill and
 * the diagnostic-pills registry's desk pill (desktop column + mobile
 * wharf). One verdict source, three renders.
 *
 * The only writer is the headless FeedbackDeskWatch.svelte (mounted
 * once in Chat.svelte's signed-in branch), which polls
 * app_config.feedback_desk_last_seen every DESK_REFRESH_MS and calls
 * record() with whatever the read returned - including null on a
 * failed or missing read, which is the honest-gray path: the store
 * never keeps a previous stamp to paper over a read failure.
 *
 * Parallel to `rules-fired.svelte.ts` (the pill-and-modal shared rune
 * pattern). Lives in its own .svelte.ts module rather than the pill
 * registry because the registry is deliberately rune-free (plain
 * functions, loadable from tests without a Svelte compile).
 */
import { deskLiveness, type DeskLivenessVerdict } from './ui/feedback';

let _active = $state(false);
let _lastSeen = $state<string | null>(null);
let _now = $state(0);

export const deskLivenessWatch = {
  /** Whether the poller is running (a signed-in admin). The registry
   * pill's presence reads this via verdict === null - a non-admin
   * gets no slot at all, not a permanent gray one. */
  get active(): boolean {
    return _active;
  },
  /** The last stamp the poller read; null before the first read and
   * after a failed read. */
  get lastSeen(): string | null {
    return _lastSeen;
  },
  /** The verdict for the current state, or null when the watch is
   * not running. `now` advances on every record, so the minute-prec
   * label re-derives even when the stamp has not moved. */
  get verdict(): DeskLivenessVerdict | null {
    if (!_active) return null;
    return deskLiveness(_lastSeen, _now);
  },
  /** The poller is watching (signed-in admin). Idempotent; leaves
   * any recorded state alone so a re-run of the poller's effect does
   * not blank the verdict mid-cycle. */
  start(): void {
    _active = true;
  },
  /** One poll result landed. `nowMs` is injectable so the label's
   * re-derivation is pin-able in tests; null stamp means the read
   * failed or the heartbeat is absent - both degrade to gray. */
  record(stamp: string | null, nowMs: number = Date.now()): void {
    _lastSeen = stamp;
    _now = nowMs;
  },
  /** The watch stopped (sign-out, or the poller's guard went false).
   * Everything clears - a stale green must never cross accounts. */
  reset(): void {
    _active = false;
    _lastSeen = null;
    _now = 0;
  },
};
