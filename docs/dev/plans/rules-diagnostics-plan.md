# Rules diagnostics page - plan

Jeff's ask: a RULES DIAGNOSTICS page for the Rules drawer tab, mirroring the
samskara diagnostics, as the DEFAULT page of that surface, reachable from the
top menu identically to samskara's. Stats about rules and the maintenance
process (the autonomous-triage machinery, agents/rules_judgment.ts).

## Cloned pattern (what we copy, and deltas)

Cloned: the Samskara diagnostics tab.

- `src/screens/Samskaras.svelte` - main panel; `overview` is the default
  sub-view, the per-samskara Corpus is reached by selecting a sidebar row.
- `src/components/SamskaraHealthPanel.svelte` - the Overview/default surface:
  severity-dot headline + Refresh, grouped `health-card` sections of
  `health-row` label/value pairs. Loads its own snapshot on mount.
- `src/lib/ui/samskara-health.ts` - pure primitives (thresholds, severity,
  headline copy). Component is glue.
- `samskara_health_snapshot()` / `samskara_rates()` in supabase/schema.sql -
  `language sql stable security invoker` RPCs reading `auth.uid()`-scoped
  rows; consumed by a facade delegate (`SupabaseService.samskaraHealthSnapshot`)
  over a slice wrapper (`src/lib/supabase/samskara.ts`) with camelCased types
  in `src/lib/supabase/types/samskara.ts`.
- Top bar: the tab's global surface is reachable from a top-bar action wired
  through a `$bindable` trigger flag into the panel (Samskaras'
  `triggerOverviewView`, Chat.svelte `samskaraOverviewTrigger`).

Deltas from the clone:

1. The Rules tab already exists (`src/screens/Rules.svelte`) and is already
   in the top menu (Chat.svelte drawer nav, `onPickRulesTab`). We change its
   DEFAULT surface from the changelog to the new diagnostics page; the
   changelog becomes a secondary surface reached from the top bar. The menu
   entry itself needs no new plumbing - it is the same tab.
2. Samskara's sub-views are overview|corpus switched by selection; rules'
   are diagnostics|history switched by top-bar triggers (two new `$bindable`
   booleans, the samskara/wiki/feedback trigger pattern) plus selection
   (`route.rule` still opens detail/edit on top of either).
3. "Last sweep tick" is not persisted anywhere, so we add plumbing: the
   venice function's rules sweep stamps the `app_config` singleton (the
   pre-approved internal-metrics approach).
4. Theme arms come free: the panel reuses the samskara health class
   vocabulary (`health-card`, `health-row`, `sev-dot`, ...), which
   styles.css' terminal overrides already target by plain class name.

## Stats set (one new RPC: `rules_health_snapshot()`)

Security-invester SQL over `auth.uid()` rows (RLS is the boundary; no new
grants - same as the samskara snapshot). All counts live, no stored history.

- Population: `active` / `pending` / `declined` counts.
- Pending drain (mutually exclusive buckets over pending rows, in claim-RPC
  order): `pending_in_flight` (claim held, not expired), `pending_pinned`
  (judged_attempts >= 8), `pending_waiting_embed` (no embedding yet),
  `pending_waiting_age` (younger than the 48h first-crack window),
  `pending_claimable` (the claim RPC's full predicate incl. free claim -
  the queue depth), `pending_human_hold` (last_author='user': panel-edited
  exile - the machine never disposes these).
- Judging ledger: `judged_attempts_sum`, `grounded_sum`,
  `contradicted_sum` (sums over live rows); transitions to date from the
  changelog's autonomous rows: `auto_activations` (message LIKE
  'Auto-promoted:%'), `auto_deletions` ('Auto-deleted:%'), `reaped`
  ('Never evidenced:%'). The prefixes are written by rules_apply_judgment /
  rules_reap_never_evidenced in this same file.
- Worker health: `judgment_claims_stuck` (holder set, claim expired),
  `capture_claims_in_flight` / `capture_claims_stuck` (threads table's
  rules_capture_claim pair), `reap_due` (pinned past the 30-day grace,
  claim free - the reaper's next take), and the new
  `last_sweep_tick_at` + `last_sweep_summary` read off app_config.
- Fires: `fires_total` (sum fire_count), `fired_recent` (last_fired_at
  within 7 days; rules keep no per-fire event rows - fire_count /
  last_fired_at is the whole fire record), `last_fired_at`, `avg_confidence`
  (active rows; the posterior's prior p0=0.5 is a constant the panel prints).

## Surfaces touched

1. `supabase/schema.sql` - `alter table app_config add column if not exists
   rules_last_sweep_tick_at timestamptz, rules_last_sweep_summary jsonb;`
   plus the new `rules_health_snapshot()` function.
2. `supabase/functions/venice/index.ts` - `runRulesSweepTick` stamps the
   app_config singleton after both ticks (best-effort; the summary is the
   capture + judgment tick summary already returned).
3. `src/lib/supabase/types/rules.ts` - `RulesHealthSnapshot` type.
4. `src/lib/supabase/rules.ts` - `rulesHealthSnapshot(client)` slice wrapper
   (RPC call + camelCase coercion, the samskaraHealthSnapshot shape).
5. `src/lib/supabase.ts` - facade delegate `rulesHealthSnapshot()`.
6. `src/lib/ui/rules-health.ts` - NEW pure module: drain-bucket assembly +
   labels, severity thresholds, sweep-staleness bands, ledger/transition
   labels, headline copy, count phrasing. Imports `severityFor` /
   `worstSeverity` from `./samskara-health` (the memories-relativeTime
   sharing precedent) instead of duplicating.
7. `src/components/RulesHealthPanel.svelte` - NEW component (glue; clones
   SamskaraHealthPanel's idiom and class vocabulary so the terminal arm in
   styles.css applies unmodified).
8. `src/lib/ui/rules.ts` - `rulesPanelSurface` gains the `subView` param;
   fallback (no routed rule, mode list) renders `subView` instead of a hard
   'history'.
9. `src/screens/Rules.svelte` - sub-view state + three trigger effects;
   renders RulesHealthPanel as the default surface.
10. `src/screens/Chat.svelte` - Rules top-bar actions become: Diagnostics
    (pulse icon, the samskara Overview twin - also clears an open rule),
    Changelog (new clock icon snippet), New rule (file-plus icon, reuses
    the feedbackFileIcon snippet). The old single "All rules" back arrow is
    folded into Diagnostics/Changelog (both clear `route.rule` in their
    effects). Drawer-tab title copy updated to mention diagnostics.
11. Tests: `tests/rules-health.test.ts` (NEW, node env - no DOM: thresholds,
    drain math, ledger rollups, staleness bands, wrapper coercion against a
    stubbed client, schema parity pins for the 48h/8/30d literals and the
    changelog message prefixes); `tests/rules.test.ts` - extend the
    `rulesPanelSurface` block for the subView param. No new DOM tests, so no
    vite.config.ts environmentMatchGlobs change.
12. Docs: `docs/dev/rules.md` (Diagnostics section + Files/Interactions),
    `docs/dev/components.md`, `docs/dev/diagnostic-pills.md` (pointer: the
    rules pill opens the per-turn fired modal; the full diagnostics PAGE is
    the Rules tab's default), `docs/dev/architecture.md` (app_config row
    description gains the sweep stamp), `docs/user/rules.md` (user manual),
    `docs/qa/use-cases/rules.md` (new section + results row).

## Severities (starting bars, tune later)

- `pending_claimable`: warn 50, alarm 200 (the judgment drains 4/hour =
  96/day; half a day of drain vs two days).
- `judgment_claims_stuck` / `capture_claims_stuck`: 1 / 3 (the samskara
  stuckClaims bands).
- Sweep staleness: warn at 2h, alarm at 24h (the :21 cron is hourly); a
  never-recorded tick (column just shipped, or a fresh install) renders
  informational, not dotted.
- `reap_due`, in-flight claims, waiting buckets, pinned: informational
  (they describe the machinery working, not a fault).
- Headline: worst of [claimable depth, stuck claims, sweep staleness].

## Verification

- `mise run check` exit 0 unpiped; grep the build log for `(!)`.
- `mise run functions-check` + `mise run functions-test` (the stamp touches
  the venice function).
- QA: live if the stack window is free (ports + roster) - page renders real
  numbers cross-checked against psql, menu entry works, light/dark/terminal
  arms. Results row appended to docs/qa/use-cases/rules.md. Else structural
  only, and SAY SO in the report.
