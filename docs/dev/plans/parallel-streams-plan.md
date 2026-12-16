# Parallel Streams Plan

Status: PROPOSED - refinement CONSENSUS reached (R1 blocked with the
root cause pinned; R2 passed with should-fixes incorporated). Ready
for Jeff's open-question answers + implementation go-ahead.

Read [`../exchange.md`](../exchange.md) first; this plan assumes its
vocabulary (`ExchangeSlot`, `ExchangeStore`, the per-thread claim,
`activeSlot`). The turn-pending gate it references lives in
[`../chat.md`](../chat.md).

## SYNOPSIS

Three asks from one observed bug. (1) A send in a NEW conversation B
while conversation A streams swallows B's message (and, per Jeff's
report, cancels A's response - not yet reproduced). Root-cause and
fix. (2) Make concurrent per-thread exchanges the confirmed, intended
behavior - rate-limit risk accepted by the user, not guarded against.
(3) A spinner replaces the `...` menu label on thread-list rows whose
thread is currently getting a response; clicking it still opens the
menu.

## FEASIBILITY (verified)

The question: can two turns actually run in parallel when the
completion runs in an edge function? Yes, on both sides of the wire.
Verified live 2026-12-16 (local stack, dev-start function logs):

- **Server side serializes nothing per user.** Each `POST /stream`
  starts its own orchestrator under its own `waitUntil`
  ([`../architecture.md`](../architecture.md) "Background-job model"),
  with its own per-row claim (`threads.response_holder_id`, acquired
  in `runExchange` entry), its own heartbeat stamp
  (`threads.stream_heartbeat_at`, 15s interval,
  `getStreamingResponse.ts:187`), and its own per-thread Broadcast
  channel (`streamChannelName(threadId)`). Two turns tested on two
  threads ran to independent `terminalKind=completed` commits; a
  second turn started while the first was mid-stream also ran.
- **Venice tolerates concurrent streams.** Plain HTTP; the ceiling is
  the account's rate limit. 429 handling already exists per turn
  (`slot.rateLimitWaitUntil`). Jeff accepts the double-rate risk as a
  user decision; nothing in the client should prevent it.
- **Client side already removed global serialization.** `send()`'s
  guard is per-thread (`existingSlot?.sending`,
  `Chat.svelte:3968-3971`) plus a screen-level `sendSetupInFlight`
  that only covers the draft-materialization window. The exchange
  docs' "Per-thread send guard semantics" states the intent: both
  exchanges run against their own slots
  ([`../exchange.md`](../exchange.md)).

So "parallel streams" is the existing architecture at the transport
and state layer - but the UI's send path blocks it deterministically
today (next section). Asks 1 and 2 of the synopsis are ONE fix: the
swallow IS the thing standing between the user and parallel sends.

## THE BUG: send in B while A streams

**Root cause (pinned by R1 review, verified against the code):**
`sendSetupInFlight` is held for the ENTIRE exchange, not just the
setup window. Assignments: declared `Chat.svelte:1120`, set true at
`:3973`, set false ONLY in the `finally` at `:4133` - and
`await runExchange(...)` at `:4109` sits inside that try. (Compare
`claimedSlot = null` at `:4108`, which DOES hand off at the
runExchange boundary, with a comment saying runExchange owns that
flag from there - the setup flag never got the same handoff.) So
while ANY exchange runs, every `send()` for every OTHER thread -
draft or real, keyboard, button, or quick-send - silently returns at
the `if (sendSetupInFlight) return;` guard (`:3972`).

This statically explains all three repro observations: composer keeps
its text, no createThread, no user row, no `[chat-loop] venice request
wire` line. It also explains why A never cancels: `send()` returns
before touching A's slot. (The working repro-2 send happened while A's
turn was parked on ask_user - exchange ended, flag released -
consistent.) The comment at `:3956-3961` and exchange.md's
"Per-thread send guard semantics" describe the INTENDED brief-window
semantics; the flag's actual lifecycle predates the per-thread
refactor and never shrank back. The doc leaned on the comment instead
of the code - this plan initially did the same.

**"A's response cancelled" is probably a misobservation** - the
swallow provably cannot cancel A (the return precedes any abort path).
To be confirmed with Jeff's exact repro steps (was A showing streaming
text or the ask_user question card? keyboard or button?), but no
mechanism for it survives review.

### Milestone 1: fix the flag handoff

- Release `sendSetupInFlight` at the runExchange handoff
  (`Chat.svelte:4108`), alongside `claimedSlot = null` - the same
  boundary where the slot's sending flag changes owner. The guard's
  purpose is unchanged: block a second click DURING the
  materialization await (two sends racing one draft's createThread
  would mint two threads - the hazard the comment at `:3956-3961`
  spells out). Once `runExchange` is on the stack, the per-thread
  guard (`existingSlot?.sending`, `:3967-3971`) owns same-thread
  dedup: a second send to the same thread hits `slot.sending ===
  true`; a second send to the same DRAFT post-materialize finds
  the real thread (activeThreadId re-pointed inside
  `materializeIfDraft`, `Chat.svelte:2769-2773`; call site
  `:3994-3997`) and is caught by the per-thread guard. Two DIFFERENT
  drafts materializing concurrently remain serialized only while
  their awaits overlap - narrow, intended, and documented in
  milestone 3.
- Add a debug log (source `chat`) to every early return in `send()`
  (per-thread guard, setup flag, payload null) and to both branches
  of the `onKeydown` routing (`:6290-6297`), naming the thread and
  the guard's inputs. All three are silent today; the repro-1
  investigation burned an hour on that silence.
- Regression test: the flag lifecycle is screen-glue, so the testable
  part is the extracted GUARD DECISION. Extract the send-entry guard
  (per-thread + setup-flight inputs -> allow/block) into `src/lib/ui/`
  per [`../frontend-organization.md`](../frontend-organization.md);
  pin: foreign-thread send during an exchange -> allowed;
  same-thread send during its own exchange -> blocked; same-draft
  second click during materialization -> blocked. The drain path's
  independence (S2 below) gets its own test.

### Milestone 2: spinner-as-label on thread rows

For a thread row whose thread is getting a response, the `...`
"Thread actions" button (`Chat.svelte:7615-7622`) renders a spinner
in place of the glyph. Clicking still opens the actions menu
(`toggleRowMenu(t.id)` unchanged).

Signal: a thread is "getting a response" when EITHER this device's
slot is sending (`exchangeStore.peek(t.id)?.sending`) OR the server
says the turn is in flight - `streamLikelyInFlight(t.stream_heartbeat_at, now)`
(`src/lib/ui/stream-inflight.ts:36`, `STALE_HEARTBEAT_MS = 60_000`
at `:27`) OR a live foreign claim on the row. The server half is what
makes the spinner honest for turns produced on ANOTHER device: the
thread-list rows carry the fields - initial fetches map every thread
through `coerceThread` (`src/lib/supabase/types/chat.ts:561-575`),
while realtime UPDATE patches arrive raw but carry the full row
natively (postgres_changes delivers all columns; `rebucketThread`
merges the payload as-is) - and the 15s heartbeat
beat (`getStreamingResponse.ts:187`, armed `:441-457`) produces row
UPDATE events that re-run the derivation.

**Staleness tick wiring (the background-row hole):** the existing
`claimNowTick` (`Chat.svelte:3098-3113`) arms only off
`currentThread`, so a HARD-KILLED background turn (no terminal event)
would leave its row's spinner stuck until the user visits the thread.
The tick's arming condition widens: it re-arms while ANY thread row
the list renders carries a non-null `stream_heartbeat_at` (or a
sending slot), not just the active thread. The predicate takes `now`
as an argument so the tick is the only clock. (Any-device scope is
decided - see DECISIONS; this section implements it.)

The pure predicate (`rowShowsSpinner(slotSending, heartbeatAt, now, ...)`)
lives in `src/lib/ui/` with a vitest. The spinner style: the existing
`.spinner` rule is scoped to `.subconscious-status` (`styles.css:4655`),
so extract it to a shared class (or a component-local duplicate if
extraction reaches across files awkwardly) - the markup reuses one
spinner visual.

### Milestone 3: QA use case + docs

- New `docs/qa/use-cases/chat-parallel-streams.md`. The matrix, each
  step executed with A streaming: send in B via keyboard chord, via
  the Send button, and via quick-send (all three route through
  `send()` and all three are swallowed today); both threads' turns
  stream and commit independently; both rows' spinners behave; A's
  queued-message drain still fires at A's settled tail WHILE B
  streams (regression S2); the rate-limit note (two turns = double
  request rate; a 429 on either turn shows its own wait bubble).
- Update [`../exchange.md`](../exchange.md): parallel exchanges are
  the verified default AND the send-path reality after the fix; the
  `sendSetupInFlight` handoff semantics (the flag covers ONLY the
  setup window - createThread / materialize / the pre-exchange
  persists - ending at the runExchange handoff; two overlapping
  draft-materialize awaits still serialize there - intended, narrow);
  [`../chat.md`](../chat.md) gotchas (the swallowed-send signature:
  composer keeps text, nothing logs); and `docs/user/` for the
  spinner's meaning.
- Scope note for the future reader: entries that BYPASS `send()`
  (rate-limit retry `:5487`, guard-exhausted retry `:5512`, the
  arbiter's `retryCompletion` `:5860+`, and the edit / regenerate /
  refinement runExchange calls) never touched the setup flag and are
  unaffected by the bug and the fix.
- Test coverage lands BEFORE each code change (per repo rule), and
  the full gate (`mise run check`) runs before every commit.

## DECISIONS

- **Spinner scope: any device with a live turn.** Decided by Jeff
  2026-12-16. "Live" is the existing heartbeat-freshness definition:
  a `stream_heartbeat_at` stamp under the 60s staleness window
  (`streamLikelyInFlight`, `src/lib/ui/stream-inflight.ts:27`) or a
  live claim on the row - the same liveness the chat view's
  "Responding on another device" bubble already uses. The widened
  staleness tick (milestone 2) is what retires the spinner when a
  turn dies without an event.
- **Parallel streams are the intended behavior.** No cross-thread
  serialization, no rate-limit guard rail. Rate limiting is the
  user's own risk, signalled by the existing per-turn 429 bubble.
- **The `...` menu survives the spinner.** The spinner REPLACES the
  label but not the affordance - clicking a responding thread's
  spinner opens the same actions menu.
- **Ask_user suspension is not "getting a response".** A turn parked
  on an ask_user question is waiting for the USER, not producing;
  its row shows the normal `...`, not a spinner. (A turn parked on
  ask_user holds no claim/heartbeat - the function clears the
  heartbeat in the shared finally for every terminal kind
  (`getStreamingResponse.ts:1843-1852`), and the claim releases
  client-side in runExchange's finally - so the server half of the
  signal agrees.)
- **The setup flag's whole-exchange hold is a refactor fossil, not a
  policy.** Releasing it at the runExchange handoff restores the
  documented brief-window semantics without touching the
  double-materialization protection (see milestone 1).

## OPEN QUESTIONS FOR JEFF

1. "A's response cancelled": with the swallow pinned, the mechanism
   cannot cancel A. When you saw it, was A showing streaming text or
   the ask_user question card, and did you send via keyboard chord or
   button? If A's transcript actually showed a COMPLETED response, the
   cancellation half of the report was a misread and the plan closes
   it. (Non-blocking - the fix proceeds either way; this only decides
   whether the plan records a second bug.)
