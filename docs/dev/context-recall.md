# Context recall

A topic-boundary recall pipeline that runs alongside intuition: at
the start of a thread, after a title shift, after a mood shift, or
after a long stretch without a refresh, the priming stage searches the
three persistent layers (memories, prior conversations, wiki) and
renders the hits as the CANDIDATES BLOCK - a deterministic list of
possibly-related items, each carrying its drill-down id - injected as
a synthetic `<think>` assistant turn framed as leads the conscious
response should confirm against the user's actual needs.

> **Where it runs:** the pipeline runs server-side, as part of the
> priming stage of `getStreamingResponse`
> (`supabase/functions/venice/priming/context-recall.ts`, orchestrated
> by `runServerPriming` in `priming.ts`), reusing the function-side
> memory/wiki search cores; it survives a browser disconnect mid-turn.
> The three vector-search RPCs already accept `p_user_id`, which the
> service-role client passes explicitly. The browser keeps the payload
> type + coercer (`src/lib/context-recall/types.ts`) and the Recall
> modal, rendering off the `priming_start/end` + `context_recall_payload`
> events the function publishes (see
> [`prompt-augmentation.md`](./prompt-augmentation.md) -> Observability).

The pipeline is deterministic end to end - raw vector search, a
suppression scan, and a string render; there is no LLM in it. The
memory, conversation, and wiki hits are gathered with their ids and
similarity scores; the renderer floors, caps, and formats them; the
model opens any lead on demand with `memory_get` / `conversation_get` /
the `wiki` get op. The same gather is exposed to the main model as the
umbrella `context` tool, which returns the index structured rather than
rendered.

## Why deterministic retrieval AND render

An earlier design fanned out three headless recall sub-agents
(`RecallAgent`, `ConversationRecallAgent`, `WikiRecallAgent`) that each
read the thread, ran their OWN searches, and synthesized a first-person
note. That synthesis hallucinated - it paraphrased, and sometimes
invented, facts the stores never held - and fired three tool-loops on
every boundary, on the live turn's critical path.

A later revision kept the single-agent shape but shrank it to one
narrative-smoothing completion over the gathered index - a cited,
recoverable synthesis. That pass died for a different reason: it sat
at the pipeline's tail (corpus-independent) and blew the shared 12s
pregame window on real turns (measured 11-18s).

The pipeline now keeps only the lesson both failures agree on:

- **Retrieval is deterministic.** The three layer searches are raw
  vector queries (no LLM), so the source facts can't drift at the point
  of retrieval, and the cost is three vector queries rather than three
  agent loops.
- **The render is deterministic too.** The note is the gathered hits,
  floored, capped, and formatted - verbatim memory bodies, titled
  references with excerpts. Nothing rewrites the findings into prose,
  so there is nothing to hallucinate; the relevance judgment the
  smoothing model used to make moved to the CHAT model, which the
  block's framing instructs to confirm each candidate against what the
  user actually needs.

Conversations and wiki articles are large, so they ride as id
references the model opens on demand (`conversation_get` / the
`wiki` get op);
memories are small and ride inline (truncated to a cap, with their
`memory_get` id), so a recalled specific can be checked against the
verbatim row before the main model asserts it.

## Keeping the store clean

The candidates block anchors each memory hit on its real `created_at`
("recorded 2026-05-27") and frames the whole block as historical leads,
so a stored body's encoding-time self-reference ("this conversation",
"(June 2026, this session)") reads as past - but the block no longer
REWRITES that framing (the smoothing pass that used to launder it is
gone). The raw row stays
reachable through the always-on drill-down tools (`memory_search` /
`memory_get`), so a model that opens a poisoned row directly can still
surface its encoding-time framing in the reply. That is why the two
background reshape paths below matter: they clean the row at the source
rather than papering over it at every read. Two background paths reduce
that laundering burden over time so the stored rows get cleaner at the
source:

- **The reflection writer** (`agents/reflection.ts`) is instructed to
  write memories TIMELESS - no "this session", no write-date narration,
  no first-person AI self-logging - so new rows arrive clean.
- **The memory librarians** (rem + deep-sleep) carry `memory_reshape`, a
  framing-only rewrite (no fact or confidence change), and reshape any
  poisoned row they visit on their cadence. See
  [`memory.md`](./memory.md).

## The three layers

Each layer answers a different question and lives in a different
table; nothing substitutes for any of the others.

| Layer | Table | What it carries | In the index |
|---|---|---|---|
| Memory | `memories` | Atomic facts and preferences ("Maya is the user's sister", "the user prefers tabs") | rendered with id, truncated body, real `created_at`, and confidence tag + `memory_get` id |
| Conversation | `threads` (titles + summaries) | What was worked through in prior threads | `title (id)` reference + the best chunk's excerpt -> `conversation_get` |
| Wiki | `wiki_articles` | Encyclopedic prose ABOUT topics in the user's life (projects, people, places) | `title (id)` reference -> the `wiki` get op |

A fourth arm rides the same gather: **follow-ups** (`followups` - the assistant's own pending questions, surfaced semantically AND
date-due, rendered uncited under an explicit outcome-unknown
register). It is documented in [`followups.md`](./followups.md)
rather than here - the arm reuses this pipeline's triggers, cache,
and failure contract, and adds two behaviors of its own (the
proactive due pull with its anti-nag ledger, and the "due
follow-ups force a non-empty note" exception to the empty-gather
short-circuit).

## Role in the app

Same shape of contract as intuition. The pipeline does NOT respond
to the user; it produces priming the conscious agent reads as leads
to check. Two pipelines (intuition and context-recall) ride
the SAME trigger evaluator and write to SIBLING jsonb columns on
`threads`; their failure modes and refresh costs are independent.

Per turn, the priming stage reads `threads.context_recall_payload` and
treats it like the intuition cache: reuse if current, refresh if a
trigger fires, and rebuild the synthetic `<think>` block from the
cache at request time.

When both pipelines fire on the same trigger evaluation they run in
parallel via `Promise.all`. Wall-clock cost is `max(intuition,
context_recall) + persist`, not additive. Inside the context-recall
pipeline the three layer searches likewise run in parallel via
`Promise.allSettled` (see `gatherContextIndex` in
`supabase/functions/venice/priming/context-recall.ts`).

## Triggers

Context recall reuses `evaluatePreRoundTrigger` from
`supabase/functions/_shared/priming-triggers.ts` - the same evaluator
that schedules an intuition refresh schedules a context-recall
refresh. The evaluator's `cache` parameter is declared as a structural
`RoundCacheSnapshot` shape so both `IntuitionPayload` and
`ContextRecallPayload` flow through without a cast at the call
site. The evaluation runs inside `runServerPriming`
(`venice/priming.ts`), which owns the feature gate, the trigger
decision, and per-thread sequencing; `runContextRecallPipeline`
(`venice/priming/context-recall.ts`) is just the gather + stitch body
it calls when a trigger fires.

Three trigger reasons fire context recall (the `'title'` member of
the trigger union is legacy-only - see intuition.md for the history
of the dead mid-turn title trigger):

- **`cold`** - thread has no payload yet. Fires unconditionally so
  the feature lands on every thread by the first response.
- **`mood`** - the user's valence band or confidence column changed
  since the last write.
- **`stale`** - either staleness fuse tripped: `STALE_FUSE_ROUNDS`
  (12 user-rounds) without a refresh, OR `STALE_FUSE_MS` (1 hour)
  wall-clock since the cached payload was written. The wall-clock arm
  catches a conversation resumed after a pause, where the round
  counter barely advanced. See intuition.md for the full rationale - the evaluator is shared, so the fuse behaves identically here.

The same-round debounce primitive (`computed_at_round`) is shared:
two triggers landing in the same round collapse to one run. The
priming stage also applies an **injection guard** to the context-recall
`<think>` push: a payload older than `STALE_FUSE_MS` is suppressed
rather than spliced onto the wire, the backstop for when a refresh
errored, deduped, or the feature was off this turn (again shared with
intuition - see intuition.md).

## Query derivation

The pipeline has no explicit topic, so `gatherContextIndex` derives
the search query from the live thread via `deriveRecallQuery`: the
last user turn plus the assistant response immediately before it. The
prior assistant turn carries the context the user's latest message is
responding to, which sharpens retrieval on short follow-ups ("what
about the second option?") that would embed to noise on their own.
The query is anchored on the last USER turn, so any in-flight
assistant / tool tail in the history handed to the priming stage is
ignored. The query is capped at a character budget (keeping the
tail, where the user's message sits) so an unbounded assistant turn
doesn't blow the embedding model's window.

The umbrella `context` tool substitutes the caller's explicit `topic`
for the derived query; everything downstream is identical.

## Files

- `supabase/functions/venice/priming/context-recall-payload.ts` - the
  server-side `ContextRecallPayload` shape, `coerceContextRecallPayload`,
  and `buildContextRecallThinkMessage` + `CONTEXT_RECALL_THINK_MARKER`.
  The wire-shape projection returns `null` for an empty-note payload so
  the caller can skip the injection rather than push an empty `<think>`
  block. The payload type + coercer shape are shared with the surviving
  browser `src/lib/context-recall/types.ts` (below); both runtimes coerce
  the same persisted shape. Schema-versioned (`v: 3` - the `note` is the
  rendered candidates block plus a `citations[]` array of the rendered
  rows; a drift / unknown / older-version row reads as
  null and triggers a fresh refresh). An empty `note` is a VALID cached
  state representing "nothing relevant surfaced this round" - cached so
  the same-round debounce holds.
- `src/lib/context-recall/types.ts` - the surviving browser copy of
  `ContextRecallPayload`, `ContextRecallCitation`,
  `coerceContextRecallPayload`, `pickFresherContextRecallPayload`. Read
  by the realtime-echo decoder and the Recall diagnostics modal.
- `supabase/functions/venice/priming/context-recall.ts` - the
  deterministic retrieval + render core. `deriveRecallQuery` (query from
  messages), `gatherContextIndex` (the three parallel searches ->
  `ContextIndex`, hits carrying `similarity` + conversation
  `excerpt`), `filterCandidates` (suppression -> floor -> top-k, in
  that order), `scanDrilldownSuppressions` (the transcript-as-ledger
  dedup, below), the candidates render, and
  `runContextRecallPipeline`, the triggered entry point the orchestrator
  calls (returning a cache-ready payload with `note: ''` when nothing
  surfaced). Per-layer caps live here (`CONTEXT_MEMORY_LIMIT`,
  `CONTEXT_CONVERSATION_LIMIT`,
  `CONTEXT_WIKI_LIMIT`) alongside the per-kind score floors and the
  re-report fraction. Each layer degrades independently via
  `Promise.allSettled`. The umbrella `context` tool's own gather lives
  separately in `venice/agents/context.ts`.

  **The per-layer caps bound ROWS, not BYTES.** Memory bodies ride
  inline (truncated at 240 chars, the id riding for `memory_get`
  lookup), so the block's size is set by how long
  those bodies are, not by `CONTEXT_MEMORY_LIMIT`. That is bounded on
  the WRITE side, by the non-growth rule in
  [memory.md](./memory.md) -> "The body-length budget". If recall
  latency regresses, measure the gathered byte volume before suspecting
  the vector searches: at a 451-memory / 405-thread store the four
  searches run in under a millisecond, while the memory bodies were
  carrying ~19k chars into a live-path model call.

## The injected `<think>` body

The body is assembled by string render - the candidates block is the
gathered hits, not a model's prose. The framing lives in
`CONTEXT_RECALL_THINK_MARKER` (the injection marker every nak think
block opens with): the items are LEADS, NOT VERIFIED FACTS - possibly
related to what the user needs; the model confirms each against the
user's actual needs before acting, and looks it up by id when it needs
more.

The rows:

- **Memories ride inline** - truncated to 240 chars (whitespace
  flattened) with their real `created_at` ("recorded 2026-05-27"),
  their confidence tag when hedged/shaky, and their `memory_get` id
  for lookup. The truncation bounds window cost; the id keeps the
  full fact reachable.
- **Conversations ride title + excerpt** - the search RPC's
  best-matching chunk text (truncated the same way) plus the
  `conversation_get` id.
- **Wiki rides title + id** - the `wiki_articles` row carries no
  summary text; the `wiki` tool's get op is the lookup.
- **Follow-ups render uncited** under their computed epistemic state
  (see [`followups.md`](./followups.md)).

The header explicitly tells the model these MIGHT be related and must
be confirmed - the relevance judgment the deleted smoothing model used
to make now belongs to the chat model, which has the live turn in
front of it.

### Dedup: the transcript is the ledger

The note re-injects every turn while its cache is fresh, but the
candidate set changes per refresh - and consecutive turns embed
similarly, so a refresh re-finds what the last one already surfaced.
Re-injecting the same pointers every refresh nags; suppressing them
forever loses them. The dedup reads the PERSISTED TRANSCRIPT as its
ledger (a serverless function's only cross-turn state is the
database - and the transcript already records everything needed):

- Every drill-down call is persisted: the assistant row's
  `tool_calls` carries `{name, arguments}` (the item id in the JSON
  arguments string), and terminal assistant rows carry
  `usage.prompt_tokens` - the model's full context size at that
  commit (tool calls and reasoning included, so it is an honest
  attention-distance ruler).
- The suppression scan (`scanDrilldownSuppressions`) reads the
  thread's assistant rows newest-first (position order, hard-capped
  at 200 rows) and computes each lookup's ATTENTION DISTANCE: current
  context size minus the prompt tokens of the first usage-bearing row
  after the drill-down result (the completion that consumed it).
- A lookup whose distance is under `RECALL_REREPORT_FRACTION (0.35) x
  contextWindow` suppresses its item from the note (the content is
  still in view at its original position); past the threshold, the
  item re-nominates. Never-looked-up items always nominate - the
  ephemeral note is their only exposure (it does not accumulate
  across turns), so re-nominating until acted on IS the periodic
  re-exposure.
- Unknown or negative distance (no usage row after the call, a
  shrunken context) fails toward RE-EXPOSURE: the item re-nominates.
  The scan's read is hard-capped; a failed read suppresses nothing
  (over-nominating by a turn beats under-reporting).
- The contextWindow rides from the browser in the priming inputs
  (`recallContextWindowTokens` - the model registry is
  Deno-unimportable); absent, a conservative 128000 default keeps the
  threshold small and re-exposure frequent.

An all-empty gather (or a turn where every hit is suppressed) yields
an empty note, which the caller caches as the negative result
and does not inject.

## The two recall tiers

The deterministic gather is the **cheap survey tier**. The per-layer
recall tools (`memory_recall`, `conversation_recall`, `wiki_recall`)
remain LLM sub-agents - the **targeted drill-down tier**:

- `memory_recall` / `conversation_recall` / `wiki_recall` each fire a
  headless sub-agent (`RecallAgent`, `ConversationRecallAgent`,
  `WikiRecallAgent`) that reads the thread, runs its own search
  rounds, and returns a synthesized first-person note. These carry
  the two-channel calibration contract described below.
- The pipeline and the `context` tool do NOT use those agents. They
  use `gatherContextIndex` instead.

This divergence is deliberate. The automatic, every-boundary path
gathers deterministically and renders the candidates block over all
three layers at once (no LLM); the per-layer agents each run their own
searches
and distil a single layer in isolation - heavier (three loops) and,
because the synthesis IS the retrieval there, with no citation back to a
verified row. The model reaches for an agent only when it wants one
layer deeply distilled. Don't "fix" the apparent inconsistency by
routing the pipeline through those agents: that trades the shared
deterministic gather and render
for the cost and the unfalsifiable confabulation the rewrite removed.

### Calibration drive on the recall agents

The three recall-agent prompts
(`supabase/functions/venice/agents/memory_recall.ts`,
`supabase/functions/venice/agents/conversation_recall.ts`, and
`supabase/functions/venice/agents/wiki_recall.ts`) carry a two-channel contract
(FACTS/DETAILS plus CALIBRATION about what the user already knows).
That contract governs the `*_recall` TOOLS, not the deterministic
pipeline - the index has no calibration channel (titles + counts are
its only proxy for depth). Calibration is NOT preference-bending:
surface what the user already knows when it would change how the main
model pitches the answer; do not list interests for their own sake.

## Data model

One jsonb column on `threads`:

```sql
alter table public.threads
  add column if not exists context_recall_payload jsonb;
```

Shape (see `ContextRecallPayload` in
`src/lib/context-recall/types.ts`):

```ts
{
  v: 3,
  note: string,                                       // the rendered candidates block; '' when nothing surfaced
  citations: ContextRecallCitation[],                 // { index, kind: 'memory'|'conversation'|'wiki', id, label }
  computed_at_round: number,
  computed_at_band: number | null,
  computed_at_column: 'confident' | 'tentative' | null,
  computed_at_at: number,
  trigger: 'title' | 'mood' | 'stale' | 'cold' | 'pivot',
}
```

The `note` is the already-rendered `<think>` body, not the structured
index - the cache stores the cheap-to-replay string. Same
`pickFresher` discipline as intuition for the realtime echo race - see `pickFresherContextRecallPayload`.

## Contracts

- **Cache is source of truth.** The ephemeral assistant message on
  the in-memory history is reconstructed from the cache at request
  time. Same posture as intuition.
- **Empty note is a real state, not a missing one.** A coercion
  that collapsed empty-note to null would defeat the same-round
  debounce. Tests pin this.
- **Round id is monotonic-per-thread.** Same as intuition. A
  regenerate-from-here flow that rolls user messages back is
  currently unhandled.
- **Two parallel pipelines, one trigger evaluator, one debounce.**
  The trigger logic is shared; the caches are not.

## The `context` umbrella tool

`src/lib/tools/context.schema.ts` is the main-chat surface for an on-demand
gather. The chat-loop's reflexive pipeline handles topic-boundary
recall automatically; the umbrella tool is the explicit path for "I
need broad context on the user right now, regardless of whether a
topic boundary fired."

Implementation is thin: `contextTool.execute` calls
`gatherContextIndex` with the optional `topic` forwarded as the query,
and returns the `ContextIndex` structured (no `<think>` wrapper - a
tool result is not a synthetic turn):

```ts
{
  memories: [{ id, label, data, confidence_tag, similarity }], // verbatim (similarity = raw cosine)
  conversations: [{ id, title, similarity, excerpt }], // -> conversation_get
  wiki: [{ id, title, similarity }],                   // -> wiki get op
}
```

Empty arrays mean nothing matched that layer. No caching at the tool
layer: the umbrella runs the searches fresh on every call.

The system prompt nudges the model to "consider calling `context`
first" when it needs broad persistent context - moderate framing, not
strong. Cheap conversational turns skip recall entirely.

## conversation_get

`src/lib/tools/conversation_get.schema.ts` is the conversation-layer
counterpart to the wiki get op: a primary-key fetch of one prior thread by
id, returning `{found, conversation: {id, title, summary, updated_at,
archived, truncated, messages}}`. It is what makes the conversation
ids in the index (and in `context` / `conversation_search` results)
actionable.

Unlike a wiki article (bounded by `MAX_WIKI_CONTENT_CHARS`), a thread
transcript is unbounded, so the transcript is windowed to the most
recent messages within a character budget; `truncated: true` flags
when older turns were dropped, and the always-present `summary`
covers the part that didn't fit. Only user and assistant turns with
real text survive - tool-call rows and empty assistant rows carry no
readable content. Registered in the always-on toolbox.

## Interactions

- **Chat ([./chat.md](./chat.md))** - `runServerPriming` is the only
  caller of `runContextRecallPipeline`, fanning context-recall and
  intuition out in one `Promise.all` at the single pre-round trigger
  site. The `contextRecallEnabled` boolean rides from the browser in
  `streamCtx.priming` to wire the feature on.
- **Intuition ([./intuition.md](./intuition.md))** - shares the
  trigger evaluator. Independent caches, always co-fired via
  `Promise.all` to keep wall-clock cost bounded by the slower of the
  two.
- **Pivot gate (venice/priming/pivot-gate.ts,
  [plan](./plans/priming-pivot-gate-plan.md))** - composes with this
  pipeline's trigger like intuition's: fires `'pivot'` refreshes
  ahead of the fuses, vetoes round-fuse refreshes when the cache
  still informs, fails open to the deterministic verdict.
- **Memory ([./memory.md](./memory.md))** - the pipeline reads the
  memory layer via `searchMemoriesSemantic` (carrying `id` +
  `created_at` + `classifyMemoryConfidence` tags + the RPC's raw
  `similarity` into the render). The model drills in
  with the `memory_get` tool. The `memory_recall` TOOL still wraps
  `RecallAgent` for the distilled read.
- **Conversation recall ([./conversation-recall.md](./conversation-recall.md))** - the pipeline reads the conversation layer via `searchThreads`
  (current thread excluded) and the model drills in with
  `conversation_get`. The `conversation_recall` TOOL still wraps
  `ConversationRecallAgent`.
- **Wiki ([./wiki.md](./wiki.md))** - the pipeline reads the wiki
  layer via `searchWikiArticlesSemantic` (sole-source-from-this-thread
  articles excluded, same hygiene as the wiki search op in recall
  mode) and the model drills in with the `wiki` get op. The
  `wiki_recall` TOOL still
  wraps `WikiRecallAgent`.
- **Follow-ups ([./followups.md](./followups.md))** - the fourth
  gather arm (`gatherFollowups`) and the follow-ups block in the
  candidates render. The `context` umbrella tool returns the open set
  as a fourth array. Follow-up surfacing is gated by this feature's
  toggle - disabling context recall disables the proactive asks too.
- **Tools ([./tools.md](./tools.md))** - the umbrella `context`, the
  three per-layer `*_recall` tools, the `*_search` tools, and the
  drill-down trio (`memory_get`, `conversation_get`, the `wiki` get
  op) are all
  in the always-on toolbox. The candidates block names each row's
  drill-down (tool + id) and the model drills into any of the three.
- **Recall modal / citations UI** - the Recall diagnostics modal
  (`src/screens/Recall.svelte` + the per-entry
  `src/components/RecallEntry.svelte`) renders each injected note and its
  `citations[]` as a `CitationsPanel` slide-down; v3's note carries NO
  `^N^` superscripts (the block IS the citation list), so the
  orphan-ref logic no-ops and the panel shows the candidate rows,
  each linking to the source's in-app route
  (`?memory=` / `?cid=` / `?wiki_article_id=`). `src/lib/ui/citations.ts`
  owns the citation->display and href->nav mapping, shared with the
  web-search citations path (`AssistantBody`).
- **Logging ([./logging.md](./logging.md))** - uses
  `createLogger('context-recall')`; the pipeline logs a gather line
  (per-layer counts + `elapsedMs` - the number the pregame-window bet
  is checked against) and a complete line
  (post-filter counts: `memoryCount`, `conversationCount`,
  `wikiCount`) so a debug eye can see which layers carried signal and
  how much the suppression + floors trimmed. The
  umbrella tool logs under `createLogger('context-tool')`.

## Gotchas

- **Empty-note injection short-circuits.** When every layer is empty
  (or every hit is suppressed) the pipeline writes a payload with
  `note: ''` (cached negative
  result), but `buildContextRecallThinkMessage` returns `null` so the
  priming stage doesn't push an empty `<think>` block. Tests pin this.
- **The dedup's ledger is the transcript itself - there is no
  column.** The suppression scan reads persisted `messages` rows
  (drill-down `tool_calls` + `usage.prompt_tokens`); nothing else
  records what the model has seen. Two consequences: (a) a failed
  read suppresses nothing (the note over-nominates by a turn rather
  than under-reports); (b) mid-turn drill-downs (a non-terminal turn
  still streaming) carry no usage yet, so their distance reads as
  unknown and the item re-nominates - the fail-safe direction.
  Multi-round tool chains never write usage on intermediate rows
  (only the terminal commit does), so the scan reads the first
  USAGE-BEARING row after the drill-down result - overstating
  distance slightly, which also fails toward re-exposure.
- **The wiki drill-down is the combination tool.** There is no
  `wiki_get`; the scan matches `name === 'wiki' && args.op ===
  'get'` - the save/delete ops carry ids too and must never count as
  lookups. (Pre-combination-era `wiki_get` calls in old rows
  re-nominate - harmless.)
- **The memory floor needs the RPC's raw-similarity column.**
  `search_memories_by_embedding` returns RAW cosine (`similarity`) -
  the ranked order stays confidence-boosted but the floor reads raw,
  matching the conversation/wiki layers. The drop-if-exists lines
  above that function in schema.sql are LOAD-BEARING: PostgreSQL
  rejects return-type changes via CREATE OR REPLACE.
- **The two pipelines have independent inflight registries.** A
  context-recall refresh in flight does NOT block an intuition
  refresh on the same thread (or vice versa).
- **Priming is built once per turn, pre-round.** There is no
  mid-turn replacement of the `<think>` blocks - the old mid-turn
  title trigger that re-spliced them died when tool dispatch moved
  server-side (see intuition.md). Both blocks are assembled once at
  the start of the turn from the post-refresh cache, and the
  injection guard (above) drops either if its payload is older than
  `STALE_FUSE_MS`.
- **Conversation/wiki ids are leads, not content.** The system
  prompt spells out that the model must `conversation_get` / the
  `wiki` get op
  before relying on a referenced thread or article - otherwise it
  confabulates contents from the title alone.
- **The survey tier and drill-down tier diverge on purpose.** The
  pipeline / `context` tool are deterministic; the `*_recall` tools
  are LLM agents. See "The two recall tiers" above.
- **The conversation layer's exact-title ILIKE only runs on a short
  query.** The derived query is the prior assistant turn plus the last
  user turn, and the arm asks "does any thread title CONTAIN this
  query" - true only when the query is shorter than a title. It pays
  off on a bare opening message ("bread") and is a guaranteed zero-row
  scan of every one of the user's threads once the query carries a full
  exchange, so `gatherConversations` skips it past
  `MAX_TITLE_MATCH_QUERY_CHARS` rather than running it to fail.
  Skipping also keeps a 4000-char pattern out of the PostgREST request
  URL. The semantic arm carries the layer in every other case.
  (`ilikeMemories` has the same shape but is only reachable when the
  embed call failed, so it is left as-is - a rare degraded path.)
