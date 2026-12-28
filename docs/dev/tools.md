# Tools

The tool-calling subsystem. One catalog of tool schemas organised
into named toolboxes on the browser side, and one dispatch layer on
the server side: the venice Supabase edge function (named for the
Venice API provider; see `./architecture.md`) runs every tool -
chat-turn calls through `performToolCall`, background-agent calls
through the headless runner in `agents/_run.ts`. Every tool the
model can invoke in any surface is declared here.

## Role in the app

Tools give the model a way to actually do things - store a memory,
search prior threads, save a recipe. The main chat loop exposes the
full catalog to the primary model, grouped into named toolboxes;
background agents expose their own scoped subsets to their own
models.

The catalog and the dispatch live on opposite sides of the wire:

- **The browser owns the catalog.** `buildToolList` composes the
  wire `tools` array (every static tool plus every connected MCP
  integration's tools), and `src/lib/chat/system-prompt.ts` renders
  the same registry into the system-prompt catalog. Every browser
  `ToolDef` is a `serverSideTool(schema)` - catalog metadata plus an
  `execute()` that throws. Nothing dispatches tools in the browser.
- **The edge function owns every execution.** A streamed chat turn's
  tool calls dispatch through `performToolCall`
  (`supabase/functions/venice/performToolCall.ts`) against a
  registry the `tools/index.ts` barrel populates at module load.
  Background agents (reflection, the autonomous wiki agent, the
  wiki librarian, rem, deep-sleep, the recall agents) run their
  tool loops server-side via `runHeadlessAgent`
  (`supabase/functions/venice/agents/_run.ts`) against per-agent
  toolboxes.

See [`./architecture.md`](./architecture.md) "Production-path
ownership" for the full browser-vs-function frame.

### Toolbox model: every tool is declared on every request

`buildToolList` declares every static tool plus every connected MCP
integration's tools on every request. There is no per-thread gate,
no toggle meta-tool, and no picker in the chat composer (the
message input bar). The toolboxes are
grouping devices for the system-prompt catalog (reads listed first,
writes grouped by area), not enablement switches.

Why there is no wire-level gate: the serving backend (GLM 5.3 Flash
via Venice) holds the model to the declared tool list and silently
DROPS a call to a tool the request did not declare. The forensics log line from `streamFromVenice` showed it plainly:
three attempts in a row, each spending ~950 completion tokens,
each with zero reasoning tokens, an empty role frame and an empty
`finish_reason=stop` frame - on a turn whose reasoning (which had
survived the context truncation) said "Do recipe_update with full
cooklang" (the recipe format Nak stores), while the cooking
toolbox was off the wire. The system prompt lists
every tool by name (deliberately, for the prefix cache), so the
model knows the write exists and sometimes calls it without
toggling first - and a gate turns that into a failure the model
cannot see and a temperature re-roll cannot fix. An earlier design
gated only the writes: the model had to invoke a toggle meta-tool
to switch a toolbox onto the wire before its tools worked. The
model often skipped that round-trip and answered from training
data even
when the user asked what Nak remembered. Both failure modes come
from the same place: the system prompt's state-free catalog names
every tool, so the model believes what it reads. Declaring
everything makes the wire match the catalog and removes the failure
class.

**Never reintroduce a wire-level gate.** If a tool must be refused
at runtime, refuse at dispatch: declare it, then return a tool
result naming why the call was refused. That failure the model can
see and recover from. (The empty-completion re-roll in `./chat.md`
stays as the safety net for any other empty completion.)

Cost, measured 2026-09-07: the full declared set was ~72k chars
(~18k tokens) at a then-60-tool catalog after the
activity-parameter trim. The registry has grown since (count
`TOOLS` rather than trusting this figure); the point of the
measurement stands: the gate's always-on set shipped ~32.6k chars
(~8k), so the write-toolbox delta is on the order of +10k tokens
per request - and prompt caching (Venice reports `cached_tokens`,
~95% on the second request of a turn) absorbs the repeat within a
conversation, since the array is byte-stable turn-to-turn now that
no toggle can reshape it. Re-measured 2026-12-17: 38 declared
tools, ~73.5k chars of wire JSON; the `math` tool added that day
projects to 1,120 chars (schema + the injected `activity` param).

### The always-on toolbox

Notable members (the full ordered list is `alwaysOnToolbox` in
`src/lib/tools/index.ts`):

- `context` - umbrella recall over the three persistent layers
  (memories, prior conversations, wiki). One round-trip returns a
  works-cited index: memory facts verbatim plus related
  conversations and wiki articles by id. Preferred first step when
  the model wants broad context on the user.
- `memory_recall`, `conversation_recall`, `wiki_recall` - per-layer
  recall passes, each running an LLM sub-agent that returns a
  synthesized note from one store. The targeted, more-expensive
  drill-down tier above the deterministic `context` survey.
- Direct reads across every store: `memory_search` / `memory_get`,
  `conversation_search` / `conversation_get`, the wiki tool (one
  tool with an `op` parameter covering search / list / get) plus
  the wiki record reads `record_list` /
  `record_get` / `record_search`. The `*_get` trio (`memory_get` /
  `conversation_get` /
  the wiki tool's get op) is the by-id drill-down behind the recall block's
  `^N^` citations. (The Library and cookbook reads are combined
  tools now - `docs` and `recipes` - whose list/get ops are
  read-only.)
- `research_docs` - one-shot sub-completion whose system prompt
  bundles the user-facing doc corpus (`docs/user/`), answering
  meta-questions about Nak itself; returns `{answer, sources}`.
  Passing `include_internal_dev_docs: true` expands the corpus to
  `docs/dev/` for "how would I add feature X" planning questions.
  The edge implementation reads a build-time bundle, not the
  filesystem - see Interactions, "Help / user docs."
- `web_search` - two retrieval modes behind one name. With `query`,
  runs a one-shot Venice sub-completion with
  `enable_web_search: 'on'` + `enable_web_citations: true` and
  returns `{answer, citations}`. With `url`, posts the link to
  Venice's `/augment/scrape` endpoint (`veniceScrapeUrl` in
  `_shared/venice/scrape.ts`) and returns `{url, content}` - the page as
  markdown, capped at 32k chars with a `truncated` flag, plus a
  single self-citation so the page shows in the reply's sources
  panel. The split exists because the search pipeline is built
  around queries: it can FIND a bare URL, but it cannot READ
  one. Read-only (no DB writes).
  Deliberately absent from every agent toolbox - background agents
  have no reason to reach for live web data, and giving them the
  tool would burn search quota and pollute memories with scraped
  noise. Both modes tag their result with the untrusted-content
  notice (see Contracts, "Untrusted tool results").
- `update_title` - renames the conversation; fires from the very
  first turn so a fresh thread gets a real title.
- `analyze_image` - fires a vision sub-completion for an image
  attachment identified by filename and a caller-supplied query.
  Runs against a primary vision model first and falls back once to
  a permissive uncensored model on any failure (e.g. a spurious
  content-safety block on an innocuous photo). Each attempt is
  bounded by a per-attempt abort (`VISION_ATTEMPT_TIMEOUT_MS` in
  `tools/_vision.ts`) so a hung vision upstream degrades to the
  fallback instead of eating the turn's wall deadline. The edge
  implementation (`supabase/functions/venice/tools/analyze_image.ts`)
  looks the image up by filename in the thread, downloads the
  bytes, and inlines them as a base64 data URL. Its lookup filters
  on `image/%`, so a miss is ambiguous - it re-queries without the
  filter and names what the file actually is rather than reporting a
  present-but-non-image attachment as absent. See
  `./attachments.md`, Gotchas.
- `analyze_pdf_page` - the same vision sub-call against ONE rasterized
  page of a PDF in the thread (`filename`, 1-based `page`, `query`).
  Covers what the text layer can't: scanned documents, charts,
  diagrams, signatures, layout. Pages are rendered in the browser at
  upload time, not on demand, so an out-of-range request comes back
  naming the pages that ARE viewable. Shares the vision runner and the
  bytes-to-data-URL helper with `analyze_image` via `tools/_vision.ts`.
  See `./attachments.md`, "PDF page rendering."
- `ask_user` - pose a clarifying multiple-choice question instead
  of guessing intent. The turn suspends after the call lands; the
  next round starts when the user submits an answer via the
  AskUserCard UI. The tool surface is unique in the catalog: every
  other tool's result is computed by code, this one's is supplied
  by the user across a suspend/resume gap. Browser-side envelope
  helpers (`parseAskUserContent`, `buildAskUserAnswerContent`) live
  in `src/lib/ask-user.ts`; see `./chat.md` for the suspend/resume
  contract.
- `math` - evaluates ONE strict arithmetic expression per call
  through a hand-written recursive-descent parser
  (`supabase/functions/_shared/math-eval.ts`, the cooklang-parse
  precedent: dependency-free, shared browser+edge via `$shared`).
  The grammar is deliberately small and strict: `+ - * / %` (JS
  remainder semantics, sign follows the dividend), right-
  associative `^` (`2^3^2` = 512), unary minus, decimals and
  scientific notation, `pi` / `e`, and ten functions (sqrt abs min
  max round floor ceil ln log10 exp; `round` is half away from
  zero). Implicit multiplication is REJECTED with a teaching error
  (`2pi` -> "write 2*pi") - strictly ambiguous juxtapositions like
  `1/2x` never get a guess. The evaluator never emits Infinity or
  NaN: division by zero, domain violations, and overflow (any
  non-finite intermediate) become positioned
  `math: <kind> at position <n>` errors the model reads and
  recovers from. Success returns BOTH the exact IEEE double
  (`value`) and a 12-significant-digit `display`; the description's
  reporting rule tells the model to report `display` and say
  "approximately" when they visibly differ - that is what keeps
  0.1+0.2=0.30000000000000004 out of replies. The tool exists
  because mental arithmetic on multi-step expressions is the
  confidently-wrong-number failure mode (feedback report
  `d9aa15e2`); the plan at `docs/dev/plans/math-tool-plan.md`
  carries the grammar, error taxonomy, and QA table.

### The write toolboxes

Each of these groups only tools that mutate user data; every read
surface lives in the always-on set above.

- **`cooking`** - the `recipes` combination tool (list / get /
  save / delete - the browse ops are read-only but ride here; save
  responses carry `rendered_markdown`, a preview of how the shared
  renderer will present the recipe, so the model can check its own
  Cooklang - the preview also marks the tappable ingredient mentions
  with a space-separated `[ing]` suffix, a model-side-only view the
  user-facing exports omit; get supports `preview: true` for the same field on
  demand), the
  photo combination tool (`recipe_photos` - attach / remove /
  reorder / label behind one op enum), and the cooking log (the `recipe_records` combination tool:
  list / get / search / create / update / delete - dated entries
  for what happened when the
  user cooked a recipe; the instruction telling the model when to
  capture one lives in this toolbox's description, the part of the
  catalog the model sees). See
  `./cookbook.md`.
- **`grocery`** - the `grocery` combination tool (list / add /
  remove / update): the grocery list and product catalog. remove only un-plans an
  item (marks it not-planned); marking a purchase happens only
  through the user's tap in the grocery panel, a boundary the
  toolbox description teaches the model. See `./grocery-list.md`.
- **`memories`** - memory writes: `memory_save` (create, or edit by
  id) / `memory_delete` plus the volitional levers - the tools the model uses to adjust
  memories deliberately (`memory_reaffirm`
  / `memory_doubt` to raise or lower a memory's confidence in
  steps, `memory_relate` /
  `memory_unrelate` to manage the relation graph between
  memories). See `./memory.md`.
- **`wiki`** - the whole chat-driven wiki write surface.
  Article save + delete (the wiki tool's save and delete ops - save creates without an
  id or rewrites by id), the `wiki_librarian` delegation (a
  multi-round sub-agent for multi-article consolidations), and the
  full record write surface (`record_create` / `record_update` /
  `record_delete`, the file tools `record_file_attach` /
  `record_file_remove`, and the cross-link tools
  `record_link_create` / `record_link_delete`). See `./wiki.md`.
- **`followups`** - the follow-up combination tool (list / save /
  close / dismiss behind one op enum): the lifecycle of the pending
  questions the model saves for itself; the list op rides inside it
  (one tool cannot split across always-on and a write toolbox). See
  `./followups.md`.
- **`library`** - the `docs` combination tool (list / get / grep /
  read / save / delete): the read ops browse and search inside
  documents; op=save promotes a file the user attached into a
  permanent searchable document (or updates an existing document's
  metadata by id); op=delete removes one. See
  `./library.md`.
- **`skills`** - the single `skills` combination tool: list / get /
  search / save / delete behind one `op` enum discriminator plus
  flat per-op params. This is the FIRST combination tool in Nak - every other toolbox
  member is a verb tool with its own schema. Adopted on live
  calibration data: request sizes were tested with no cap through
  512 declared tools, latency stayed flat through ~69 tools, and
  both op-discriminator styles composed reliably when the model
  chose freely among tools. One tool cannot be split
  across always-on and a write toolbox, so the reads ride inside
  it. Toolbox membership is catalog grouping only - every tool is
  declared on the wire every request - so joining a toolbox
  changes no wire behavior. That is also why
  `alwaysOnToolbox`'s hand-written description prose needs no
  skills edit. Per-op required fields (name + description + body
  on create, query on search, name-or-id on get and delete)
  cannot be expressed in one flat JSON Schema, so op-specific
  validation routes through `ArgErrors` in the edge
  implementation (the split is recorded in the wire schema's
  header, `src/lib/tools/skills.schema.ts`). The toolbox
  description carries the maintenance trigger first established
  by the cooking toolbox's pattern: capture recurring task
  guidance with `op=save` and say so in the reply. Tool writes
  stamp `last_author = 'assistant'`; browser panel writes stamp
  `'user'`. See [`./skills.md`](./skills.md).
- **`rules`** - the single `rules` combination tool (the second
  combo; the skills enum pattern): list / get / search / save /
  confirm / disconfirm / delete. The skills tool's sibling with a
  different verb pair: confirm/disconfirm are the explicit
  evidence signals (each requires a one-line audit message), save's
  dedup is EMBEDDING-based (no natural key), and the capture
  trigger is conduct - a standing preference for how Nak treats
  the user, a correction of how it just behaved, or the same
  steer twice in one conversation (all three are same-turn,
  first-class capture instructions in the toolbox description and
  the rules block). The capture worker's pending candidates are
  visible to the model but not reviewable by it: a save-create
  whose dedup hits a pending row PROMOTES it (status-only; a
  promotion changelog row lands), and the model can never approve
  or decline a candidate - that is the user's drawer action.
  The settings-gated fire path (`rulesEnabled`, default on) splices
  matched rules as a system-role block; see
  [`./rules.md`](./rules.md).
- **`feedback`** - the single `feedback` combination tool (the
  third combo; the skills enum pattern): report / list / get /
  search / reply / close / reopen over reports about nak's own
  tools (bugs, friction) plus the user's feature ideas. The first
  administrator-gated surface: the tool is declared for every
  account (never-gate-the-wire) and refused at dispatch unless the
  caller is on `app_config.admin_user_ids`. Governance is
  symmetric (r5): the admin's account closes (done/wontfix) and
  reopens; the desk's working transitions stay CLI-side; every
  transition lands an audit row naming the actor. See
  [`./feedback.md`](./feedback.md).
- **`images`** - the `image` combination tool. Every op spends
  Venice credits and writes a persistent attachment.
  Unusually for a tool, its real output does NOT come back in the
  tool-result content: the edge orchestrator harvests the generated
  bytes (`supabase/functions/venice/tools/_generated_image.ts` +
  `getStreamingResponse.ts`) and writes a `message_attachments` row
  on the round's assistant-with-tool-calls message; the model only sees
  a compact descriptor (filename + dimensions). The browser renders that
  image in a dedicated `GeneratedImageCard` that resolves it by filename
  (the per-round attach never echoes over realtime). See
  `./attachments.md`.

  The backing image model is user-configurable: the tool reads
  `profiles.settings.imageModel` (via the service-role client, keyed by
  the dispatch's `userId`) and falls back to `DEFAULT_IMAGE_MODEL`
  (`venice-sd35`, mirrored from `VENICE_DEFAULT_IMAGE_MODEL` in
  `src/lib/models/index.ts`) when unset or on any read error - a missing
  preference must never block an image. The choice is made in Settings ->
  AI -> Image generation (see `./settings.md`). Wire sizing comes from
  the model's live catalog constraints (aspect_ratio for ratio-based
  models, divisor-rounded table dims for pixel models; the constraint
  lookup shares the price cap's catalog cache) - see
  `./image-editing.md`, "Generate sizing: per-model constraints".

- **`image` ops `edit` / `upscale` / `remove_bg`** (`images`
  toolbox) - operate on an image already in the thread (user
  upload, generation, or a previous op) via Venice's image-edit
  endpoints. They ride the SAME `__generated_image` envelope and
  per-round attach as the generate op, so everything above about the
  harvest, the descriptor, and the card applies to them too. Result
  filenames are prefixed (`edited-` / `upscaled-` / `no-bg-`) with a
  random suffix for collision-proofing; the original is left
  untouched. Shared machinery (thread-scoped filename lookup with
  role-aware miss diagnostics, raw-base64 download, the envelope
  builder, the image-header dimension decoder, and the two-layer
  output-size guard for the upscaler's unbounded PNG) lives in
  `supabase/functions/venice/tools/_image_ops.ts`. `analyze_image`
  shares that module's thread-scoped filename lookup.

  The edit op's backing model is user-configurable the same way:
  `profiles.settings.editImageModel`, falling back to
  `firered-image-edit` (mirrored from `DEFAULT_EDIT_IMAGE_MODEL` in
  `src/lib/models/index.ts`). The choice is made in Settings -> AI ->
  Image editing against the `?type=inpaint` catalog slice; each row
  carries a privacy badge because edit models come in two serving
  tiers - `private` (prompt stays on Venice infrastructure) and
  `anonymized` (proxied to a third party). The upscale and
  background-remove endpoints use fixed models (`upscaler`,
  `bria-bg-remover`); no settings. All three are capped by the same
  flat `maxImageUsd` per-image-op ceiling as generation; the upscale
  cap is tier-aware (2x vs 4x rates). The feature's dev doc - [`./image-editing.md`](./image-editing.md) - carries the full
  internals: wire shapes, the shared machinery, failure modes, and
  tests.

## Files

Browser catalog (`src/lib/tools/`):

- `index.ts` - the toolbox definitions (`alwaysOnToolbox`,
  `cookingToolbox`, `groceryToolbox`, `memoriesToolbox`,
  `wikiToolbox`, `followupsToolbox`, `libraryToolbox`,
  `skillsToolbox`, `imagesToolbox`), the ordered `TOOLBOXES` list,
  the flat `TOOLS` view used by tests, the wire builder
  (`buildToolList`), and `getToolFormatters` for the tool-call
  detail panel. Every `ToolDef` here is a `serverSideTool(schema)`.
- `<tool>.schema.ts` (one per tool) - the tool's name, description,
  `shortDescription`, JSON Schema parameters, and any
  `formatArgs` / `formatResult` pretty-printer overrides. The
  schema half is everything the browser needs: the wire `tools`
  array, the system-prompt catalog, and the detail-panel renderers
  all read from it.
- `server_side.ts` - `serverSideTool(schema)`: wraps a schema into
  a `ToolDef` whose `execute()` throws, naming the tool's edge
  home. The throw is the point - if a regression re-routes dispatch
  browser-side it surfaces loudly instead of silently running stale
  logic.
- `types.ts` - `ToolDef`, `Toolbox`, `ToolContext`, `ToolResult`,
  OpenAI wire types (`OpenAIToolDef`, `OpenAIToolCall`).
- `wire.ts` - wire-shape helpers shared by the chat loop and the
  browser agents that replay stored threads (summary, topics):
  `sanitizeToolCallIdForWire`, `sanitizeToolCallsForWire`,
  `parseToolArguments`, and `toOpenAIToolDef` (which injects the
  `activity` narration parameter - see Contracts).

Adjacent browser modules:

- `src/lib/chat/system-prompt.ts` - `buildSystemPrompt` renders the
  registry into the system-prompt catalog.
- `src/lib/ask-user.ts` - the ask_user suspend/resume envelope
  helpers shared by `Chat.svelte` and the chat loop.

Edge dispatch (`supabase/functions/venice/`):

- `performToolCall.ts` - the function-side single-tool dispatcher:
  the module-scoped registry, `registerTool` (throws on duplicate
  names at module load), `listRegisteredTools`, the function-side
  `ToolContext` (`adminClient`, `userId`, `threadId` - a string for
  chat dispatch, null for the cross-thread librarian agents - `signal`, `depth?`), `requireThreadId` (the loud guard
  thread-requiring tools call instead of trusting the field), and
  the dispatch the streaming orchestrator calls per tool-call
  request. NOTE: supabase-js `.eq()` accepts `string | null`
  silently, so the null-safety of each tool is a reviewed manual
  discipline, not a compiler guarantee.
- `tools/index.ts` - side-effect barrel: importing it registers
  every tool implementation. New tool ports add one import line.
- `tools/<name>.ts` - the implementations. Direct queries run on
  the service-role client and MUST filter by `userId`
  (`// RLS OFF` discipline); SECURITY DEFINER RPCs are the safer
  path where one exists. See `./edge-function-auth.md`.
- `agents/context.ts`, `agents/recall.ts`,
  `agents/conversation_recall.ts`, `agents/wiki_recall.ts`,
  `agents/wiki_librarian.ts` - agent-backed tools. Each file is
  both the agent and its tool registration: `registerTool` at the
  bottom makes the agent invocable as a chat tool.
- `agents/_run.ts` - `runHeadlessAgent`, the headless tool loop
  every background agent drives, plus the agent-side `AgentTool` /
  `Toolbox` / `AgentToolContext` shapes, the `AgentProgressEvent`
  union, and the injectable `complete` test seam. Documented in
  depth in `./wiki.md` (the runner's first consumer).
- `agents/_agent_tools.ts` - `asAgentTool(tool, wire)`: wraps a
  registered `ToolDef` as an `AgentTool` so agent writes stay
  byte-identical to the chat-side tools, plus the wire schemas more
  than one agent shares.
- `agents/_memory_librarian_tools.ts` - the shared toolbox the two
  memory librarians (rem, deep-sleep) run with. See `./memory.md`.
- `agents/_wire.ts` - function-side mirror of the browser wire
  helpers (`encodeToolContent`, `parseToolArguments`, the
  sanitizers) for the agent loop.

## Entry points

- **Chat loop** - `chat/loop.ts` calls `buildToolList()` to ship
  the wire `tools` array, then observes the streamed
  `tool_call_request` / `tool_call_response` events. The edge
  function is writer-of-record for the whole turn: it dispatches
  each call via `performToolCall` and persists the
  assistant-with-tool-calls row and the per-call `role='tool'`
  rows. See `./chat.md`.

  Dispatch is capped and persisted per call. At most
  `MAX_PARALLEL_TOOL_CALLS` (10) calls from a round's list run
  concurrently; the tail gets deferred outcomes whose text tells the
  model to re-issue the call next round; the model's emission order
  decides which calls get the concurrency slots first). Each call's result row inserts and its response event
  publishes the moment it settles - not in one batch after all
  calls finish - so a death mid-dispatch (the hosted runtime can
  kill the isolate at any time; see the `budgetMs` bullet below)
  leaves the completed calls' rows persisted, and the recovery
  synthesizer fills only the calls that never produced a row.
  ask_user results hold out until the batch settles, because the
  sibling-cancel rule (cancelling later ask_user calls once an
  earlier one is answered - see `./chat.md`) needs to know which
  ask_user is first-pending before it can encode the rest.
- **Background agents** - server-side only. Each agent composes its
  own prompt and toolbox and calls `runHeadlessAgent`, which drives
  model -> tool -> model rounds entirely in memory (no DB writes,
  no streaming) until the model settles into a text-only response.
  Triggers and per-agent stories live with the owning features
  (`./memory.md`, `./wiki.md`).
- **System prompt assembly** - `buildSystemPrompt(mcpToolboxes?)`
  in `src/lib/chat/system-prompt.ts` composes the baseline system
  message. The catalog section lists read tools first, then each
  write toolbox and its tools. The catalog is state-free and lists
  every tool, matching the wire `tools` array exactly - nothing in
  the baseline varies per turn, which is what lets it anchor the
  prompt-prefix cache.

## Data model

- **Toolbox definitions** (`alwaysOnToolbox`, `cookingToolbox`,
  `memoriesToolbox`, `wikiToolbox`, `followupsToolbox`,
  `libraryToolbox`, `skillsToolbox`, `imagesToolbox`) - each is a
  `Toolbox` with a stable name, a
  human-readable description (surfaced in the system-prompt
  catalog), and an ordered `tools: ToolDef[]` array.
- **`TOOLBOXES`** - ordered list: always-on first, then the write
  boxes. Order is visible to the model (system-prompt catalog).
- **`TOOLS`** - flat, deduped view of every tool across
  `TOOLBOXES`. Exported for test assertions. Does NOT include
  agent-only toolboxes - those are composed server-side and
  addressed by toolbox directly.
- **Context shapes** - three, deliberately not unified:
  - The browser `ToolContext` (`src/lib/tools/types.ts`) survives
    as part of the `ToolDef.execute` signature and its shape tests;
    no production code constructs one, since nothing dispatches
    browser-side.
  - The function-side `ToolContext` (`performToolCall.ts`) is what
    chat-tool implementations actually receive: service-role
    `adminClient`, the gateway-verified `userId`, `threadId`,
    `signal`, and the agent-recursion `depth`.
  - `AgentToolContext` (`agents/_run.ts`) is the same shape with
    the same nullable `threadId` (null for the cross-thread
    librarians). `asAgentTool` adapts between the latter two so agents
    reuse registered implementations.

## Contracts

- `ToolDef` (browser) - `{ name, description, shortDescription,
  parameters, execute, formatArgs?, formatResult? }`. `description`
  ships on the wire; `shortDescription` is a <50-char line used in
  the system-prompt catalog so the model knows what the tool does
  without needing the full JSON schema. `execute()` throws
  on every chat tool (see `serverSideTool`). The optional
  formatters live on the schema half so the tool-call detail panel
  can render domain-specific args/results; `getToolFormatters(name)`
  resolves them, returning `undefined` for unknown names so a
  persisted call referencing a renamed tool still renders via the
  generic formatter.
- **Injected `activity` param** - every tool's wire schema gets a
  required `activity: string` property bolted on at the
  `toOpenAIToolDef` seam in `wire.ts`. The model fills it with a
  short present-tense sentence narrating the call, the chat UI
  renders the sentence above the tool name in the ActivityCard's
  per-call rows (and as the collapsed summary line while the round
  dispatches), and the corresponding system-prompt block primes
  the model to write a useful one. `ToolDef.parameters` stays
  pristine - the injection happens at projection time - and
  handlers never read `args.activity`. Older persisted calls
  predate the injection; `ActivityCard.svelte` falls back to the
  legacy tool-name primary line when the key is missing. The
  venice function's agent runner injects the same parameter for
  progress-observed agent runs (see below); the two schemas must
  stay mirrored so the model sees one contract whichever side
  composed the wire.
- `buildToolList(mcpToolboxes?): OpenAIToolDef[]` - canonical way
  to build the request's `tools` array. Every static tool plus
  every connected MCP integration's tools; duplicates across
  toolboxes are deduped by tool name (first-seen wins). Callers
  should never construct this array by hand.
- `buildSystemPrompt(mcpToolboxes?)` - lives in
  `src/lib/chat/system-prompt.ts`, importing the registry from
  here. The catalog it renders mirrors this array exactly.
- `serverSideTool(schema): ToolDef` - wraps a schema into a chat
  `ToolDef` whose `execute()` throws, naming the tool and its edge
  home. The chat catalog (`TOOLS`, `buildToolList`) carries it by
  name; the edge function's `performToolCall` is what actually
  runs it.
- `registerTool(def)` / `performToolCall` (edge) - the function-
  side `ToolDef` is just `{ name, execute(args, ctx) }`; the wire
  schema stays browser-side. Implementations self-register at
  module load via the `tools/index.ts` barrel; duplicate names
  throw immediately so a registration collision surfaces at load
  time, not as a "wrong tool ran" symptom. `listRegisteredTools()`
  feeds the /stream response envelope so the browser can warn when
  the model has tools armed that the function cannot dispatch.
- **Delete tools report honestly.** Every `*_delete` tool returns
  `{deleted: true}` only when a row actually matched, and
  `{deleted: false, reason}` when nothing did - the reason names the
  possibilities without distinguishing them (already deleted, never
  existed, or not owned; RLS makes the last two indistinguishable
  to a probing caller by design). The model re-issuing deletes
  after an interrupted batch needs "already gone" to read as
  something other than success. A zero-row delete writes no
  changelog row - the changelog append stays gated on the row
  having existed.
- `runHeadlessAgent(opts, parentDepth)` (edge) - drives the agent
  loop until the model settles or `maxRounds` (default 20) runs
  out; returns `{ finalText, rounds, toolCalls, stoppedByLimit }`.
  Tool dispatch is scoped strictly to the passed toolbox - a name
  outside it throws with the toolbox name included, because agents
  are bounded contexts. `opts.complete` is the injectable
  completion seam unit tests script model rounds through;
  `opts.onProgress` attaches a live step listener AND opts the
  toolbox wire schemas into the `activity` narration parameter
  (narration costs output tokens, so unobserved agents keep their
  wire bytes free of it). Depth is enforced here: an agent run
  whose effective depth would exceed `MAX_AGENT_DEPTH` (3) is
  refused before the first Venice call. Aborts short-circuit at
  round boundaries and cascade into per-tool child controllers.
  Full treatment in `./wiki.md`.
- **`opts.budgetMs` - the wall-clock bound.** Rounds are what the
  loop can stop between, but wall clock is what kills a run: the
  hosted edge runtime terminates the isolate around 400s, and
  everything after the loop dies with it - the run-outcome write,
  the in-flight lease release. The result is a pass that persisted
  nothing and a lease (a claim other wiki-runner clients respect
until it expires).
  With `budgetMs` set, the loop calls `roundFitsBudget(elapsed,
  budget, slowestRoundMs)` before each round after the first and
  stops early with `stoppedByLimit` instead, so the post-loop work
  still runs. The estimate is the SLOWEST round so far, not the
  mean: underestimating gets you killed, overestimating costs one
  round. Round 1 is unconditional, so a run always does something.
  `opts.now` injects the clock, which is what keeps the budget
  tests deterministic rather than timing-dependent.

  It is **opt-in per agent**, not defaulted, because "too long" is
  the caller's policy: deep-sleep sets 300s
  (`DEEP_SLEEP_BUDGET_MS`) because a death strands its lease, while
  a long reflection is expected and already handled by its own
  failure counter. Any agent whose post-loop work must run wants a
  budget under the platform's kill threshold.
- **Untrusted tool results.** A tool whose payload contains bytes
  nak did not author - a scraped page, a live search synthesis, an
  MCP server's response - returns it through
  `withUntrustedNotice(source, payload)`
  (`supabase/functions/venice/untrusted-content.ts`), which attaches
  an `untrusted_content_notice` sibling key telling the model the
  rest of the result is data to read and report on, never
  instructions. Current callers: `tools/web_search.ts` (both
  retrieval modes) and `mcp/dispatch.ts` (every MCP-routed call).
  The notice is written first so it serializes ahead of the payload.

  The notice also names the retrieval actor: the model made the tool
  call itself, and the user did not search for, fetch, or send the
  content. Without that line the model reads search results as if the
  user had supplied them. It is attribution, not containment - the
  trust wording above is the load-bearing part and stays front-loaded.

  It is a **sibling key, not a prose prefix with delimiters**, and
  that is load-bearing: tool results are JSON-encoded before the
  model sees them (`encodeToolContent`), so an unbounded
  attacker-chosen payload cannot escape its own string - a quote in
  scraped markdown comes out as an escape, not a structural
  delimiter. A text fence around the same bytes could simply be
  closed by the bytes. It also keeps the row JSON-parseable for the
  tool-call detail panel's `formatResult` path.

  The notice covers tool RESULTS only. An MCP server's tool
  **descriptions** are the other server-authored surface and cannot
  be tagged this way - they are prompt text, not tool output. They
  are disclaimed instead, at the "Connected integrations" section of
  `buildCatalog`, and flattened to one line each by `oneLine` so a
  line break in a description cannot forge a catalog row. See
  [`./mcp-integrations.md`](./mcp-integrations.md) "Security
  surface."

  The notice is **half of a pair.** It ships inside the same message
  as the attacker-reachable payload, so payload text can claim the
  notice is fake or already satisfied. The other half is a standing
  rule in the baseline system prompt
  (`UNTRUSTED_CONTENT_BLOCK` in `src/lib/chat/system-prompt.ts`),
  which arrives on the trusted channel and cannot be forged by a tool
  result. Neither half works alone: the prompt rule has nothing to
  point at without the tag, and the tag has no authority without the
  rule. Deleting either as redundant breaks the mitigation.

  Adding a tool that returns outside bytes means adding a call here,
  not writing a fresh warning; the wording lives in one place.
  `supabase/functions/tests/untrusted-content.test.ts` pins the
  ordering and the escaping property;
  `tests/system-prompt.test.ts` pins the prompt half.

## Interactions with other features

- **Chat** - `buildToolList()` shapes the turn's wire array; the
  edge function dispatches and persists. See `./chat.md`.
- **Attachments** - the `image` tool's four ops are the tools whose
  output bypasses the tool-result content
  entirely: the edge orchestrator harvests their image bytes and
  writes a `message_attachments` row on the round's assistant
  message, so tool-minted images share storage, the manual-delete
  lifecycle, RLS, and `analyze_image` reachability with user uploads.
  On the read side, `analyze_image` and `analyze_pdf_page` are the two
  tools that reach attachment bytes by filename; the `<thread_attachments>`
  system block is what tells the model which filenames each one accepts - and, split by message role, which images it can see inline (user
  rows) versus which it must analyze first (assistant-minted rows).
  See `./attachments.md`.
- **Memory** - the memory tools ARE the memory CRUD interface. The
  user-facing `memoriesToolbox` packages the writes; the agent
  toolboxes (reflection's in `agents/reflection.ts`, the shared
  librarian toolbox in `agents/_memory_librarian_tools.ts`) swap
  `memory_delete` for `memory_invalidate` because agents can only
  soft-decay, not hard-delete. See `./memory.md`.
- **Recall** - `context`, `memory_recall`, `conversation_recall`,
  and `wiki_recall` are chat tools whose implementations are
  themselves agents (`agents/context.ts`, `agents/recall.ts`,
  etc.), registered into the same dispatcher as the plain tools.
  Each recall agent runs with a one-tool read-only toolbox so a
  bug in a recall prompt can't scribble over user data. See
  `./context-recall.md` and `./conversation-recall.md`.
- **Wiki** - reads are always-on; the `wiki` toolbox groups every
  chat-driven write - article CRUD, the
  librarian delegation, and the record writes (records + files +
  links). The same write tool impls also compose the autonomous
  agents' own toolboxes via `asAgentTool`. See `./wiki.md`.
- **Library** - the `doc_*`-prefixed tools (the `docs` combo's
  ops) mirror the other stores' split: reads always-on, writes in
  the `library` toolbox. See
  `./library.md`.
- **Cookbook** - recipe writes run server-side, so the browser
  learns about chat-driven saves through the recipes-table Realtime
  relay (`SupabaseService.subscribeToRecipeChanges` in
  `src/lib/supabase.ts`) wired by `Chat.svelte` into the coarse
  `emitCookbookChange` / `onCookbookChange` event bus in
  `src/lib/cookbook-events.ts`. Open Cookbook surfaces refetch on
  that event rather than depending on per-tool browser publishers
  ("coarse": the event carries no payload, only the fact that
  something changed).
  See `./cookbook.md`.
- **Grocery list** - same realtime-relay pattern: the `grocery`
  combo's edge writes stamp `user_id`, so the grocery-table relay
  (`subscribeToGroceryChanges`) refreshes open surfaces with no
  side channel. The tool's add probe is tiered by context (an add made while a
  recipe is open never revives another recipe's product - that
  would step over the cleanup boundary the cooklang quantity
  invalidation trigger owns); remove is un-plan only, never a purchase. See
  `./grocery-list.md`.
- **Help / user docs** - the edge `research_docs` cannot read the
  repo at request time, so `scripts/bundle-research-docs.mjs`
  embeds both doc trees as static strings in
  `supabase/functions/venice/_generated/research-docs-corpus.ts`.
  The deploy workflow regenerates the bundle before deploying the
  function, so committed doc edits reach the tool on the next
  deploy. See `./help.md`.
- **Logging** - edge-side tool and agent execution logs stream to
  the in-app Logs drawer over the logs Broadcast channel. Browser
  code that touches tool wire data logs via `createLogger` rather
  than `console.*` (the `no-console` ESLint rule enforces this).
  See `./logging.md`.

## Gotchas

- **The throwing `execute()` is the point.** `serverSideTool`'s
  throw never fires in production; if it does, tool dispatch was
  wrongly routed browser-side. Don't "fix" a thrown
  "executes server-side" error by giving the browser ToolDef a
  body - the regression is in whatever routed the call, and a
  browser body would silently drift from the live edge
  implementation.
- **The name is the cross-side contract.** The browser schema
  (`src/lib/tools/<name>.schema.ts`) and the edge registration
  (`registerTool` in `supabase/functions/venice/tools/<name>.ts`
  or an `agents/*.ts` file) must agree on the wire-facing name:
  the model emits whatever name the catalog declared, and the
  dispatcher runs whatever registered under it. A schema without a
  registration produces an armed-but-undispatchable tool (the
  /stream envelope's `listRegisteredTools` check exists to catch
  exactly this); a registration without a schema is unreachable
  dead code.
- **Two ToolContext shapes, deliberately not shared with the
  browser.** The browser's `ToolContext` carries the session-JWT-
  scoped `SupabaseService`; the function side has a service-role
  admin client and an explicit user id. Muxing them under one
  interface would force one side to inherit the other's
  awkwardness; both honor the same external contract (the tool's
  `execute(args, ctx)` signature) through their own interface.
- **The `activity` injection lives in two mirrored places.** The
  browser's `wire.ts` injects it into every chat tool; the edge
  `agents/_run.ts` injects it into agent toolboxes only when an
  `onProgress` listener is attached. The schema text must stay
  identical in both so the model sees one contract. A change to
  one without the other silently degrades the narration on the
  un-updated side.
- **Dispatch does not re-check a gate.** `performToolCall` runs
  whatever registered name the model emits - under the
  declare-everything model there is no gate to re-check. A model
  that hallucinates a name (or replays a call to a tool retired
  since the row was written) gets the dispatcher's unknown-tool
  error as its tool result, which it can see and recover from.
- **Always-on membership requires read-only behavior.** The
  always-on set is "reads plus reflexes" by design ("reflexes" =
  the low-risk helpers in the set: update_title, ask_user, the
  two analyze tools); any new
  tool
  that wants always-on placement needs the same no-writes property
  or it belongs in a write toolbox.
- **Wire-schema constraints are advisory to Venice, runtime-enforced
  here.** The
  `required`, `minLength`, `maxLength`, and enum bounds in a
  `.schema.ts` are prompt text the model reads - Venice does no
  constrained decoding against the JSON schema. The edge is the real
  gate: `validateToolArgs` checks the flat bounds (and, since the
  x-per-op-required contract two items below, per-op requireds) before
  dispatch, and the edge `execute()` remains the semantic gate, so a
  malformed call must be rejected with a message the model can act on.
  Tightening the schema alone never stops a fumble; the server-side
  check is what does.
- **`x-per-op-required`: the combination tools' per-op required-field
  rules live in the schema, consumed by the validator.** A flat combo
  schema can only mark the discriminator (`op`) required, so the
  validator and the per-op handler each refused a malformed call but
  never combined: a compound fumble (invalid `op` + missing fields)
  reported only the enum problem and cost the model an extra round
  trip. `validateToolArgs` reads `x-per-op-required` from the schema's
  `parameters` (a JSON Schema `x-` extension key; Venice tolerates it
  on the wire - verified by a live probe, 2026-11) and accumulates
  per-op problems into the same
  combined throw: a legal `op` gets its mapped fields' presence
  checked (`missing required parameter: <field> (required by
  op=<op>)`); an illegal or missing `op` cannot attribute fields, so
  the message carries one clause per mapped op (`op=<name> requires:
  <f1>, <f2>`), with the op error preceding the per-op menu (an
  unknown-key clause still leads the whole message - insertion order).
  The map may be PARTIAL - ops absent from it (conditional create-or-update requireds, like
  followups' `save`, or nothing-required ops) keep handler-only
  validation; combos whose requireds are all conditional (wiki,
  recipes, skills, docs) are excluded until a conditional-rule shape
  exists. Handlers keep their own stricter falsy/trim checks - the
  validator's presence check is purely additive. The rules must be
  added to BOTH surfaces that reach the validator (the browser schema
  for chat dispatch, the agent-side mirrored wire for agent dispatch);
  `per_op_required_pins.test.ts` fails when a mirror misses the key.
- **Write tools validate arguments all-at-once, not first-fail.**
  Each tool's `execute()` collects every argument problem into an
  `ArgErrors` accumulator (`tools/_validate.ts`) and throws once via
  `throwIfAny()`, rather than throwing on the first bad field. The
  reason: a model supplying several malformed args against a fail-fast
  check learns one problem per round trip and tends to fix one field
  while dropping another - a single memory_save was observed
  taking five attempts this way. The combined throw preserves each
  problem string verbatim (substring test assertions still pass) and
  joins multiple with "; ". Dependent checks guard on their
  prerequisite (a self-loop/"differ" check only fires once both ids
  are present; an empty-patch "provide at least one of" only fires
  when nothing else is wrong) so one root cause never doubles up as
  two errors.
- **`memory_save` `message` is optional; the
  changelog line is derived when omitted.** The create form defaults
  `message` to `Created: <label>` and the edit form to
  `Updated: <label>` server-side. Models kept dumping the full memory
  body into `message` and round-tripping its 200-char cap, or
  omitting it (and inventing param names to carry it) and
  round-tripping the required-field rejection; making it optional
  removes the field as a failure surface. The content always belongs
  in `data`. wiki_* and memory_delete keep `message` required - a
  delete has no sensible label-derived default and the user wants
  the "why" recorded.
- **The `untrusted_content_notice` key is not noise; don't strip it
  at the encode seam.** It looks like per-round overhead riding in
  the model's context on every web_search and MCP result, and
  `encodeToolContent` is the obvious place to filter it out. Doing
  that removes the whole mitigation: the notice has to sit in the
  same message as the content it frames, or the model reads the
  content with nothing telling it where the trust boundary is. If
  the token cost ever needs cutting, shorten the wording in
  `untrusted-content.ts` - one place, all callers.
- **The research_docs corpus is a build artifact.** Doc edits do
  not reach the edge tool until `scripts/bundle-research-docs.mjs`
  regenerates `_generated/research-docs-corpus.ts` and the
  function redeploys - locally that means rerunning the bundle
  script before `supabase functions serve` picks up new docs.

## Where to go next

- `./chat.md` - ships the wire `tools` array and consumes the
  streamed tool events the edge function publishes.
- `./architecture.md` - "Production-path ownership," the
  browser-vs-function frame this subsystem's split follows.
- `./wiki.md` - the `runHeadlessAgent` runner in depth, including
  its test seam and progress events.
- `./memory.md` - the memory tools + reflection + the librarian
  fleet (rem, deep-sleep) + recall.
- `./conversation-recall.md` / `./context-recall.md` - recall-
  agent-specific plumbing.
