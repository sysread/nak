/**
 * Canonical constants for the feedback-reports feature (the
 * rules.ts pattern): the char limits and caps the `feedback`
 * combination tool's browser schema advertises. The Deno island
 * mirror in supabase/functions/_shared/feedback-limits.ts carries
 * the same values for the edge tool (the edge function cannot load
 * browser modules); tests/feedback-limits-parity.test.ts pins the
 * pair, and tests/feedback-script.test.ts pins the desk script's
 * .mjs copies of the status list and the note/reply caps against
 * this file.
 */

/** The one-line summary the tool-call panel and desk listings show. */
export const MAX_FEEDBACK_TITLE_CHARS = 200;

/** The report body: what happened, what was expected, what tripped. */
export const MAX_FEEDBACK_BODY_CHARS = 4000;

/** Optional free-text naming the tool the report is about. */
export const MAX_FEEDBACK_TOOL_NAME_CHARS = 64;

/** The desk's one-line status note (closure/reopen reason). */
export const MAX_FEEDBACK_STATUS_NOTE_CHARS = 500;

/** One reply body in the back-and-forth on a report. */
export const MAX_FEEDBACK_REPLY_BODY_CHARS = 2000;

/** Cap on the search op's result rows. */
export const FEEDBACK_SEARCH_LIMIT = 20;

/** Cap on the list op's result rows (the followups open-cap
 * precedent). Overflow is surfaced honestly in the result, not
 * silently dropped. */
export const FEEDBACK_LIST_LIMIT = 50;

/** How long after the desk's last heartbeat it reads as "alive": the
 * poll cadence is ~60s when a watcher is armed, with a ~30-min
 * automation as the safety net - so alive means within the
 * safety-net window plus margin. Beyond it the tool's
 * intake_status op reports the desk as 'unattended' (never lying by
 * omission). */
export const DESK_ALIVE_WINDOW_MINUTES = 45;

/** How fresh a heartbeat must be for the drawer's desk-liveness
 * indicator to read as actively on watch (green). Inside this window
 * the desk's poll cadence is beating; between this and
 * DESK_ALIVE_WINDOW_MINUTES the heartbeat is aging toward stale and
 * the indicator shows the quiet band (yellow). UI-display knowledge
 * only - the edge tool has no reason to know it, which is why this
 * rides CANONICAL_EXTRAS in the parity pin instead of the mirror. */
export const DESK_POLL_FRESH_MINUTES = 15;

/** Valid kind values (mirrors the DB check constraint; the schema's
 * op enum validates against this before the edge tool runs). */
export const FEEDBACK_KINDS = ['bug', 'friction', 'idea'] as const;

/** Valid status values (mirrors the DB check constraint; status is
 * desk-owned - the tool never writes it, it only filters on it). */
export const FEEDBACK_STATUSES = [
  'open',
  'in_progress',
  'done',
  'wontfix',
] as const;
