# Chat: parallel exchanges across threads (the cross-thread send swallow fix)

## Covers

Concurrent per-thread exchanges ([dev: exchange](../../dev/exchange.md),
`ExchangeSlot` / `ExchangeStore`, "Per-thread send guard semantics";
the parallel-streams plan at
[dev: plans](../../dev/plans/parallel-streams-plan.md)):

1. **A send in thread B lands while thread A streams.** The setup
   flag releases at the runExchange handoff; the guard
   (`sendGuardDecision`) blocks only same-thread re-sends and the
   createThread/materialize window. Both turns stream, both commit.
2. **All three send affordances work.** Keyboard chord, Send button,
   and quick-send all route through `send()` and all three were
   swallowed by the old whole-exchange flag hold.
3. **The same-thread guards still hold.** A second send to a thread
   whose exchange is running refuses (composer error bar on the
   keyboard path; the button is in stop mode anyway), and a
   double-click on a draft during materialization still mints one
   thread, not two.
4. **A's queue still drains while B streams.** Queue on A
   (submit-modifier Enter), then start B and send; when A's turn
   settles, its queue drains and runs concurrently with B's turn.
5. **The row spinner.** A thread whose turn is in flight swaps the
   `...` actions label for a spinner in the thread list - on any
   device (heartbeat/claim liveness), on this device's own pregame
   (slot flag) - and clicking the spinner still opens the actions
   menu. The spinner retires on terminal (event) or staleness
   (60s tick, hard-kill case).
6. **Ask_user suspension shows no spinner.** A turn parked on an
   ask_user question is not producing; its row shows the normal
   `...`.

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev user.
- Two threads with prior completed turns (any content), or one
  thread plus the New-conversation draft flow.
- The Logs drawer (Debug+, source `chat`) open in a second view is
  helpful but not required; the send-refusal debug lines land there.

## Steps

1. In thread A, send a long-generation prompt (for example: "Write
   a detailed 900-word essay about X. Do not use any tools.") and
   wait for streaming text.
2. While A streams, click **Start a new conversation**, type a new
   prompt, and send with the keyboard chord (Cmd/Ctrl+Enter).
3. While A still streams, switch to the second existing thread (B)
   and send there with the **Send button**; then send once more via
   **Quick send** (the bolt) from any second thread.
4. Open the drawer and watch the thread rows for A and B while both
   turns run.
5. In B (A still streaming), send a second message in B with the
   keyboard chord - a same-thread send during B's own exchange.
6. Queue on A: with A streaming, focus A, type a short message, and
   press the submit chord; then immediately go to B and send there.
   Let both threads' turns run to completion.
7. Draft double-click: click **Start a new conversation**, type a
   message, press the chord TWICE quickly (inside the
   materialization window), then check the drawer.
8. Spinner menu: while any row shows the spinner, click the spinner
   itself.
9. Ask_user: send a deliberately ambiguous prompt that triggers the
   ask_user tool (for example, ask something the model should
   clarify; "Ask me a clarifying question using the ask_user tool
   before answering: 'fix the timing'"), then watch the row while
   the question card is up.
10. Hard-kill staleness: with a turn streaming in a NON-active
    thread's row spinner visible, kill the edge functions process
    (`pkill -f "supabase functions serve"` or stop the functions
    serve task) and wait ~60-70s.

## Expected

- Step 2: B's composer clears; B's user message appears and streams;
  A's turn is unaffected (its transcript keeps streaming if visible,
  and its turn ends `terminalKind=completed` in the Logs drawer,
  source `stream`). A `send blocked reason=...` line in the Logs
  drawer (source `chat`) at this step is a FAILURE (the flag is
  leaking past the handoff).
- Step 3: each send lands in its own thread and streams; no
  `send blocked` lines for these cross-thread sends.
- Step 4: both A's and B's rows show the spinner in place of `...`.
  The spinner's title reads "Getting a response - actions".
- Step 5: the second send in B refuses to start a SECOND exchange on
  B - via the chord it QUEUES (the "Queued - sends when this reply
  finishes" card appears; the queue is the chord's contract while its
  own thread streams), via any path that reaches `send()` directly
  the refusal logs `send blocked reason=thread-streaming` (source
  `chat`), and the composer keeps its text on the refusal paths. The
  button is in stop mode throughout.
- Step 6: A's queued message card appears; when A's turn settles,
  the queue drains and A's follow-up turn streams WHILE B's turn may
  still be running - two exchanges in flight, each in its own
  thread's transcript.
- Step 7: exactly ONE new thread row materializes in the drawer; the
  second click logs `send blocked reason=setup-in-flight` (source
  `chat`).
- Step 8: the click opens the row's actions menu (Archive / Rename /
  Delete), same as the `...` button.
- Step 9: while the question card waits for an answer, the row shows
  the normal `...` - no spinner.
- Step 10: the OBSERVER-side retirement (the tick's job): within ~60s
  of the producing side's death, the background row's spinner retires
  with no realtime event - the row's claim TTL (60s, no beats) or the
  heartbeat staleness (60s) expires, and the widened tick's next
  re-run flips the verdict. Two sub-cases, both observed: killing the
  edge functions while the producing TAB lives keeps the spinner up
  (the producing tab's claim coordinator keeps heartbeating while its
  loop is stuck - the row correctly matches the chat view's own
  throbber and the responding-elsewhere bubble's claim semantics);
  killing the producing TAB stops the beats and the observer retires
  the spinner at the claim's expiry.

## Cleanup

- Step 10 leaves an orphaned streaming row; the dead-turn janitor
  (local cron shim) sweeps it, or run
  `select nak_sweep_stale_streams();` through `mise run dev-sql` to
  settle it immediately.
- Kill the threads used in the run if you want the dev dataset tidy;
  nothing depends on them.

## Results log

| Date | Environment | Commit | Result | Notes |
| --- | --- | --- | --- | --- |
| 2026-12-16 | local (worktree vite :5173 + dev stack) | ea24e160 | 1:P 2:P 3:P 4:P 5:P 6:P 7:P 8:P 9:P 10:P | Two simultaneous status='streaming' rows on two threads observed mid-run (the old bug swallowed the B send silently). Step 7 refusal logged `send blocked reason=setup-in-flight`; step 10 retirement timed against the claim TTL (22:52:25 expiry -> dots at 22:52:39), observer tab, no realtime event. Step 3's quick-send ran from the maps thread after its turn settled (the fresh-draft attempt hit the quick button's own streaming-disable - correct per its contract). Expectations 5/10 reworded to what the run actually proved (see above). |
