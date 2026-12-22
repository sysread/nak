# Desk-liveness indicator plan (the Feedback drawer's heartbeat pill)

Status: BUILT on the `desk-liveness` branch (plan committed first;
tests written before code; live QA + results row landed). Spec set
by Jeff via the coordinator (2026-12-22, including the
traffic-light amendment). The coordinator lands; no push.

## SYNOPSIS

A small status row at the top of the Feedback drawer tab's panel
(`src/screens/Feedback.svelte`, above every surface) telling Jeff
whether the intake desk is watching the queue right now. Three
states, driven by the desk heartbeat (`app_config.
feedback_desk_last_seen`):

- GREEN dot + "Desk on watch · seen N min ago" - last seen under
  15 minutes ago (the poll's healthy cadence).
- YELLOW dot + "Desk quiet · last seen N min ago" - 15-45 minutes
  (inside the liveness window but no recent beat; the machine may
  be napping).
- GRAY dot + "No desk watching" - older than 45 minutes, or never
  stamped. Absence reads as absence, never as an alarm and never
  as a stale time dressed up as live.

Refresh: read on panel open + every 60 seconds while mounted
(`setInterval`, cleared on destroy). No realtime.

## VERIFIED PREMISES

1. **The heartbeat exists and is kept fresh by the desk's 10-minute
   automation while Jeff's machine is awake.** Every desk
   poll/ack/arm stamps it: `buildHeartbeatSql` at
   `supabase/functions/venice/tools/feedback-ops.ts:789-791`
   (`update public.app_config set feedback_desk_last_seen = now()`).
2. **The op-side liveness rule to match.** `intakeStatusOp`
   (`feedback-ops.ts:736-778`) reads the stamp and computes
   `alive = lastSeen !== null && now - lastSeen <
   DESK_ALIVE_WINDOW_MINUTES * 60_000`; stale/absent reads as
   'unattended' by explicit field. The window constant is
   `DESK_ALIVE_WINDOW_MINUTES = 45` at
   `supabase/functions/_shared/feedback-limits.ts:33`.
3. **The constant is importable browser-side.**
   `src/lib/feedback.ts:42` already carries
   `DESK_ALIVE_WINDOW_MINUTES = 45`, parity-pinned against the
   Deno mirror by `tests/feedback-limits-parity.test.ts`
   (EXPECTED_KEYS + value assertions). The verdict helper imports
   it; no new mirror copy needed.
4. **The browser may read app_config.** One authenticated select
   policy covers the row; the settings slice already reads
   price caps and the admin allowlist the same way, selecting
   only the columns it needs - never `venice_api_key`
   (`src/lib/supabase/settings.ts:65-97`, getPriceCaps /
   getIsAdmin). The new read follows that exact shape.
5. **The header idiom to match.** The samskara diagnostics panel
   renders its headline as a row: severity dot + label
   (`src/components/SamskaraHealthPanel.svelte:126-130`,
   `.sev-dot` at :396-411, 0.6rem round, `var(--ok)`/amber/
   `var(--danger)`). The liveness row reuses this dot idiom.
6. **Timestamp wire shapes.** The edge op normalizes pg's text
   form (`'2026-12-22 10:00:00+00'` - two-digit offset that
   `Date.parse` rejects) before comparing
   (`feedback-ops.ts:780-784`, normalizeTs). PostgREST returns
   the ISO form, but the browser helper normalizes defensively
   so both wire shapes parse (the same column can be read
   through either path).
7. **Theme color support.** `--ok` and `--warn` are theme-aware
   (`src/styles.css`: dark :84-85 green #22c55e / yellow
   #eab308; light :134-135 green #15803d / amber #b45309), so
   the yellow dot keeps contrast on light arms (the samskara
   panel's hard-coded #f59e0b warn dot does not - ours uses
   `var(--warn)` instead). Terminal style overrides only
   --accent pairs, not --ok/--warn/--muted, so all four theme
   arms (dark/light x soft/terminal) get the same three dot
   colors with mode-appropriate contrast.

## DECISIONS (resolved scope)

- **Three bands, not two.** Jeff's 2026-12-22 amendment: green
  <15 min, yellow 15-45, gray >45/absent. Gray over red:
  absence is not an alarm. Wording confirmed: "desk on watch /
  no desk watching" (not "coordinator IN/OFFLINE").
- **No new component.** The indicator is a row in Feedback
  .svelte, matching the samskara health headline (which is also
  inline in its panel). Pure logic goes to the existing
  `src/lib/ui/feedback.ts` per the house split; components.md is
  not touched.
- **Error degradation is gray.** A failed/absent read returns
  null and renders "No desk watching": we cannot confirm a desk
  is watching, and showing alive on uncertainty would be the
  lying direction. Same degrade-to-safe rule as getPriceCaps.
- **The 15-minute band edge is UI-only knowledge**
  (`DESK_POLL_FRESH_MINUTES` in src/lib/feedback.ts, exported so
  the parity test can pin it as a canonical extra; the edge tool
  has no reason to know it). The 45-minute edge is the op's
  constant, single-sourced via the existing import + parity pin.
- **Label clock ticks only on the 60s cadence.** The minute-prec
  label re-derives from a `deskNow` state advanced by each
  refresh; no second timer, no drift risk beyond a minute.
- **Tests before code** (the repo rule): the verdict truth
  table, boundary cases (15:00 exactly is quiet, 45:00 exactly
  is gray), the normalize form, the slice read (stub client),
  the facade passthrough (the cookbook-tools pattern), and a
  source wiring pin (the ordering-guardrail pattern already used
  in tests/feedback-ui.test.ts for the stamp split).
- **No component-mount test.** Feedback.svelte has no mount-test
  precedent; the wiring pin + live QA cover the template. No
  vite.config.ts environmentMatchGlobs change needed (new tests
  are DOM-free).

## SURFACES

1. `src/lib/ui/feedback.ts` - DESK_POLL_FRESH_MINUTES,
   DeskLivenessVerdict, deskLiveness().
2. `src/lib/feedback.ts` - DESK_POLL_FRESH_MINUTES canonical
   constant (ui imports it; parity test pins it as an extra).
3. `src/lib/supabase/settings.ts` - getFeedbackDeskLastSeen()
   slice fn; `src/lib/supabase.ts` - delegating facade method.
4. `src/screens/Feedback.svelte` - the liveness row + the
   mount/interval effect + styles.
5. Tests: tests/feedback-ui.test.ts (verdict + wiring pin),
   tests/feedback-desk-liveness.test.ts (slice + facade
   passthrough), tests/feedback-limits-parity.test.ts
   (CANONICAL_EXTRAS gains DESK_POLL_FRESH_MINUTES).
6. Docs: docs/dev/feedback.md, docs/user/feedback-reports.md.
7. QA: docs/qa/use-cases/feedback-reports.md results row (live
   three-state + four theme arms + 390px if the stack window is
   free; else structural, stated).

## VALIDATION

`mise run check` exit 0 unpiped (final tree, post-rebase), plus
`mise run functions-check` + `mise run functions-test`; grep the
build log for `(!)`. No schema change, so no migration surface.
