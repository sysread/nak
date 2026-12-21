# Chat: reasoning panel collapse + pills while streaming

## Covers

The live streaming reasoning panel's open/collapse behavior and its
header pills ([dev: chat](../../dev/chat.md), Gotchas - "The streaming
reasoning panel opens once, then yields"). Exercises
`reasoningShouldCollapse` / `reasoningElapsedPill` / `reasoningCharPill`
(`src/lib/ui/reasoning-panel.ts`), the `ExchangeSlot` reasoning fields
(`reasoningUserToggled` / `reasoningStartedAt` / `reasoningEndedAt`),
and the open/collapse + pill wiring in `Chat.svelte`. Also covers the
click-anywhere-to-collapse affordance on expanded panel bodies -
`clickShouldCollapse` (`src/lib/ui/collapse-click.ts`) - which is
shared between the reasoning block quote and the ActivityCard's
tool-call detail panels (`ActivityCard.svelte`), so steps 8-10
exercise both. The ActivityCard's body collapse is the card variant
`clickShouldCollapseCard` (same module): clicks inside the
self-collapsing reasoning disclosure collapse the disclosure's own
row, never the card.

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev user.
- A thread whose current model is reasoning-capable (the per-thread
  Reasoning picker is visible in the composer's slide-up column - it
  only shows on reasoning-capable tiers). Set reasoning effort to
  `medium` or `high` so traces are long enough to cross the collapse
  boundary.

## Steps

1. Send a prompt that forces a long chain-of-thought, e.g.
   "Think step by step in detail before answering: how many times does
   the digit 7 appear in the integers from 1 to 1000?"
2. Watch the reasoning panel from the first thinking token through to
   the answer.
3. Send a second, similar long-reasoning prompt. While the reasoning
   is still streaming AND the panel is open, click the "Reasoning"
   header once to collapse it. Keep watching as more thinking streams.
4. Send a third long-reasoning prompt. Let it auto-collapse on its
   own, then click the collapsed "Reasoning" header to expand it and
   keep watching through to the answer.
5. Send a prompt that elicits only a short thought (e.g. "Reply with
   just the word OK."), and watch the panel.
6. After any completed turn above, click the saved "Reasoning" header
   on the persisted bubble.
7. Note the pills on a completed turn's "Reasoning" header, send one
   more message in the thread, then switch to another thread and back.
   Finally, reload the page (or reopen the thread on another device).
8. Expand a persisted "Reasoning" panel and click once anywhere on
   the italic reasoning text itself (not the header). Re-expand it,
   then drag-select a few words of the reasoning and release the
   mouse over the panel.
9. During a live streaming turn with the panel open, click the
   reasoning text body to collapse it, and keep watching as more
   thinking streams.
10. Send a prompt that triggers a tool call (e.g. "What's the weather
    in Tokyo right now?" for `web_search`). Tap the round's collapsed
    summary line (the ActivityCard) to expand it, then expand the
    per-call row's detail panel, then: (a) click the "view: json"
    toggle; (b) click a link in the rendered result if one is
    present; (c) drag-select part of the result; (d) click once on
    plain text inside the detail panel.
11. On a reasoning-capable model, send a tool-call prompt again and
    watch the reasoning panel from the first thinking token through
    the round boundary (the model stops thinking and the tool call
    fires) and through the tool dispatch. Then repeat once, but click
    the panel closed mid-thought before the tool call fires.

## Expected

- (1-2) Panel slides open on the first thinking token. As the trace
  grows it auto-collapses mid-thought (at a sentence break, once it is
  clearly long); the collapsed "Reasoning" header shows two pills - an
  elapsed-ms timer counting up and a character count rising. When the
  answer begins the timer freezes at its final value and the answer
  renders below. The panel never flickers back open on its own.
- (3) After your click the panel STAYS collapsed - it does not snap
  back open as further thinking deltas arrive (the pre-fix bug). The
  pills keep ticking while thinking continues.
- (4) After your expand-click the panel STAYS open for the rest of
  the turn - the first-answer-delta auto-close does NOT fire, because
  your manual choice latched automation off. (A fresh send resets
  this - automation governs the next turn again.)
- (5) A short thought stays open the whole time (never crosses the
  collapse boundary) and closes only at the answer hand-off.
- (6) The persisted header expands the saved block-quote reasoning,
  with the elapsed-ms + char-count pills still showing (they carry over
  from the live bubble).
- (7) The pills stay on the completed turn's header across a follow-up
  send and a thread switch-and-back (the thread stays loaded). After a
  full page reload - or reopening the thread on another device - the
  header renders WITHOUT pills: the timing is in-memory only, never
  saved, same elision as the tool-duration pills.
- (8) The body click collapses the panel (cursor shows a pointer over
  the body). The drag-select does NOT collapse it - the selection
  survives and the panel stays open.
- (9) The mid-stream body click collapses the panel AND latches
  manual control, exactly like a header click: the panel does not
  snap back open as further thinking deltas arrive.
- (10) (a) the view toggle flips to raw JSON without collapsing the
  panel; (b) the link opens without collapsing the panel; (c) the
  drag-select leaves the panel open with the selection intact;
  (d) the plain-text click collapses the detail back to the per-call
  summary row.
- (11) At the round boundary the live panel closes and the round
  delivers as a COLLAPSED ActivityCard: one summary line (spinner
  while calls run, then the count phrase + duration pill; a round
  that thought leads the phrase with a `thought` entry). The
  round's reasoning is not lost - tapping the card's summary
  expands it, with the reasoning behind its own collapsed
  "Reasoning" row at the top of the body; one more tap opens the
  block-quote. Tapping a tool row expands THAT row without
  disturbing the reasoning row, and tapping the reasoning text
  collapses the row while the card stays open. Both the
  mid-thought-click repeat and the no-click run deliver collapsed:
  no automation re-opens the card after delivery. (Formerly the
  round-handoff pin delivered the tool card's panel OPEN - retired
  deliberately by the activity-card plan, accepted trade-off.)

## Cleanup

None - sends are normal turns; delete the test thread if desired.

## Results log

| Date | Env | Commit | Result | Notes |
| ---- | --- | ------ | ------ | ----- |
| 2026-06-28 | - | claude/reasoning-collapse-streaming-rlmdev | not executed | authored alongside the feature; cloud session has no browser - needs a manual run against a local stack for the baseline |
| 2026-08-03 | - | claude/message-card-collapse-29ho59 | not executed | steps 8-10 (body-click collapse on reasoning + tool-call panels) authored alongside the feature; cloud session has no browser - needs a manual local-stack run |
| 2026-10-13 | - | (working tree, tool-round handoff) | not executed | step 11 (tool-round open handoff - delivered card's panel opens at the round boundary) authored alongside the change; local CLI session, local-stack browser pass not run yet |
| 2026-10-13 | local dev stack, http://[::1]:5173, GLM 5.3 Flash | (working tree, tool-round handoff) | PASS with 1 fix | step 11 executed 5x live (Trondheim/Oslo/Lisbon/Stockholm/Bergen + Helsinki/Trondheim variants). Open handoff verified: tool card delivered panel-open with frozen pills, collapsed by the next round's first delta; user-collapse and auto-collapse-before-boundary both deliver collapsed; reasoning-less rounds deliver no panel; cold reopen renders all collapsed, no errors. First two runs exposed a real bug in the first cut: binding the map entry directly threw props_invalid_value when a tool round had no entry (undefined into a fallback bindable) - the reactive flush died and no further cards rendered. Fixed with the two-function bind form (get/set). No panels >1 open at a time at any sample. |
| 2026-12-16 | local stack, worktree Vite :5174, GLM 5.3 Flash | activity-card-build bfd17752 | P (10a, 10c-guard, 10d-guard, 11 delivered-half; 8 covered incidentally) | Activity-card prototype run (the round-handoff retirement changes step 11's expected - updated above). 10a: view:json flip works inside the expanded card without collapsing it. 10c-guard variant: drag-selection over the card's reasoning body left the card open. 10d-guard variant: plain click on the reasoning body collapsed the CARD (not just the row). 11 delivered-half: every tool round delivered as a COLLAPSED one-line ActivityCard (spinner + activity sentence + ticking ms pill while dispatching; ✓ + count phrase + frozen pill after); reasoning folded inside, one tap away; no automation re-opened it. Live-panel steps (1-5, 9) not re-run this pass - that wiring is untouched by the branch and the 2026-10-13 pass stands. Live summary captured on desktop only; mobile (390px) verified collapsed + expanded layouts by screenshot. |
| 2026-12-20 | local stack (worktree dev-start), Vite :5173, GLM 5.3 Flash | activity-card-ux 231d154e | P (10d-variant, 11 delivered-half, + report 0c217922 arms) | Activity-card UX change: tool round (web_search ×2 + memory_search, 205-char trace) delivered collapsed; summary reads "✓ thought, web_search ×2, memory_search" with the ms pill - thought entry leads, count elided at 1, ×2 on the repeat. Expand: "Reasoning" row collapsed BY DEFAULT (▸); tap opens the block-quote trace (▾); a body click collapses it back and closes the card (the tool-detail body-click contract, 10d-variant). Cold reload: same shapes with the pill dropped (timing not persisted). Light+soft, dark+soft, dark+terminal arms screenshotted, all legible. Live-summary half (spinner + ticking sentence) not re-driven - the live phrase path is untouched by the change and the 2026-12-16 row stands. |
| 2026-12-20 | local stack (worktree dev-start), Vite :5173, GLM 5.3 Flash | reasoning-tap-fix (see commit) | P (11 tap-sequence arms, live + settled) | Report 0c217922 reopen (tap flash on the combined card). Fix verified live on a fresh turn (round 0 thought 615 chars + web_search ×2 + memory_search): card delivered collapsed, expanded mid-turn; reasoning-row tap opens the block-quote; tapping the reasoning TEXT collapses the ROW with the CARD STAYING OPEN (the fix - previously this click also collapsed the card, racing the row state and reading as a flash with nothing expanding); tool-row tap expands THAT row without disturbing the reasoning; a plain body click still collapses the card. MutationObserver caught a single block-quote MOUNT and no unmount pair - no flash at any step. Same sequence re-verified on the settled card; unit coverage in tests/collapse-click.test.ts pins the disclosure exemption (reasoning button / reasoning body / tool row / plain body / drag-selection). Theme arms not re-run - the tap flow is theme-independent and the 2026-12-20 pass covered them. Stack stopped, ports verified free. |
