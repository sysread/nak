# Intuition Toggle Plan

Status: IMPLEMENTED 2026-12-16 (M0-M5; commits 0df5a99f..cfb6df54 on
branch intuition-toggle, base origin/main 121f32a7). Refinement: cold
read + seven-lens fan-out + three fresh-reviewer rounds (round 1 both
audits PASS; rounds 2-3 folded wording/citation-level findings; no
blockers after round 2). The seedProfileDefaults re-seed gap (Open
scope question) fixed per Jeff. Local-stack QA (use-case step 9)
DEFERRED by Jeff - the parallel-streams session holds the stack; run
it with a baseline row when the stack frees up.

## SYNOPSIS

Add a `intuitionEnabled` boolean to `profiles.settings` (default ON)
with a checkbox on the Settings AI pane. When off: the browser stops
sending the intuition MODEL IDS on the `/stream` request (the shared
mood snapshot keeps riding - it feeds context recall's trigger); a
one-line server fix makes the cached-payload splice honor that same
signal (today it ignores it); the intuition pill (the brain icon)
disappears from the shared pill column (desktop and mobile wharf)
and the pregame card simply never shows a "Predicting" row. Net effect:
intuition off means no pipeline call, no `<think>` injection, and no
intuition UI affordances - the diagnostics modal stays reachable by
deep link and renders the dormant cache (D4).

## BACKGROUND

Intuition is the three-call pregame pipeline (perception, drives,
synthesis) that injects a `<think>`-tagged internal monologue ahead
of each completion. Today it has no user-facing off switch: every
normal turn runs it.

The pipeline is already gated per-turn by an EXISTING feature signal:
the browser forwards `intuitionModelId` (+ `intuitionPerceptionModelId`)
through the priming context on the `/stream` POST.
`ChatLoopOptions.intuitionModelId`'s contract says "Omitted / undefined
disables the intuition feature entirely on this turn"
(`src/lib/chat/types.ts:281-292`). The server never re-checks a
setting for intuition; the browser resolves the id via
`agentModel('intuition')` (`src/lib/models/index.ts:585-608`).

Verified signal flow today:

- Trigger evaluation is conditional on the model id:
  `supabase/functions/venice/priming.ts:715-717` evaluates
  `evaluatePreRoundTrigger` only when `intuitionModelId` is truthy.
- The pipeline run guard: `priming.ts:867`
  (`if (!intuitionModelId || !intuitionFinalTrigger) return null`) -
  no model id means the intuition IIFE never starts and publishes no
  `priming_start` event (`priming.ts:868`).
- **GAP - the cache-splice branch ignores the signal.** The splice at
  `priming.ts:1011-1012` injects a fresh CACHED payload whenever
  `intuitionCache && isPayloadFreshForInjection(...)` - it does not
  check `intuitionModelId`. Only the fallback-pulse branch
  (`priming.ts:1013-1019`) keys on the model id. This is unreachable
  today (the only model-id-absent path, `skipPrimingTurn`, also skips
  the priming stage wholesale - `Chat.svelte:4786`, server early
  return `priming.ts:519-522`), but the toggle makes it the NORMAL
  off-path: with the feature freshly disabled, a fresh cache would
  keep injecting silently. Archaeology (see D1b): the branch was born
  un-gated at feature origin (`243cc316`) and the only commit that
  reasoned about a disabled intuition applied the principle to the
  pulse branch only. The fix is one conjunct (D1b).
- **The mood snapshot is SHARED, not intuition-private.** The server
  reads `priming.intuitionMood` once (`priming.ts:701`) and feeds the
  SAME `mood` to both trigger evaluations (`:716` intuition,
  `:718-720` recall) and to the pivot gate (`:754`). The mood-shift
  trigger lives in the shared evaluator
  (`supabase/functions/_shared/priming-triggers.ts:98-102`). Gating intuition must
  therefore NOT null the mood - that would silently kill context
  recall's mood-shift refresh and stretch the follow-ups ask cadence,
  which rides the recall gather (`priming-triggers.ts:36-38`). Sending
  mood while intuition is off is inert to intuition: its trigger is
  never evaluated without the model id (`:715-717`) and the run guard
  (`:867`) blocks the pipeline regardless.
- Context recall gates INDEPENDENTLY: `priming.ts:718-720` evaluates
  the recall trigger off `contextRecallEnabled` alone, and the pivot
  gate computes per-pipeline eligibility (`priming.ts:742-745`). With
  intuition off, the gate still runs for recall's leg; recall's
  verdict composes at `priming.ts:832-840`. "Intuition off, recall
  on" is structurally supported (with the mood input preserved).
- BEGIN is published unconditionally after the priming stage
  (`getStreamingResponse.ts:630-643`), so a skipped pipeline cannot
  stall the turn.

Surfaces the toggle must affect:

- **Settings AI pane** - new checkbox, auto-apply per the pane
  convention (`docs/dev/settings.md` Conventions: optimistic flip,
  `updateSettings`, rollback on throw).
- **Diagnostic pills** - the brain pill is the `intuition` entry in
  the shared registry (`src/lib/ui/diagnostic-pills.ts:97-111`,
  `present: () => true`), rendered on both desktop column and mobile
  wharf by `DiagnosticPills.svelte` from the one list (mounts at
  `Chat.svelte:9145` desktop, `:9362` mobile). The registry already
  drops pills via `present` (samskara on no active thread,
  `diagnostic-pills.ts:130`) and the column self-compacts
  (`visibleDiagnosticPills`, `diagnostic-pills.ts:193-204`). The
  context interface carries a feature flag today
  (`intentsEnabled`, `diagnostic-pills.ts:37`, populated from
  `app.intentsEnabled` at `DiagnosticPills.svelte:62`).
- **Pregame checklist card** - rows are event-driven: the card reads
  `orderedSubconsciousRows(activeSlot.subconsciousStatus)`
  (`Chat.svelte:1148-1153`) and rows render only for ops whose start
  event arrived (`src/lib/ui/subconscious-status.ts:65-72`). With the
  pipeline off, no `priming_start op:'intuition'` event is published,
  so the "Predicting" row never appears. No card changes needed.
- **Payload plumbing (untouched)** - the broadcast listener
  (`src/lib/chat/stream-transport.ts:540-543`), event decode
  (`stream-events.ts:303`), optimistic patch (`Chat.svelte:5074-5083`),
  realtime-echo merge (`src/lib/ui/thread-buckets.ts:100-121`), and the modal
  (`src/screens/Intuition.svelte`) all keep working regardless of the
  toggle; they only ever observe events/payloads that exist.

Settings-state plumbing to clone (the `intentsEnabled` / default-on
`wikiRecordExtractionEnabled` twins):

- Settings type + read coercion:
  `src/lib/supabase/types/settings.ts:166` (type field) and
  `:370-372` (coercion).
- Patch scrub: `src/lib/supabase/settings.ts:122-323` (boolean-key
  pattern `intentsEnabled` at `:241-247`).
- App state field + seed: `src/lib/app-state/root.svelte.ts:157`
  (field; doc comment pattern at `:150-156`), seed object at
  `:252-282` (`intentsEnabled: false` at `:271`, default-ON
  `wikiRecordExtractionEnabled: true` at `:272`).
- Sign-out/activate re-seed: `seedProfileDefaults()`
  `src/lib/app-state/lifecycle.ts:48-66` - the in-function precedent
  for seeding a default-ON boolean is `app.wikiAutomaticEnabled =
  true` (`:53`); note the wikiRecordExtraction twin is NOT seeded
  there (pre-existing gap - see Open scope question).
- In-memory setter + persist wrapper:
  `src/lib/app-state/settings.ts:155-157` (`setIntentsEnabled`),
  `:394-404` (`persistIntentsEnabled` - optimistic apply,
  `updateSettings`, rollback + rethrow; identical neighbors at
  `:406-416`, `:418-428` confirm the stamped-out pattern).
- Facade re-export: `src/lib/state.svelte.ts` is the required import
  surface for state setters (`:16-18`; `persistIntentsEnabled`
  re-exported at `:34`) - M1 must add `persistIntuitionEnabled`
  there or M2's handler cannot import it.
- Hydration: `applyServerSettings` `src/lib/app-state/settings.ts:509-550`
  (`setIntentsEnabled(s.intentsEnabled ?? false)` at `:532`,
  default-ON twin at `:533`); absent key falls through to the seed,
  so `?? true` is this plan's default-on. Cross-tab: there is NO
  settings realtime sync; a second tab/device picks the flag up only
  when `refreshSettings` re-runs `applyServerSettings` on an auth
  event (`supabase.ts:275-280` -> `Chat.svelte:2436-2456`) - no new
  sync code is added by this plan, and the matrix states the
  per-device semantics precisely.
- AI pane UI: `src/screens/Settings.svelte:263` (pane-local state),
  `:1411-1423` (`onToggleIntents`), `:1996-2005` (checkbox markup with
  `.subtle` explainer), confirmation copy via `TOGGLE_NOTICES` +
  `toggleNotice` (`src/lib/ui/settings.ts:61-90`, `:93-98`; per-key
  cases tested in `tests/settings.test.ts:56-90`). No shared checkbox
  component exists (nine inline checkboxes in the pane) - inline
  cloning IS the convention; do not introduce an abstraction here.
- Schema: **no schema change.** `merge_profile_settings`
  (`supabase/schema.sql:166-186`) merges any jsonb top-level keys -
  there is no DB-side key validation; the browser scrub IS the
  validation. Only the browser coercer + scrub need the new key.

## DECISIONS

- **D1a - The browser owns the enable signal.** The toggle gates what
  the browser SENDS; it does not add a server-side DB read. The
  request body is already the per-turn feature config for priming
  (`contextRecallEnabled`, `skipPriming` ride it), and the browser
  already owns the other intuition inputs (`agentModel('intuition')`).
  Contrast with `intentsEnabled`, which gates server-side off
  `profiles.settings` (`priming.ts:209-219`) because intent minting
  runs autonomously (claim RPC). Intuition has no autonomous server
  path: the writers of `threads.intuition_payload` are the priming
  stage's `persistThreadCache` (`priming.ts:966`) and its late-persist
  path (`priming.ts:926-935`) - both inside the chat-turn priming
  stage; no cron sweep, digest, wiki, librarian, or auto-title agent
  touches the column. (The browser wrapper `setThreadIntuitionPayload`,
  `src/lib/supabase/threads.ts:709-719` via `supabase.ts:507`, has
  ZERO callers in `src/` - flagged for deletion in M3.)
- **D1b - One-line server fix: the cache splice honors the signal.**
  `priming.ts:1011` gains `intuitionModelId &&` so a disabled feature
  cannot inject a cached payload either. This is not a new rule - it
  extends the feature's own recorded principle. Archaeology: the
  un-gated cache-splice shape predates the server move (born
  browser-side in `243cc316`, relocated by the priming-relocation
  commits with the branch verbatim and never given an enable-check),
  and the one commit that reasoned about a disabled intuition
  (`001e8867`) recorded "with intuition disabled, no pulse: a generic
  monologue must not appear on a feature the user turned off" - and
  gated the PULSE branch only. This conjunct applies that same
  principle to the cache branch and makes the documented contract
  ("disables the intuition feature entirely") actually true on the
  now-reachable path. No new signal, no DB read.
- **D2 - Default ON.** `intuitionEnabled ?? true` on hydration.
  Intuition is an existing always-on behavior; a new toggle must not
  change default behavior - it is an opt-out. Archaeology note: there
  is no recorded defaulting principle; the observed seed pattern
  (`root.svelte.ts:268-274`) is autonomous-agent features ON
  (`wikiAutomaticEnabled`, `wikiRecordExtractionEnabled`,
  `wikiLibrarianEnabled`, `memoryLibrarianEnabled`), prompt-shaping
  experiments OFF (`clearWritingEnabled`, `emphasisMarkdown`,
  `intentsEnabled` - the last conditional on its recorded efficacy
  bar). Intuition reads as the autonomous-agent family; the
  no-behavior-change rationale governs regardless.
- **D3 - Pill hidden, not disabled.** `present: (ctx) =>
  ctx.intuitionEnabled` on the intuition descriptor. Today the pill
  hides-by-disable (present always, enabled on data -
  `diagnostic-pills.ts:100-101`); with the feature off, a permanently
  faded pill would promise data that never arrives. The samskara
  precedent drops the slot entirely and the column re-flushes
  (`diagnostic-pills.ts:193-204`). A dormant cache (user toggled off
  with a payload present) stays in the DB untouched and revives on
  re-enable.
- **D4 - Intuition modal deep link stays reachable.** `?modal=intuition`
  still opens and renders the dormant cache; it runs nothing. The pill
  is the only affordance and it is gone when off. Minimal diff;
  revisit only if it bothers someone.
- **D5 - Naming.** Settings key `intuitionEnabled`; app state
  `app.intuitionEnabled`; persistence `persistIntuitionEnabled`;
  pane handler `onToggleIntuition`; checkbox `name="intuition-enabled"`;
  `TOGGLE_NOTICES`/`toggleNotice` key `'intuition'`. No name
  collision today (`intuitionEnabled` appears nowhere in `src/`).
- **D6 - Send-path shape: gate the model ids, NOT the mood.** Extract
  the per-turn intuition options decision into a pure
  `src/lib/ui` helper (the screens CLAUDE.md rule; the extraction
  precedent is `diagnostic-pills.ts:16-20` -> `docs/dev/frontend-organization.md`
  - decision logic out of screens, tested in `tests/`). The helper
  takes TWO separate facts, because its
  output must distinguish them: `skipPrimingTurn` (refinement / quick
  send) and `intuitionEnabled` (the setting), plus the caller-resolved
  model ids (`agentModel` stays at the send site) and the caller's
  mood projection (`moodState` stays there too). Output rule:
  `intuitionModelId`/`intuitionPerceptionModelId` are undefined when
  `skipPrimingTurn || !intuitionEnabled`; `intuitionMood` is the
  caller's mood arg nulled ONLY by `skipPrimingTurn` - a toggle-off
  turn keeps the mood riding (Background: the mood feeds recall's
  trigger and the pivot gate). The `skipPrimingTurn` basis is computed
  OUTSIDE the `oneAttempt` closure (`Chat.svelte:4787`): send-time
  semantics for all 429 retry attempts, matching today's behavior.
  (Comment-fix scoping note: `src/lib/venice.ts:336`'s existing
  comment names neither recall nor the gate as mood consumers - M3's
  clarification covers it, but do not expect the current comment to
  say more than the trigger evaluator.)
- **D7 - Context recall's symmetric splice quirk is out of scope.**
  The recall splice (`priming.ts:986-989`) has the same shape - a
  fresh cache injects even when `contextRecallEnabled` is false. The
  same two-step unreachability argument applies: the only path that
  sends `contextRecallEnabled: false` today is `skipPrimingTurn`
  (`Chat.svelte:4845`), which also sets `skipPriming: true`
  (`Chat.svelte:4822`) and skips the priming stage wholesale - so the
  splice never executes with recall disabled. This plan does not
  touch it; noted so a future recall toggle starts from the same
  finding.

## STATE AND TRANSITION MATRIX

State: `setting` = persisted `profiles.settings.intuitionEnabled`
(on is the default/absent case; **per-device** - the toggle gates what
EACH device sends; there is no settings realtime sync, so another
device that hydrated while on keeps sending until its next
`applyServerSettings` at activate/cross-tab auth refresh); `cache` =
this thread's `threads.intuition_payload` (none / fresh / stale).
Fresh vs stale is the trigger evaluator's two-armed fuse
(`_shared/priming-triggers.ts:30-47`): fresh = under 12 user rounds
since the write AND under 1h wall-clock; stale = EITHER arm tripped,
and either arm alone forces a refresh on the next send. (The separate
injection guard, `isPayloadFreshForInjection`, is wall-clock-only and
acts as the backstop when a refresh did not run - it never extends
what the trigger does.) Per-send behavior AFTER the change (rows
describe THIS device's next send):

| setting | cache | pipeline called | `<think>` injected | pill | pregame row |
|---|---|---|---|---|---|
| on | none | yes (cold trigger) | fresh result, or pulse on timeout | present, disabled | Predicting (while running) |
| on | fresh | only if a trigger fires (else debounce; the pivot gate can also mint a `'pivot'` refresh on a deterministically-clean cache) | cached (or fresh result) | present, enabled | Predicting only when a refresh runs |
| on | stale | yes (stale fuse) | fresh result or pulse | present, enabled | Predicting |
| off | fresh | no | NOTHING (splice fix D1b) | hidden | none |
| off | stale/none | no | nothing (already true) | hidden | none |

Mood-trigger preservation (the D6 rule): on an off-device turn, the
mood snapshot still rides to the server, so recall's mood-shift
trigger and the pivot gate behave exactly as when intuition is on.

Transitions:

- **off -> on**: no data migration. The dormant cache re-enters
  normal rotation per the on-rows above: a flip with the cache still
  fresh (under both fuse arms) finds it reused as-is until a trigger
  fires; a flip with either arm tripped (12 user rounds or 1h) finds
  it stale and the stale fuse refreshes on the next normal send. The
  pill reappears immediately either way (registry reads the flag).
- **on -> off**: cache goes dormant, never deleted. Mid-turn toggle
  (settings open while a turn streams): the in-flight turn already
  captured its options; the next send honors the new value.
- **skipPrimingTurn** (refinement / quick send): unchanged - the
  helper's `skipPrimingTurn` input dominates: ids omitted AND mood
  nulled regardless of the `intuitionEnabled` input (D6 folds both
  cases into the same id-gating output).
- **Precedence**: `skipPriming` (wholesale stage skip) still dominates
  everything; the setting only decides what a priming-stage turn sends.

## DELTAS FROM TEMPLATE

Template = the `intentsEnabled` toggle (closest plumbing twin); second
template = `wikiRecordExtractionEnabled` (the default-ON twin).
Verified against the sources, not remembered:

| Aspect | Template does | This plan does | Why |
|---|---|---|---|
| Default | false (opt-in), seed `root.svelte.ts:271` | true (opt-out, `?? true` at hydration) | existing always-on behavior; wikiRecord precedent; no-behavior-change |
| Server gate site | DB read per turn `priming.ts:209-219` + claim-RPC predicate | none - browser body + one-conjunct splice fix `priming.ts:1011` | intuition has no autonomous server path (D1a/D1b) |
| Mood input | n/a (intents has none) | rides whenever priming runs; never gated by the toggle (D6) | shared trigger input for recall + pivot gate |
| Pill behavior | always present; copy adapts (`diagnostic-pills.ts:146-163`) | `present` gated off (D3) | a dead brain pill promises data |
| Drawer/inspector | `Intents.svelte` gates its section on the flag | modal untouched (D4) | pill is the only affordance |
| Schema | none | none | `merge_profile_settings` takes any key |
| Confirmation copy | `toggleNotice('intents', ...)` | `toggleNotice('intuition', ...)` | same table, new key |

## MILESTONES

- **M0 - Test homes first** (per the testing rule, before the code
  they cover):
  - app-state hydration test home (none exists today): absent key
    resolves true, explicit false stays false, explicit true stays
    true - the default direction is the one semantic nothing would
    otherwise catch.
  - the pure send-options helper's tests (D6; two inputs -
    `skipPrimingTurn` and `intuitionEnabled` - so the two mood cases
    are distinguishable): toggle-off -> ids undefined + mood
    preserved; skipPrimingTurn -> ids undefined + mood null; on ->
    ids + mood passed through.
- **M1 - Settings plumbing (browser).** Types + coercion
  (`supabase/types/settings.ts`), patch scrub (`supabase/settings.ts`),
  app state field + seed TRUE (`root.svelte.ts`, doc comment citing
  the no-behavior-change rationale), re-seed (`lifecycle.ts:53`
  precedent), hydration `?? true` + `persistIntuitionEnabled`
  (`app-state/settings.ts`, clone of `persistIntentsEnabled`), AND
  the facade re-export of `persistIntuitionEnabled` in
  `src/lib/state.svelte.ts` (`:34` precedent; without it M2's
  handler cannot import the wrapper the way its nine siblings do).
- **M2 - Settings UI.** AI pane section: `.subtle` explainer +
  checkbox (clone the Working intentions block shape; copy says what
  turning OFF does: no pregame "Predicting" pass, no brain pill, this
  device only). `onToggleIntuition` + error/info pair +
  `TOGGLE_NOTICES` entry.
- **M3 - Send-path + pill gating (browser).** `Chat.svelte` send
  site: consume the M0 helper; delete the uncalled
  `setThreadIntuitionPayload` wrapper (`supabase.ts:507`,
  `threads.ts:709-719` - re-verify zero callers incl. tests at build
  time; knip will also police this) and repair the now-dangling
  sibling reference in `setThreadContextRecallPayload`'s doc comment
  (`threads.ts:721-724`). `diagnostic-pills.ts`: add
  `intuitionEnabled: boolean` to `DiagnosticPillContext`, `present`
  gate on the intuition pill, update the `present` doc comment
  (`diagnostic-pills.ts:51-55` - "always present" is no longer true
  for intuition). `DiagnosticPills.svelte:62`: pass the flag. Also
  fix the `intuitionMood` ownership comment in `src/lib/chat/types.ts:304-313`
  (it describes only the intuition mood-shift comparison) and clarify
  the neighbor at `src/lib/venice.ts:336` (already partially
  attributes the shared consumption).
- **M4 - Server splice fix.** `priming.ts:1011` gains
  `intuitionModelId &&` (D1b). Add a mood-ownership comment on the
  wire type (`supabase/functions/venice/index.ts:1016` - none exists
  today; the field's NAME is what carries the intuition-only framing
  - the surrounding parent comment at `:1007-1012` is
  pipeline-generic), and while there, the `skipPriming`
  comment at `:1021-1022` ("set by the second-thoughts refinement
  turn") should also name quick sends (`Chat.svelte:4786`). Optionally
  one comment line at the pivot-gate eligibility noting the dead
  `'pivot'` verdict when intuition is off (the gate mints it, the run
  guard blocks it - `pivot-gate.ts:186-190` + `priming.ts:867`).
  Nothing else server-side.
- **M5 - Docs + QA use case.** Dev docs: `intuition.md` (Entry
  points: chat-loop options now also gated by the setting; the
  "no ephemeral message is injected" contract claim is now actually
  enforced; Interactions: Settings), `settings.md` (AI pane bullet +
  known keys list + Interactions), `diagnostic-pills.md` (intuition
  pill now conditionally present), `prompt-augmentation.md` (the
  intuition think block can be absent by user choice, not only by
  failure/timeout). User docs: `docs/user/settings.md` (AI toggles
  list; copy must say the toggle is per-device - no settings realtime
  sync) + `docs/user/intuition.md` (the toggle + what hiding the pill
  means). QA use case: `docs/qa/use-cases/intuition-pipeline.md`
  gains a gated-off variant; `intent-injection-toggle.md` is the
  results-row template. Execute the baseline against unchanged code
  first, then after, per the before/after rule.

## TEST PLAN

Written before the code changes they cover:

- `tests/diagnostic-pills.test.ts` - intuition pill present when
  `intuitionEnabled: true` (with and without payload), absent when
  `false`. **Mirror the samskara drop cases (`:68-75`, `:101-114`)**
  for drop + column re-flush - NOT the `intentsEnabled: false` cases
  (`:59`, `:145`), which pin presence-with-copy-change (the opposite
  of D3). ONE context-literal site needs the new field:
  `fullContext()` (`:10-22`) - the other literal (`:161`) spreads
  `fullContext()` and inherits it; the file fails to typecheck until
  `fullContext()` is updated.
- `tests/settings.test.ts` - `toggleNotice('intuition', ...)` copy.
- `tests/user-settings.test.ts` + `tests/settings-scrub.test.ts` (the
  coercer + scrub homes; boolean patterns at `:194-213` and `:40-66`) -
  `coerceSettings({ intuitionEnabled: true })` round-trips; absent
  stays absent; non-boolean DROPS (which reads as absent -> ON - the
  safe direction for a default-on opt-out, and identical to every
  twin); scrub routes undefined to `p_remove`, boolean to `p_set`.
- New app-state hydration tests (M0 home): absent -> true, false ->
  false, true -> true.
- New send-options helper tests (M0 home): the D6 truth table
  including the B1 regression (B1 = the shared-mood constraint from
  Background: the mood snapshot feeds context recall's trigger and
  the pivot gate, so gating intuition must not gate the mood) -
  intuition off + mood shift present -> model ids undefined AND mood
  preserved.
- `supabase/functions/tests/priming-orchestration.test.ts` - NEW
  cases (harness `makeAdmin`/`makePublisher`/`makeDeps` at `:42-130`;
  `priming: {}` with omitted model id already exercised at `:363`):
  1. `intuitionModelId` ABSENT + `contextRecallEnabled: true` + a
     FRESH intuition cache (fixture: `computed_at_round = round-1`,
     `computed_at_at = now - small`) -> no intuition think block
     spliced, no fallback pulse, recall block present, no intuition
     events. (The D1b regression test - without the fix the fresh
     cache splices. The existing disabled-intuition test at `:349-383`
     uses a STALE payload and so never exercised this.)
  2. `intuitionModelId` absent + NO cache -> nothing spliced (pin the
     trivially-true case).
  3. `intuitionModelId` PRESENT + fresh cache -> cached think spliced
     (guards the fix against over-masking; already exercised at
     `:516-553`, `:675-706` - pin explicitly).
  4. `intuitionModelId` ABSENT + mood shift + recall on -> recall's
     mood trigger FIRES (the B1 server-side companion: mood riding
     preserves recall scheduling).

## VERIFICATION

- `mise run check` (full gate, both test islands) before each commit.
- Local stack QA (settings modal deep link `?modal=settings`, parsed
  by `src/lib/routing.svelte.ts:190-194`): DEFERRED by Jeff
  2026-12-16 - the parallel-streams session holds the dev stack; the
  step-9 walkthrough in
  `docs/qa/use-cases/intuition-pipeline.md` executes (with a
  baseline row) once the stack frees up. The gate's Deno
  orchestration tests cover the server contract in the meantime.

## OPEN SCOPE QUESTION (for Jeff)

RESOLVED 2026-12-16 (Jeff): fix it in this change. M1 re-seeds
`clearWritingEnabled` (false) and `wikiRecordExtractionEnabled` (true)
alongside `intuitionEnabled` - done in this implementation; covered by
the hydration test home's re-seed case.

## REVISION LOG

- R1 draft: browser-only gate (wrong - missed the splice gap).
- R2: explorer findings folded - cache-splice leak fixed by D1b;
  state matrix + template ledger added.
- R3: cold read folded - D7 mechanism added; off->on transition
  corrected to defer to the matrix.
- R4: seven-lens fan-out folded - B1 (mood is shared; D6 gates ids
  only); D1b grounded in the recorded 001e8867 principle (archaeology);
  test-mirror repointed to the samskara drop cases (evidence); mount
  variant swap (evidence); app-state + send-helper test homes
  (safe-to-modify); per-device semantics + dead-writer flag +
  comment fixes + coercer verdicts folded (pre-mortem/pattern).
- R5: round-1 reviewer folds - all wording-level; both audits PASS;
  no blockers. Test-site count corrected (fullContext spread covers
  the :161 literal); M3 gains the dangling sibling-comment repair;
  M4 comment fixes reclassified add-vs-fix; B1 glossed at first use;
  matrix on|fresh cell names the pivot gate; QA deep-link attribution
  cites routing.svelte.ts instead of an unrecorded QA doc.
- R6: round-2 reviewer folds - D6 gains the two-input signature
  (skipPrimingTurn and intuitionEnabled separate; C1 contradiction
  fixed, no decision change); M1 adds the state.svelte.ts facade
  re-export (G1); reasoning-picker precedent citation corrected to
  its test file (E1); M4 parent-comment claim reworded (E3);
  cross-tab and schema wording aligned with reality (G4/G5); QA
  bullet names the expected pivot-gate log calls (G3); pill naming
  unified (C3).
- R7: round-3 reviewer folds - M1's MILESTONE BODY gains the facade
  re-export clause (the R6 log overclaimed: it had only landed in
  Background prose); stale `intuitionOff` term in the transitions
  bullet fixed; D6 precedent recited to diagnostic-pills.ts:16-20 +
  frontend-organization.md (the reasoning-picker test documents an
  isolated-mount rationale, not extraction); D1b origin attribution
  corrected (the un-gated branch's server-side birth is the
  relocation commits, not 243cc316; reshape count dropped as
  unverifiable); venice.ts:336 characterization softened; QA variant
  notes the benign late-persist event after a mid-turn toggle-off.
