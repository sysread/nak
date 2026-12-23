# Plan: one tool card per user-turn stretch of tool work

Report 3e0d7919: a turn with several completion rounds renders one
tool card PER ROUND. The design intent: one tool card per user-turn
stretch of tool work - all consecutive tool-call rounds between the
user message and the final assistant response fold into ONE card.

## Current shape

`buildMessageBlocks` (src/lib/ui/message-blocks.ts) emits one
`tool-group` block per assistant row that has visible tool_calls -
i.e. per completion round. Five rounds render five cards. Sibling
blocks (generated-image, rename, ask-user) anchor to a single
assistant id and emit immediately after their round's card.

Chat.svelte renders each tool-group via AssistantBody (the round's
prose, citations, second thoughts, usage ring, regenerate affordance)
plus ActivityCard (collapsed summary, reasoning disclosure, per-call
rows). ActivityCard's inputs (`calls`, `resultsByCallId`, `timings`,
`sending`) are already generic over an arbitrary call list, and
`buildActivitySummary` / `totalPill` compute counts and a
first-start-to-last-end duration over whatever list they get - so the
summary and duration aggregation across merged rounds comes free by
passing concatenated calls.

## Merge criteria

A *stretch* is a maximal run of assistant tool-call rounds in which
every row between consecutive rounds is invisible to the user. Rows
that are invisible (do not split): `tool` result rows, recovery rows
(`isRecoveryMessage`), draft rows, and an assistant row whose
tool_calls are ALL hidden (`update_title` / `ask_user`) with no
content. Rows that are visible (split): a `user` row, an assistant
row without tool_calls (the terminal prose - the stretch's normal
terminator), and an all-hidden assistant row WITH body text (it
demotes to a visible plain block today).

Mid-turn rounds always carry tool_calls (the loop only continues on a
tool call), so "visible assistant text between rounds" reduces to:
the terminal plain assistant row, a demoted all-hidden round with
prose, and the user row. A thinking-only round cannot exist mid-turn
without tool_calls; reasoning rides the round's own row and folds
into the merged card's reasoning disclosure.

An all-hidden, no-content round with sibling calls (rename/ask-user)
joins the open stretch as a sibling-only round; its siblings emit
after the merged card. Deliberate order change vs today for a
rename-only round that PRECEDES the first tool round: today the
rename line renders before the tool card; after this change it
renders after. Reads better (matches the existing "appears AFTER"
comment intent) and is covered by a test.

## Merged block shape

`tool-group` becomes:

```ts
{
  kind: 'tool-group';
  rounds: { assistant: Message; resultsByCallId: Record<string, Message> }[];
  // merged across rounds, computed at block-build time:
  calls: OpenAIToolCall[];                       // concat, transcript order
  resultsByCallId: Record<string, Message>;      // merged map
  reasoning: string | null;                      // per-round traces joined \n\n
  content: string;                               // per-round prose, joined \n\n
  citations: Message['citations'];               // concat, renumbered
  secondThoughts: unknown;                       // last non-null round's
  usage: Message['usage'];                       // last non-null round's
  createdAt: string;                             // first round's
}
```

The `#each` key becomes the FIRST round's assistant id (stable across
merge extension - later rounds append, the first never changes).

### Sibling anchor mapping

Sibling blocks keep their per-round anchoring: each carries the
assistant id of the round that produced it (unchanged from today).
On stretch close, all collected siblings emit after the merged card,
in round order (images, renames, ask-user within a round keep today's
intra-round order: images, then renames, then ask-user).

Regenerate / hover-preview / delete-from-here: `computeRegenerateRangeIds`
walks back from ANY assistant row in the turn to the same user anchor
and replaces the whole range, so any round id works. The merged card
anchors on the LAST round's id; the regen-target / disabled /
shared-row checks OR across all round ids. Fade-out delay: the LAST
round's delay (the stagger's delay-0 row is the newest; the merged
card is one DOM element and starts with it).

### Citation renumbering

`^N^` superscripts are 1-based indexes into the ROUND's own citations
array; two rounds can both have a citation 1. Merging concatenates
citations with a per-round offset (base = running total of prior
rounds' citation counts) and rewrites that round's content slice's
`^N^` refs by the same offset, using the same pattern the markdown
extension recognizes (`/\^\d+(?:\s*,\s*\d+)*\^/`, src/lib/ui/assistant-body.ts).
The content rewritten here is a block-local copy, never persisted.
Verified premise: `Citation.index` and the panel's flash targeting key
off `c.index`, so offsetting both the objects and the body refs keeps
every click landing on the right row.

### Summary / pills

`buildActivitySummary` gains an optional `roundCount` param (default
1): when > 1, the done phrase appends a "N rounds" suffix. The
duration
pill needs no change (already spans the concatenated call list,
first start to last end, including inter-round completion gaps -
reads as the turn's tool-work duration). Usage ring: last non-null
round's usage (the final round sees the largest context window - the
current budget read). Second thoughts: the last round that has one
(the reviewer runs on the settled tail).

## Tests (written first)

tests/message-blocks.test.ts - re-pin existing tool folding to the
`rounds` shape, then add:

1. Five consecutive tool rounds (with results) between one user
   message and the terminal prose row fold into ONE tool-group with
   rounds.length 5.
2. Sibling carry-through: image + rename + ask-user calls spread
   across rounds emit after the merged card in round order, each
   anchored to its own round's assistant id.
3. Boundary - visible prose between rounds SPLITS: an assistant
   no-tool-call row (and a demoted all-hidden-with-prose round)
   between two tool rounds produces two cards.
4. Boundary - thinking-only/invisible rounds merge: a hidden-only
   no-content round between two tool rounds does not split; an
   intervening recovery row does not split.
5. Citation renumbering: round 1 with 2 citations + round 2 with 1
   citation yields indexes [1,2,3] and round 2's content refs
   offset by +2.
6. Duration across a single round unchanged: a one-round stretch's
   summary and pill equal today's (activity-summary tests).

tests/activity-summary.test.ts - roundCount suffix cases (1 = no
suffix, 3 = " · 3 rounds"; live phrase unaffected).

## Chat.svelte template

The tool-group branch reads the merged fields off the block instead
of `block.assistant.*`; set checks OR across rounds. No new logic in
the template beyond boolean ORs - all derivation lives in
message-blocks.ts (the lib/ui primitive home).

## Docs

+ docs/dev/chat.md: the fold description (one tool-group per
  assistant row) becomes the stretch merge description.
+ docs/user/chat.md: "Those working steps collapse into a single
  quiet line" paragraph gains that all of a turn's tool work lives in
  one card.

## QA

Live if the stack is free: a multi-round turn renders ONE card with
siblings in order; 390px + four theme arms; results row in the owning
use case (chat-streaming-turn.md or a tool-card case). Else
structural review + SAY SO.

## Gate

`mise run check` exit 0 unpiped, grep build log for `(!)`. Rebase onto
origin/main before the final commit. Branch stays local; coordinator
lands.
