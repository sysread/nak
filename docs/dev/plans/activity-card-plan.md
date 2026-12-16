# Activity Card Plan (collapsed tool + reasoning wrapper)

Status: PROTOTYPE BUILT 2026-12-16 on branch `activity-card-build`
(worktree `activity-card`); QA rows in
`docs/qa/use-cases/chat-reasoning-collapse.md` and
`docs/qa/use-cases/chat-streaming-turn.md`. Refinement: two
review rounds, both audits PASS. Awaiting Jeff's hands-on verdict
before the branch merges; the plan text below is the as-proposed
record.

Read [`../chat.md`](../chat.md) and
[`../frontend-organization.md`](../frontend-organization.md) first;
this plan assumes their vocabulary (tool-group blocks, the
streaming/delivered split, the UI-primitives rule).

## SYNOPSIS

Collapse each tool round's machinery - reasoning trace plus tool
rows - behind ONE compact summary line, the way opencode collapses
its tool parts behind `22 commands, 15 thoughts, 1 read, 4 tools`.
Collapsed by default, expandable in place, live while streaming.
The final answer text is untouched.

## PURPOSE

A tool-heavy turn currently spends vertical space on chrome instead
of content. One tool round renders a ReasoningPanel header, a
"Tools:" heading, and one row per call (activity sentence + status
glyph + name + pill + chevron each). On a phone, a five-call round
plus its reasoning pushes the answer below the fold, and a
multi-round turn repeats that per round. The user asked for the
opencode pattern: one quiet line that says what happened, expanding
only on demand. Mobile is the motivating case; desktop gets the
same shape for consistency.

## Decisions (resolved scope)

- **Group per round, not per turn.** A turn is N assistant rows
  (rounds); each tool-group block already maps to one round with its
  own reasoning and calls. Turn-level grouping would need a new
  grouping pass over consecutive blocks, would hide the round
  structure, and would orphan per-round reasoning. Round-level gives
  one short line per round - already the big win.
- **Delivered cards render collapsed, always.** The streamed "watch
  it think" theater stays (see Streaming, below); the delivered card
  never auto-expands.
- **Reasoning folds into the card.** For tool rounds the
  ReasoningPanel header goes away; the round's reasoning renders as
  a section inside the expanded card. Terminal rows (plain answers)
  keep the existing ReasoningPanel - unchanged.
- **No summary of reasoning in the collapsed line.** Reasoning
  duration and char pills are not persisted, so a history render
  could not show them; the line stays about tools.
- **Prototype carries no feature flag.** The worktree exists to feel
  the behavior; if it flops the branch dies.

## State and transition matrix

One ActivityCard instance per delivered tool-group block. States
(exactly one active at a time):

| State | When | Summary line shows |
| --- | --- | --- |
| `live` | Any call on the round is pending (`statusFor` -> pending, `sending` true) | Spinner glyph + current activity sentence (falls back to tool name when the call has no `activity` key) + running duration pill |
| `done-ok` | No call pending, no call errored, timings exist | ✓ + count phrase + total duration pill |
| `done-ok-cold` | No call pending, no call errored, no timings (history render, or timings lost on navigation) | ✓ + count phrase, no pill |
| `done-error` | No call pending, and at least one call errored or orphaned (no result + `sending` false) | ✗ + count phrase + `N failed` when N > 0 + duration pill when timings exist (same rule as done-ok) |
| `open` | User has tapped the summary; orthogonal overlay on any state above | Chevron rotated; body shows reasoning section (when the row has reasoning) + per-call rows |

State precedence (the "exactly one active at a time" rule): pending
beats error beats ok. A round with one failed call and one in-flight
call is `live`, not `done-error` - the spinner wins until nothing is
pending. "Current activity sentence" under parallel dispatch (the
function-side round runs calls concurrently): the activity of the
FIRST still-pending call in call order. This reads as a queue
draining in order instead of flickering with each parallel start,
and it is stable between completions.

Transitions:

| From | To | Trigger | Precedence note |
| --- | --- | --- | --- |
| `live` | `done-ok` / `done-ok-cold` / `done-error` | Last call's `onToolDone`/`onToolError` lands, or `sending` flips false with a missing result (orphan rule) | Automatic; runs even while `open` - the summary refreshes under the user |
| `done-error` | `done-ok` / `done-ok-cold` | A late result lands via realtime after an orphan/error classification - server-side dispatch outlives a Stop, and the persisted result arrives on the messages channel after the user watched the card go red (`tool-calls.ts` orphan rule exists so a stopped-but-successful tool does not stay red) | Automatic and reactive; the card re-renders from the store like any automatic transition |
| any collapsed | `open` | User taps summary row | Sticky; no automation ever closes it post-delivery |
| `open` | any collapsed | User taps summary row, or clicks the expanded body (`clickShouldCollapse` guard skips drag-select and links) | Sticky both directions |
| (none) | `open` | Removed | The old round-handoff auto-open (`reasoningOpenById` pin) is retired; delivered cards start collapsed |

There is no `live` state for an ActivityCard whose round has zero
calls - block construction guarantees at least one visible call
per tool-group block (`message-blocks.ts` ~203-216: the narrowed
row's visible, non-hidden call list is non-empty or no tool-group
block is emitted). The streaming THINKING phase (before the round's
row persists) renders in the live streaming bubble, not the
ActivityCard, and is out of the matrix.

Terminology in this plan: "ActivityCard" is the component this plan
adds; "bubble" is the `.msg.assistant` wrapper around it.

## DESCRIPTION

### How a tool round renders today

Delivered (persisted row, `Chat.svelte` tool-group branch ~8471):
`.msg.assistant` bubble wrapping `AssistantBody` (ReasoningPanel,
markdown, action bar) with `<ToolCalls>` slotted between body and
actions. `ToolCalls.svelte` renders a "Tools:" heading and one
expandable row per call: activity sentence on its own line, then
status glyph + name + duration pill + chevron. Row details
(arguments/result markdown) open per call.

Streaming (`Chat.svelte` ~8888): one live `.msg.assistant` card -
ReasoningPanel bound to `streamingReasoningOpen` (open on first
reasoning delta, closed 600 ms after the first text delta or on
`reasoningShouldCollapse`), streaming markdown, subconscious
checklist, rate-limit row. Tool execution surfaces in the DELIVERED
tool-group bubble, because the round's assistant row persists before
dispatch; `slot.toolTimings` drives live pills via
`onToolStart/onToolDone/onToolError`.

Round handoff: `reasoningSurvivesRoundHandoff`
(`src/lib/ui/reasoning-panel.ts:109`) pins the delivered panel open
via `reasoningOpenById` when the user was mid-read at the boundary
(`Chat.svelte:4985`, consumed at ~8486).

### The change

One component owns "the machinery of a round":

1. **Summary line (new, collapsed state).** A full-width button:
   status glyph (aggregate of per-call `statusFor`: any pending ->
   spinner, any error -> ✗, else ✓), a count phrase, total duration
   pill when timings exist, chevron.
   - Live: the CURRENT activity sentence replaces the count
     ("Searching your memories for notes about the dishwasher"),
     advancing to the next still-pending call as each completes
     (see the matrix's precedence rule), with the running duration
     pill. This is the "collapsed but alive" opencode feel.
   - Done, 2-3 distinct tool names: list them
     (`memory_search ×2, wiki_search`). More than 3 distinct names:
     `4 tools`. Exactly one call: its tool name. Pluralization and
     the threshold live in a pure builder.
   - Any failed call appends `1 failed`.
2. **Expanded body (existing pieces, regrouped).** The round's
   reasoning as a blockquote section (reuse the ReasoningPanel body
   treatment, no second header), then the existing per-call rows
   with their detail panels, minus the "Tools:" heading. The
   expanded body keeps click-to-collapse with
   `clickShouldCollapse`.
3. **Placement.** Same slot as today's `<ToolCalls>`: after the
   round's markdown, before the action bar. AssistantBody's
   ReasoningPanel is suppressed for tool rounds by passing
   `reasoning={null}` - no new prop.

#### Streaming

- The thinking phase keeps today's live ReasoningPanel (open on
  first delta, the 600 ms close, sticky user toggle) - unchanged.
- The tool phase shows the delivered ActivityCard's live summary
  sentence + spinner (steps 1 above). Users who want the row-level
  view tap the card open mid-stream; rows update live as they
  already do.
- Handoff simplification, AND a user-visible behavior change: with
  delivered ActivityCards always collapsed, `reasoningSurvivesRoundHandoff`,
  `reasoningOpenById`, and `collapseDeliveredReasoning` lose their
  consumer in the tool-group path and are retired (dead-code
  hygiene; knip confirms). The retirement also removes the
  round-boundary pin that today lets a user mid-read of the live
  reasoning panel keep reading it on the delivered card
  (`docs/dev/chat.md` gotcha ~1085 records the vanish-bug that pin
  fixed). Under this plan that reading is interrupted at the
  boundary - the reasoning is one tap away inside the collapsed
  card, never lost. Accepted trade-off, recorded in RISKS and
  exercised as QA journey (f). The live panel's own automation
  stays.

#### Desktop vs mobile

Same component and states; only CSS differs.

- Mobile: the summary row is a >=40 px tap target; the count phrase
  and pills wrap as one unit to a second line (the
  `.reasoning-pills` grouping pattern); activity sentences wrap
  freely on their own line (the existing `.tool-activity` pattern).
  Expanded rows inherit today's narrow-viewport behavior.
- Desktop: hover lift on the summary row (the
  `.reasoning-header:hover` treatment); no other divergence. No
  hover-reveal content - touch cannot hover, and divergent affordances
  cost more than they return.

### Files

- `src/lib/ui/activity-summary.ts` (new, pure): aggregate status,
  count phrase, distinct-name listing with the 3-name threshold,
  failed count, duration aggregation from `CallTiming`.
- `src/lib/ui/tool-calls.ts`: unchanged helpers
  (`statusFor`, `durationPill`, `activityFor`, formatters).
- `src/components/ToolCalls.svelte` ->
  `src/components/ActivityCard.svelte` (renamed + reshaped): summary
  header wrapping the existing rows; optional reasoning section;
  expanded state is internal to the component (no bindable open
  prop - no caller has a reason to pin it).
- `src/screens/Chat.svelte`: tool-group branch swaps ToolCalls for
  ActivityCard and passes `reasoning={null}` to AssistantBody;
  retires the handoff pin for tool rounds. The retirement is four
  named edits: remove the `bind:reasoningOpen={...}` two-function
  form at ~8486 (compile error if left dangling), remove the
  `reasoningOpenById` map and its `collapseDeliveredReasoning`
  helper, remove the `reasoningSurvivesRoundHandoff` call
  (~4985), and remove the now-dead `reasoningPillsById` writes
  (~4968-4975) AND reads (~8490-8491) for TOOL rounds only -
  terminal rows still consume theirs in the plain-assistant
  branch. AssistantBody's `reasoningOpen = $bindable(false)` prop
  survives harmlessly (the plain branch never binds it; unbound
  callers default collapsed). Streaming branch unchanged except
  nothing new (live tool phase renders through the delivered card
  as today).
- `src/styles.css`: summary-row styles next to the `.tool-*` block
  (~4272); mobile rules join the phone media queries (seven exist;
  the summary rules go where the other `.tool-*` narrow-viewport
  rules live).
- Comment sweep in the same PR (rename fossils):
  `src/lib/exchange/exchange-slot.svelte.ts` "read by the ToolCalls
  component", the persist-before-dispatch comment in
  `getStreamingResponse.ts`, `src/lib/tools/index.ts` ToolCalls
  mention, `AssistantBody.svelte` header comment AND its `children`
  prop comment, `src/lib/collapse-click.ts` header, the
  `src/lib/ui/tool-calls.ts` header comment, the
  `slot.toolTimings` doc block in `Chat.svelte` (~1330-1337), and
  the `.tool-call-row` neighborhood comment in `src/styles.css`
  (~4423). Chat.md's "tool card" / "tool-group card" phrases
  describe the delivered card and get the new name where they
  would otherwise read as two components.
- Tests: `tests/activity-summary.test.ts` (new); update
  `tests/tool-calls.test.ts` for the reshaped component's helpers.
- Docs: `docs/dev/chat.md` (delivered/streamed card sections + the
  tool-round handoff gotcha), `docs/dev/components.md`,
  `docs/user/chat.md` (what the user sees),
  `docs/qa/use-cases/chat-streaming-turn.md` (execute + append rows).

## MILESTONES

1. `activity-summary.ts` + tests. Red first: aggregate status,
   phrase shapes (1 call / few names / many / failed), duration
   aggregation, live-vs-done inputs.
2. ActivityCard component + Chat.svelte swap + handoff retirement.
   Gate green; knip clean (renames leave no stragglers).
3. Styles, mobile pass.
4. Docs + QA use-case execution in the worktree dev stack. The QA
   pass walks the matrix's journeys, including (f): a user mid-read
   of the live reasoning panel when the round delivers - the panel
   closes, the delivered ActivityCard is collapsed, reasoning is
   one tap away.

## VALIDATION

- `mise run check` green (exit code read unpiped).
- Worktree dev stack, phone viewport + desktop: single-call round,
  multi-call round, multi-round turn, failed call, orphaned round
  (killed stream), reasoning-heavy round, expand/collapse stickiness,
  copy-drag on expanded body, ask_user + generated-image rounds
  unaffected.
- Results appended to the QA use case per run.

## RISKS / NOTES

- The handoff retirement deletes the function its test pins:
  `reasoningSurvivesRoundHandoff`'s describe block in
  reasoning-panel.test.ts has nothing left to pin and is deleted
  WITH the function, not updated. There is no component-mount test
  harness to pin "delivered collapsed" in vitest instead; that
  behavior is validated by the QA use case (journey f and the
  collapse/tap walks).
- **Mid-read snap-shut at the round boundary (accepted trade-off).**
  Today a user reading the live reasoning panel keeps reading it on
  the delivered card (the pin). Under this plan the panel closes at
  the boundary and the ActivityCard arrives collapsed. The reasoning
  is never lost - it is one tap away inside the card - but the
  reading flow is interrupted. This deliberately reverses a fix with
  a documented bug history (`docs/dev/chat.md` ~1085); if the
  worktree shows the interruption reads as a bug rather than a
  tuck-away, the cheap fallback is reusing the pin to deliver the
  ActivityCard `open` when the user was mid-read.
- Losing the always-visible per-row list during execution trades
  glanceability for calm; the live activity sentence is the
  compensation. If it reads as too quiet in the worktree, the cheap
  fallback is listing rows for rounds of 2 or fewer calls.
- The done-error -> done-ok late-result flip (realtime result after
  an orphan classification) can surprise a user who read the red
  state as final; it is the same reactivity the per-row cards
  already exhibit, and the matrix documents it. Two pre-existing
  asymmetries the aggregate inherits, both per-row behavior today:
  a late `onToolError` can flip done-ok -> done-error, and rounds
  deferred by the 10-call parallel cap (>10 calls) persist
  error-shaped results, so such a card reads done-ok in-session but
  done-error-cold after reload.
