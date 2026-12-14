# Pregame Shared Window Plan

Status: REFINED - two fresh-context review rounds complete (round 1:
1 blocker + 6 should-fixes folded in; round 2: 3 should-fixes folded
in, no blockers). Design approved by Jeff; implementation next.

## SYNOPSIS

Replace the pregame's per-pipeline timers with one shared 12-second
window. Today the intuition and recall pipelines each race a fresh 5s
deadline from their own start, after a serialized samskara stage that
nothing depends on; the result is a pregame that (a) times out on
essentially every turn that actually runs the pipelines, and (b) dead-
waits up to 1.5s before intuition/recall even start. The fix: fire all
surviving pipelines as early as their inputs allow, race them all
against one common deadline instant, and keep the pivot gate's 1.5s cap
as the bound on the decide phase.

## BACKGROUND

The pregame is the server-side priming stage that runs before the
first token of every chat turn. `getStreamingResponse` awaits the whole
stage before publishing BEGIN (`getStreamingResponse.ts:630-643`), so
time-to-first-token pays for everything it does.

Current sequencing inside `runThinkChain` (`venice/priming.ts:664`):

1. `readThreadCaches` - one awaited DB read (`priming.ts:694`),
   unbounded, feeds trigger evaluation.
2. Trigger evaluation (pure) per pipeline
   (`priming.ts:702-707`).
3. Samskara bundle (compound read + cosine fire) starts, raced against
   its own 1.5s cap `SAMSKARA_PRIMING_TIMEOUT_MS` (`priming.ts:70`,
   `:787-795`); the pivot gate starts at the same t0, capped by
   `PRIME_GATE_TIMEOUT_MS = 1500` (`pivot-gate.ts:48`).
4. The samskara race is **awaited**, then the gate is consumed
   (`priming.ts:787-824`). Only then do the intuition and recall
   pipelines **start** (`priming.ts:850-899`), each raced against a
   fresh 5s deadline `PRIME_PIPELINE_TIMEOUT_MS` (`priming.ts:81`,
   `:901-938`).

Two problems, one measured and one structural (the measurement from
the 2026-11-25 live QA, recorded in the intuition-pregame-latency
plan, `intuition-pregame-latency-plan.md:6-16`):

- **The 5s deadline loses essentially every race that matters on the
  local stack.** The intuition pipeline took 12-17s per turn on warm
  local turns; the timeout path was the common path there and
  payloads landed one turn late via the late persist. Prod latency is
  unverified (warm isolates may differ).
- **The samskara await is dead serialization.** Nothing downstream
  reads samskara's output: the think chain is spliced at the end from
  all three results (`priming.ts:959-1004`), and the intuition/recall
  pipelines never consume the fire. On non-gate turns (cold/mood
  triggers - the common case on active threads, since each reply mints
  a samskara and shifts the mood band), no gate call happens at all,
  so the awaited samskara race delays intuition/recall start by up to
  1.5s for no dependency reason.

Worst-case user-visible pregame today: unbounded pre-stage overhead +
cache read + 1.5s (samskara/gate) + 5s (pipelines) + DB roundtrips.

## DECISIONS

- **D1 - One shared 12s window, one deadline instant.**
  `PRIME_PIPELINE_TIMEOUT_MS` 5000 becomes `PRIME_WINDOW_MS = 12000`.
  The window anchors at trigger-evaluation completion - the instant
  the gate and the samskara bundle start today (gate start at
  `priming.ts:733-746`, bundle at `:762-795`; the same synchronous
  stretch). Mechanically: ONE `deadlineAt = Date.now() +
  PRIME_WINDOW_MS` captured right after trigger evaluation, and each
  race receives `deadlineAt - Date.now()` as its budget (the `nowMs`
  snapshot at `priming.ts:687` predates the cache read and is NOT the
  anchor). Every fired pipeline races the SAME instant, not 12s from
  its own start. On gate turns intuition/recall start after the gate
  settles (<=1.5s) and get the remaining budget; a slow recall cannot
  shorten intuition's budget because they run concurrently against
  the same instant. Jeff's confirmation: "they can all share the same
  timeout... they all have to execute within the same $threshold
  window."
- **D2 - Samskara's private cap leaves the pregame.** The standard
  pregame stops using `SAMSKARA_PRIMING_TIMEOUT_MS`
  (`priming.ts:70`) - the samskara bundle races the shared window
  like everything else. The 1.5s cap bought nothing once the stages
  run in tandem - a hung cosine fire now holds the turn at most until
  the window, where before it was cut at 1.5s and the turn started
  without samskara priming. Accepted trade (Jeff's call): rare
  slow-fire turns wait longer in exchange for keeping the priming
  value. The CONSTANT SURVIVES, re-scoped: `runRefinementPriming`'s
  doubt-keyed probe race uses it (`priming.ts:617`), and the
  refinement path's behavior is otherwise untouched - the comment
  re-scopes to "the refinement probe's bound" and the value stays
  1500. Side benefit worth naming: routed through `racePipeline`'s
  loser registration, the pregame samskara race stops being a
  floating promise - the pre-existing hole the prior plan's D4
  deferred (`intuition-pregame-latency-plan.md:147-159`).
- **D3 - The gate keeps its 1.5s cap.** `PRIME_GATE_TIMEOUT_MS`
  (`pivot-gate.ts:48`) is untouched. The gate is not one of the fired
  steps - it is part of the decide phase (its verdict decides whether
  intuition/recall fire), so a hung gate would otherwise hang the
  decision itself with nothing bounding it.
- **D4 - Concurrency shape.** Samskara bundle starts immediately
  after trigger evaluation (it has no trigger or gate dependency -
  unchanged from today). Intuition/recall start as soon as their
  composed triggers resolve: immediately on non-gate turns, after the
  gate settles on gate-eligible turns. The samskara-before-pipelines
  await (`priming.ts:787`) is removed from the start path; the splice
  at `priming.ts:959-1004` consumes the raced samskara result instead.
  Losers stay detached under the orchestrator's `waitUntil` via
  `racePipeline`'s unconditional loser registration
  (`priming.ts:1041-1045`) - for samskara that means no late persist
  (no `onLate`), but the registration itself still applies so a
  window-loser cannot surface an unhandled rejection.
- **D5 - Degradation contract unchanged.** A pipeline that loses the
  window resolves null and is handled exactly as a 5s-timeout loser
  is today: intuition gets the generic fallback pulse (D4a of the
  prior plan, splice-time else-branch at `priming.ts:991-1000`),
  recall injects nothing, samskara splices no think blocks. Two type
  mechanics make the samskara null safe: `racePipeline`'s generic
  loses its `extends IntuitionPayload | ContextRecallPayload` bound
  (`priming.ts:1017`) with `onLate` becoming optional, and the splice
  coalesces a lost window to the existing null shape
  (`samskaraThinks ?? { compound: null, fire: null }`) before the
  guards at `priming.ts:970`/`:976` - unguarded, a loser null would
  TypeError and fail the turn against the never-throws contract at
  `getStreamingResponse.ts:628`. Late persists still land via the
  `edgeWaitUntil` registrar with the round-guard for intuition/recall
  (`persistLatePayload`, `priming.ts:1049+`); samskara has no payload
  persistence - its fire's cohort recording is already detached
  inside `fireSamskaras`.
- **D6 - Out of scope** (recorded, not scheduled): the mood-fuse
  every-turn cadence (`evaluatePreRoundTrigger` in
  `_shared/priming-triggers.ts`), the perception model repoint
  (`AGENT_MODELS.intuitionPerception`), and lazy-loading the 1.4MB
  research-docs corpus. Each is a separate lever with its own QA
  burden.

## PLAN

1. `supabase/functions/venice/priming.ts`:
   - Rename `PRIME_PIPELINE_TIMEOUT_MS` to `PRIME_WINDOW_MS = 12000`
     and rewrite the constants comment block (`priming.ts:66-91`) for
     the shared-window shape: one deadline instant anchored at
     trigger-eval completion; the gate separately capped;
     `SAMSKARA_PRIMING_TIMEOUT_MS` re-scoped to the refinement probe
     (`priming.ts:617`) with its comment saying exactly that.
   - Rename the `pipelineTimeoutMs` opt on `ServerPrimingOpts`
     (`priming.ts:469`) and `ThinkChainOpts` (`priming.ts:657`) to
     `pregameWindowMs`; the pass-through default follows
     (`priming.ts:539`).
   - Generalize `racePipeline` (`priming.ts:1017-1047`): drop the
     `extends IntuitionPayload | ContextRecallPayload` bound, make
     `onLate` optional, and invoke it in the loser registration only
     when provided (`priming.ts:1041-1045`). The loser registration
     itself is unconditional - no hand-rolled races.
   - Delete the samskara setTimeout-race block
     (`priming.ts:786-796`); start the samskara bundle right after
     trigger evaluation alongside the gate, raced via `racePipeline`
     against the shared window with no `onLate`.
   - Start intuition/recall on their trigger resolution (unchanged
     gating, moved earlier on non-gate paths), each raced via
     `racePipeline` against the SAME deadline instant - the
     per-pipeline fresh-deadline semantics become
     remaining-window-from-t0.
   - Splice block (`priming.ts:959-1004`): coalesce the raced
     samskara result (`samskaraThinks ?? { compound: null, fire: null
     }`) before the existing guards; everything else keeps its shape.
   - Keep the `priming timeout` info log per pipeline loser so the
     drawer shows when the window bit; while generalizing, reword it
     so it is true for a samskara loser too (it has neither a cache
     nor a fallback pulse - "proceeding without its payload" shape).
   - Add `runPivotGate` to `ServerPrimingDeps` (imported directly at
     `priming.ts:41` and called inline today), so the orchestration
     suite can stub a gate turn; `DEFAULT_PRIMING_DEPS` carries the
     real one.
2. `supabase/functions/venice/priming/pivot-gate.ts`: refresh the
   comments that ride on the old coupling - the module comment at
   `:24-29` ("starts when the samskara fire starts, races the SAME
   ceiling... never waits longer than the samskara race") and the
   coupling note at `:43-47` (names `SAMSKARA_PRIMING_TIMEOUT_MS` and
   a "change the two together" rule). The gate cap is now
   independent. No behavior change.
3. `supabase/functions/tests/priming-orchestration.test.ts`:
   - Update the `pipelineTimeoutMs: 20` injection sites (`:411`,
     `:441`, `:473`, `:501`, `:542`) and the long-deadline site
     (`:566`, `pipelineTimeoutMs: 5000`) to the renamed seam.
   - Re-shape deadline tests to the shared-window semantics: one
     common instant (a pipeline started 1s late still dies at t0+12s,
     not t0+13s), samskara loser splices no think blocks and does not
     throw (cohort recording is internal to the real `fireSamskaras`
     and not assertable through the stubs), intuition/recall
     concurrency (a slow recall does not shorten intuition's budget).
   - ADD gate-turn coverage via the new `runPivotGate` dep seam (no
     such test exists today - the suite cannot currently reach a gate
     turn): stub the gate, verify intuition/recall start only after
     the gate settles and still die at the shared t0+12s instant, and
     pin the veto case (vetoed-stale cache injects, no double-splice).
   - Existing fallback-splice, late-persist, and round-guard cases
     survive on the renamed seam. The refinement probe's race is
     behavior-unchanged (constant survives).
4. Docs:
   - `docs/dev/intuition.md:85-97` + `:323`: latency notes - shared
     12s window, concurrency shape, gate cap retained.
   - `docs/dev/prompt-augmentation.md`: the failure-degradation
     section (`:157-185`) names both constants - rewrite for the
     shared window; the injector table row at `:70` names the
     samskara constant - update.
   - `docs/dev/samskara.md`: four stale claims about the 1500ms
     pregame race - `:55-57`, `:283-285`, `:1574`, `:1727` (the
     standard fire now races the 12s window; only the refinement
     probe keeps 1500ms).
   - `docs/dev/second-thoughts.md:236`: "under the same 1500ms race
     cap as the standard fire" - false after this change; only the
     probe keeps 1500ms.
   - `docs/qa/use-cases/priming-disconnect-survival.md:11` + `:79`
     and `docs/qa/use-cases/intuition-pipeline.md:45`: pin the 5s
     per-pipeline deadline by name - update to the shared window.
   - `docs/user/`: grep for "5 seconds"/"five seconds" pregame
     timing claims; current grep is empty, so this is a verification
     no-op unless implementation surfaces a hit.
   - Historical plan docs keep their old numbers (archival).

## RISKS

- **The window is a cap, not a target - but on active threads it is
  reachable every turn.** The mood trigger fires nearly every turn on
  active threads, so a slow-Venice day turns "up to 12s" into "often
  12s" of pregame wait. Today's cap was 6.5s. Accepted (Jeff's
  explicit call); the mood-fuse dial (D6) is the follow-up lever if
  it feels hot.
- **The samskara trade's most common extreme is a turn where no
  pipeline fires at all** (both debounced, fresh caches): today a
  hung compound read holds BEGIN at most 1.5s; under the shared
  window it can hold BEGIN up to 12s on a turn that needs no
  pipelines. Same accepted trade as slow-fire turns, stated
  separately because it is the case most likely to be met in
  practice.
- **Samskara slow-fire turns wait longer.** Named in D2; accepted.
- **Cold-start overhead stays outside the window** (platform boot,
  imports, route setup, cache read). The gate is INSIDE the window
  (D1 anchors at its start) and is separately capped (D3); a true
  cold start runs no gate at all (`gateEligible` requires a non-null
  cache, `priming.ts:719-728`). Bounding the platform share from
  inside the function is not possible; the corpus lazy-load lever
  (D6) would shrink it if it ever matters in prod.
- **Late-persist overlap widens.** Turn N's window loser can now stay
  detached across turn N+1's entire pregame, so late persists land
  more often one turn behind. The round-guard
  (`priming.ts:1070-1079`) and the admitted milliseconds-wide
  read-then-write self-heal (`:1050-1056`) already cover the
  mechanism; only its frequency rises.
- **Test injection semantics change** - the per-pipeline sites move
  to the shared instant; a mechanical but easy-to-half-do reshape.
  The new concurrency + gate-turn tests are the guard.

## VERIFICATION

- `mise run functions-test` + `functions-check` (Deno island) for the
  priming changes; full `mise run check` before commit (exit code
  read directly, un-piped).
- Local stack QA: warm thread, confirm all three checklist rows fire
  together on a non-gate turn, the card dismisses on BEGIN, and
  worst-case dismissal lands within the window plus pre-stage
  overhead; Logs drawer shows `priming timeout` lines per loser; the
  turn after a timeout injects the late payload.
- Gate-turn QA: force a round-fuse stale verdict and confirm the
  intuition/recall rows start only after the gate verdict (samskara
  starts first), and the window still bounds the stage.
- Refinement-turn QA: "Let me ..." button on a completed turn -
  confirm the doubt-keyed probe still bounds at 1.5s and splices as
  before.
