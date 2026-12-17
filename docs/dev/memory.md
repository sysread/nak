# Memory

Long-term memory: the `memories` table, the `memory_*` CRUD
tools (search / get / create / update / reaffirm / doubt / relate /
unrelate / invalidate / delete), the top-level `memory_recall`
tool, the reflection agent that writes memories after
conversations settle, and the recall agent that reads them
during live conversations. One coherent feature with a store,
a writer, and a reader, plus a **volitional layer** the chat
model can manipulate intentionally (confidence nudges and a
relation graph).

## Two layers: subconscious vs volitional

The memory feature now has two layers that coexist in the same
store:

- **Subconscious** - what the reflection agent writes in the
  background. Emergent and cross-thread; the chat model can read
  these memories but not write them. Historically the whole
  feature.
- **Volitional** - what the chat model manipulates mid-turn via
  `memory_reaffirm` / `memory_doubt` (confidence nudges) and
  `memory_relate` / `memory_unrelate` (graph edges). Explicit,
  inspectable, LLM-editable. Retrieval now surfaces a qualitative
  confidence tag (`[corroborated]` / `[hedged]` / `[shaky]`) and
  outbound relations alongside each matched memory so the LLM
  sees its own uncertainty and the graph it's been building.

A third, sibling subsystem - the **memory-topics worker** - tags
each memory with a short flat set of topic strings so the
Memories drawer can filter by topic. The shape mirrors the thread
topics worker exactly; the implementation deltas (different
eligibility predicate, different prompt) live in
[`./topics.md`](./topics.md) under "Memory topics" rather than
duplicating the description here.

Samskara (Nak's instinct-forming feature - see `./samskara.md`)
is separate from memory: zero shared tables or RPCs. Both
features inject their content into the system prompt
independently.

## Role in the app

Every turn the main chat model can call `memory_recall` to pull in
relevant memories; on an hourly cron cadence, the venice edge
function's reflection sweep reads settled threads and decides whether
to write, update, or invalidate memories based on what it saw. The
store lives in each user's own Supabase; the writes happen through
the same tool harness the main chat uses.

From the user's perspective this is the Memory feature documented
in `docs/user/memory.md`. The dev side has five moving parts:

1. **The store** - `memories` table, RLS-scoped, with a pgvector
   `embedding` column populated asynchronously.
2. **The writer** - the reflection agent runs in the venice edge
   function on the hourly sweep, reads settled threads end-to-end,
   and uses a write-scoped subset of the memory tools.
3. **The reader** - the recall agent runs in the venice edge
   function, inline in the tool dispatch when the main model
   invokes the `memory_recall` tool. Read-only.
4. **The librarians** - rem and deep-sleep, the two tidy-up
   passes, also in the venice edge function. Hourly pg_cron
   sweeps drive per-user cadences (deep-sleep 3h, rem 12h); the
   Memories panel's manual buttons trigger the same review cores
   on demand.
5. **The browser** - `src/screens/Memories.svelte` (panel) plus
   `src/components/MemoryList.svelte` (sidebar) plus
   `src/lib/memories-store.svelte.ts` (shared rune). Reached as a
   sibling drawer tab next to chats / recipes / journal; the URL
   keys are `?drawer=memories` for the tab and `?memory=<id>` for
   the focused memory. The sidebar owns the search input and a
   label-only row list; clicking a row sets `route.memory` and
   the panel renders that one card in detail with full inline
   edit / save / delete / reaffirm / doubt / relate UX. Both
   surfaces read from the shared store, so sidebar keystrokes
   filter the listing and panel-side mutations are reflected on
   the sidebar without a refetch. Wraps the shared
   `searchMemoriesSemantic` helper plus the `updateMemory` /
   `deleteMemory` Supabase methods. Human-only; offers hard
   delete but no invalidate (that stays an agent/assistant
   affordance).

   History note: the browser started as a modal opened from a
   footer bookmark icon and a Settings -> AI button. Both went
   away when memories graduated to a sibling tab; the URL key
   flipped from `?modal=memories` to `?drawer=memories`. The
   panel briefly rendered every memory as a list of cards before
   switching to the current single-card detail view (parallel to
   Cookbook); a panel full of cards on a wide viewport buried
   the row the user actually came to read.

## Files

- `src/lib/memories.ts` - the shared `searchMemoriesSemantic`
  helper. Owns the embed-pad-RPC + ILIKE merge pipeline (embed
  the query, zero-pad the vector to 2048 dims, run the RPC, merge
  in the ILIKE text matches) for the browser surfaces (the
  Memories panel and the opening-recall gather - the recall done
  at the start of a conversation, defined in
  `./prompt-augmentation.md`). The function-side `memory_search` tool mirrors the
  same pipeline; keep the two in step so a human and the model
  can't disagree on what "search a memory" means.
- `src/lib/tools/memory_*.schema.ts` - the browser side of every
  chat-facing memory tool (search / get / create / update / delete /
  reaffirm / doubt / relate / unrelate / recall). Schema-only
  `serverSideTool` registrations: the browser ships the wire
  `tools` array and the venice function dispatches. No memory
  tool executes in the browser.
- `supabase/functions/venice/tools/memory_get.ts` - by-id fetch of
  one memory (`{found, memory: {id, label, data, confidence,
  created_at, updated_at}}`), the read-only drill-down behind the
  recall block's memory citations. Parallel to `conversation_get` /
  `wiki_get`; always-on, b-strict (b-strict = the service-role
  client bypasses RLS, so every query filters `user_id`
  explicitly).
- `supabase/functions/venice/tools/memory_*.ts` - the tool
  implementations. Invalidate halves confidence; delete
  hard-removes; reaffirm +0.5 cap 10.0 and doubt x0.7 no floor,
  matching the `reaffirm_memory_confidence` /
  `doubt_memory_confidence` RPCs; relate/unrelate manage the
  graph (self-loops rejected at the tool boundary, duplicate
  edges collapse to a no-op on the unique constraint). b-strict
  throughout: the service-role client bypasses RLS, so every
  query stamps or filters `user_id` explicitly.
- `supabase/functions/venice/agents/recall.ts` - the recall
  agent plus the registered `memory_recall` ToolDef. Inline in
  the chat turn's tool dispatch, read-only (memory_search only),
  returns a structured JSON note. Side effect: upserts a
  `memory_conversation` row per surfaced memory (each row records
  which memory co-occurred with which conversation) - the
  co-occurrence hint queue that rem, the memory librarian's light
  pass, consumes as work items.
- `supabase/functions/venice/agents/reflection.ts` - the reflection
  agent. Exports `runReflectionSweepTick(adminClient)`; runs
  write-scoped (side effects = memory tool calls) and returns a
  per-tick drain summary. Its prompt instructs TIMELESS memories - no "this session",
  no write-date narration, no first-person AI self-logging - because a
  body that stamps when it was written reads back later as if it
  referred to the conversation recalling it (the row's `created_at` already records when it
  was learned). `__test.REFLECTION_PROMPT` pins that guidance.
  Reflection also carries the follow-up verbs (list / create /
  update / close - deliberately not dismiss) as the backstop that
  keeps a settled thread's follow-ups from stalling; see
  [`followups.md`](./followups.md) for the reconcile contract and
  the single-background-writer rule.
- `supabase/functions/venice/agents/deep_sleep.ts` - the memory
  librarian's slow-wave consolidation pass. Per run it picks the
  longest-unvisited memory as the seed, embeds it, fetches the
  top-4 cosine neighbors above 0.80 via
  `search_memories_by_embedding_scored`, and runs the agent on
  the seed + neighbors batch (skipping the model call entirely
  when the seed has no neighbors above 0.80 - a "lonely" seed).
  The neighbor count is sized against the hosted
  edge wall clock rather than the prompt budget - the agent works
  the batch pair by pair, so rounds grow much faster than rows, and
  a seed + 8 batch was observed running past the limit and getting
  killed mid-flight (no outcome persisted, and the run's lease -
  its claim on the work, held in the DB - stayed stranded until
  its TTL expired). The batch size lowers the ODDS of that; what BOUNDS it is
  `DEEP_SLEEP_BUDGET_MS` (300s), passed to `runHeadlessAgent` as
  `budgetMs`. The loop stops before starting a round it estimates
  will not fit and returns `stoppedByLimit`, so the post-loop
  outcome write and lease release still run - a partial pass
  instead of a silent death. See `docs/dev/tools.md` for the
  loop-level mechanism. A budget-stopped pass stamps only its SEED
  visited (`visitStampIds`), not the whole batch: the queue still
  advances so a slow neighborhood can't wedge the sweep by being
  re-picked forever, but neighbors the agent never reached stay
  queued instead of being retired as reviewed. The agent decides per pair whether to
  consolidate, relate, or leave. Marks the entire batch visited
  after a successful run so the next sweep moves on. Exports
  `runDeepSleepSweepTick` (cron path) and `runDeepSleepManual`
  (Memories-panel path).
- `supabase/functions/venice/agents/rem.ts` - the memory
  librarian's associative integration pass. Per run it drains up
  to 3 eligible conversations from `memory_conversation` (oldest
  first), fetches the batch of memories the recall agent surfaced
  on each, and runs the agent on batches of 2+ (smaller batches
  are marked processed without a Venice call). Primary mode is
  `memory_relate`; rare consolidations handled via the same
  toolbox. Marks the conversation's rows processed after a
  successful run. Exports `runRemSweepTick` and `runRemManual`.
- `supabase/functions/venice/agents/_memory_librarian_tools.ts` - the toolbox shared by both librarian passes
  (`buildMemoryLibrarianToolbox`: consolidate, reshape, search,
  relate/unrelate, invalidate, doubt, conversation_search - deliberately no create / update / reaffirm) plus the shared
  in-flight guard helpers (`claimMemoryLibrarianInflight` /
  `releaseMemoryLibrarianInflight`).
- `supabase/functions/venice/tools/memory_reshape.ts` - the
  librarian's framing-only content rewrite: change a row's label/data
  to strip encoding-time poison ("this conversation", write-date
  narration, first-person AI self-logging) WITHOUT changing facts or
  confidence. Mechanically the save tool's edit form minus its
  message-and-changelog obligations: a distinct
  tool so the librarian's "reframe, don't generate" boundary stays
  legible (the librarian toolbox never carries the save tool). Logs an
  `update` changelog row; the embedding-clear trigger re-embeds the
  cleaned text. The rem / deep-sleep prompts scope it to de-poisoning,
  so memories heal over time rather than relying on the retrieval
  path masking unclean text forever (see [`context-recall.md`](./context-recall.md) -> "Keeping
  the store clean").
- `supabase/functions/venice/tools/memory_consolidate.ts` - the
  librarian's content-write primitive (wire schema lives with the
  toolbox above; not reachable from reflection or the main chat).
  Wraps the `consolidate_memories` RPC which atomically
  rewrites the survivor's content + confidence (max of the two
  inputs, NOT a bump), halves the loser's confidence, redirects
  `memory_conversation` rows from loser to survivor, and
  redirects `memory_relations` edges (dropping self-loops and
  duplicates).
- `src/lib/agents/memory-librarian-run.svelte.ts` - the
  navigation-stable singleton holding the manual-run UI state
  (pass / steps / result / error). Subscribes to the per-user
  `agent-runs:<userId>` Broadcast channel BEFORE POSTing
  `/rem-run` or `/deep-sleep-run`, filters events on the runId it
  minted, and survives the Memories panel unmounting on a drawer
  tab switch.
- `src/lib/memory-events.ts` - window-level event bus the
  browser's memory surfaces use to notify each other of writes.
  Fired by the panel's direct edits, by the manual librarian
  strip on a finished run, and by the realtime subscription
  relaying server-side writes (see the Chat entry under
  "Interactions with other features").
- `src/components/MemoryChangelogPanel.svelte` - the Memories
  tab's default surface when no memory is selected (suppressed
  while a librarian confirm/progress strip is up, gated by
  `librarianStripVisible`, so the button-triggered form isn't
  competing with a full history list). Renders `memory_changelog`
  newest-first with cursor-paged "Load more", clickable entry
  labels (fetch + upsert the row into the store, then
  `navigate({ memory })`), and a live refresh on `onMemoryChange`.
  Parallel to `WikiChangelogPanel.svelte`.
- `src/lib/ui/memory-changelog-panel.ts` - pure UI-behavior
  primitives for the panel (`PAGE_SIZE`, `kindLabel`,
  `formatChangelogStamp`, `canOpenMemory`, `isExhausted`).
  Parallel to `src/lib/ui/wiki-changelog-panel.ts`.
- `src/lib/ui/memory-librarian.ts` - step-list bookkeeping
  primitives the Memories panel uses to render the manual-run
  progress strip, plus the strip's display copy (pass info
  including the confirm strip's Run submit label, the progress
  heading, its aria-label, and the step-status glyphs).
  Unit-tested at `tests/memory-librarian-ui.test.ts`.
- `src/screens/Memories.svelte` - human-facing browser, panel
  side. Mounted in the chat shell's main column when the
  `memories` drawer tab is active; sibling of `Cookbook.svelte`
  / `Journal.svelte`. Renders exactly one memory at a time - the row whose id is in `route.memory`. With no selection
  shows the `MemoryChangelogPanel` (the tab's default surface,
  hidden while a librarian strip is up); the leftmost top-bar
  button (a `triggerChangelog` $bindable, ahead of the two
  librarian-pass buttons) jumps back to it by deselecting the open
  memory and dismissing a finished librarian strip. With a
  selection that's not in the active search results shows a "clear
  the search to find it" hint. Owns the inline edit /
  save / delete / reaffirm / doubt / relate UX - the edit and
  delete flows now require a one-line change message that lands
  in the changelog, mirroring the tools' `message` param - plus
  the `+
  Relate` candidate picker (debounced semantic search of its
  own). Reads results and relations from `memoriesStore`;
  mutations call the store-level helpers (`patchMemoryRow`,
  `removeMemoryRow`, `addRelationEdge`, `removeRelationEdge`)
  so the sidebar re-renders without a refetch. Confirmed
  delete also clears `route.memory` so the panel doesn't dwell
  on a row that no longer exists. Composition-only: every
  display decision delegates to `src/lib/ui/memories.ts` (see
  that entry).
- `src/lib/ui/memories.ts` - pure UI-behavior primitives for the
  panel side of the browser: body-surface selection
  (`memoriesBodySurface` - the precedence cascade including the
  librarian-strip suppression rule and its selected-card
  exception), the per-card action-status vocabulary
  (`MemoryActionStatus`, busy/done/settled predicates, button
  captions, the done/error notice), edit / delete / relation
  form validation (`memoryEditError`, `changelogMessageError`,
  `relationNoteError`), the duplicate-edge error sniff, and the
  card's formatters (`relativeTime`, `confidenceTooltip`,
  `confidenceChipLabel`, `panelEmptyMessage`). Also owns the
  panel's domain sentinels (`MAX_LABEL_CHARS`,
  `MAX_RELATION_NOTE_CHARS`, `RELATION_KINDS`,
  `SIMILAR_MEMORIES_LIMIT`, `ACTION_DONE_LINGER_MS`).
  Unit-tested at `tests/memories.test.ts`.
- `src/components/MemoryList.svelte` - human-facing browser,
  sidebar side. Search input bound to `memoriesStore.query`
  with a 200ms debounce around `runMemoriesSearch`. Each row
  shows `label + classifyMemoryConfidence` chip and an
  `.active` marker when its id matches `route.memory`. Clicking
  a row calls `navigate({ memory: id })` and (on mobile) closes
  the drawer. An infinite-scroll sentinel (`use:infiniteScroll`)
  at the list tail pages the browse list - shown only when
  `memoriesStore.hasMore`, which is forced false during a search.
  Composition-only: the `SEARCH_DEBOUNCE_MS` tunable and the
  empty-state message decision live in the primitives module
  next door.
- `src/lib/ui/memories-list.ts` - pure UI-behavior primitives
  for the sidebar listing. `SEARCH_DEBOUNCE_MS` (shared with
  the recipe / wiki drawer tabs) and `emptyMessage(query)`
  (picks between the "No matches." search-empty reading and
  the cold-account "No memories yet. They accumulate as you
  chat." explainer). Topic filtering runs server-side via
  `topicsFilterClause`, so this module deliberately carries
  no client-side topic predicate. Unit-tested at
  `tests/memories-list.test.ts`.
- `src/lib/memories-store.svelte.ts` - shared reactive state
  (`results`, `relations`, `loading`, `loaded`, `error`,
  `query`, `offset`, `hasMore`, `loadingMore`) plus
  `runMemoriesSearch`, `loadMemoriesFirstPage`,
  `loadMoreMemories`, `patchMemoryRow`, `removeMemoryRow`,
  `addRelationEdge`, `removeRelationEdge`. `runMemoriesSearch`
  dispatches on the query: an empty query routes to the
  paginated browse list (`loadMemoriesFirstPage`, served by
  `listMemoriesPage` most-recent-first), a non-empty query runs
  the capped semantic search and forces `hasMore` false.
  `loadMoreMemories` appends the next offset page and merges its
  relation edges into the existing map. Owns the AbortController
  for the in-flight semantic search so rapid typing doesn't fire
  one embedding request per character.
- `supabase/schema.sql` (memory section + reflection section +
  the "Cadence gates + run coordination for the two librarian
  agents" block) - table shape, triggers, RLS policies,
  reflection claim columns on `threads`, the librarian cadence
  columns + global claim RPCs + shared in-flight guard, and the
  `nak-rem-sweep` / `nak-deep-sleep-sweep` pg_cron dispatches.
- `supabase/functions/tests/memory_librarian.test.ts`,
  `memory_librarian_behavior.test.ts`,
  `memory_consolidate.test.ts` - Deno suites: toolbox-composition
  and prompt invariants for both passes, behavioral coverage
  (cadence, guard, retry stamping) driven through the runner's
  completion seam, and the consolidate tool's RPC contract.

## Entry points

- **`memory_recall` tool call** - main model invokes it mid-turn;
  the venice function's tool dispatcher (`performToolCall`) runs
  the registered ToolDef in `agents/recall.ts`, which spawns a
  headless read-only tool loop on the fast tier (the smaller,
  cheaper model tier reserved for auxiliary calls). Returns a
  structured JSON output the tool encodes as the `role='tool'`
  message payload for the next round.
- **Reflection sweep (the only driver)** - pg_cron job
  `nak-reflection-sweep` (hourly, minute 27) pg_net-POSTs
  `/reflection-sweep` -> `runReflectionSweepTick`, which drains the
  day-gated queue one thread at a time: claim the most-overdue
  eligible thread across ALL users
  (`claim_next_thread_for_reflection_sweep`, SECURITY DEFINER; the
  day boundary comes from the thread owner's timezone stored on
  the profile row), reflect it, claim the next - until the queue is empty, the per-tick cap (5 threads) is hit, or
  the tick's 180s time budget for claiming threads is spent; the next
  hourly tick resumes. Reflection deliberately does NOT ride the
  chat turn's waitUntil tail (unlike the curation units and
  samskara): the
  fixed cadence gives the user a predictable window to edit or
  retry a settled conversation before reflection reads it, and the
  strictly sequential drain keeps at most one reflection agent
  writing to the store per tick. Claim mutual exclusion is the
  per-thread claim RPC (each cycle uses a fresh random holder id);
  no `worker_leases` row is involved, and overlapping ticks simply
  claim different threads. The dev shim ticks this route too.
- **Reflection attempt cap** - the sweep claim counts
  ATTEMPTS at claim time (`threads.reflection_attempt_msg_id` +
  `reflection_attempt_count`): three claims against the same
  terminal message and the thread stops being offered, until a new
  conversation turn changes the terminal message and refreshes the
  budget. Counting attempts rather than failures is load-bearing: a
  run killed by the invocation wall clock never reaches an error
  handler, so a failure counter would miss exactly the deaths that
  need bounding (a measured ~9-minute reflection cannot fit the
  hosted ~400s window; without the cap the hourly sweep would
  re-claim such a thread forever). A successful mark resets the
  count.
- **Librarian cron sweeps** - pg_cron jobs `nak-rem-sweep`
  (hourly, minute 17) and `nak-deep-sleep-sweep` (hourly, minute
  47) read vault secrets and pg_net-POST `/rem-sweep` /
  `/deep-sleep-sweep` with the service-role bearer ->
  `runRemSweepTick` / `runDeepSleepSweepTick`. Each tick claims
  the most-overdue eligible user via the global SECURITY DEFINER
  RPC (`claim_next_user_for_rem` / `claim_next_user_for_deep_sleep`),
  which stamps the per-user cadence column BEFORE the run and
  gates on the `memoryLibrarianEnabled` Settings toggle. In local
  dev, `scripts/dev-backfill-cron.mjs` ticks both routes.
- **Librarian manual runs** - the Memories panel's moon
  (deep-sleep) and shuffle (rem) buttons ->
  `librarianRun.start()` in `memory-librarian-run.svelte.ts` ->
  `SupabaseService.runDeepSleep` / `runRem` -> `POST
  /deep-sleep-run` / `/rem-run` (user JWT) with a client-minted
  runId. **Detached** like the wiki librarian (`docs/dev/wiki.md`):
  the route (`detachedManualRunHandler`) returns `{accepted:true}`
  and runs under `EdgeRuntime.waitUntil`, so a long pass can't draw
  the gateway 504; `librarianRun.start` awaits the outcome through
  `awaitDetachedRun` (subscribe-before-POST on the per-user
  `agent-runs:<userId>` channel, resolve on the terminal `result`
  event; the channel is refcounted per user inside
  `subscribeToAgentRunProgress`, so a rem run overlapping a wiki
  librarian run in the same tab keeps receiving events after the
  other run's teardown). `start`'s `finally` marks every still-pending step with a
  terminal status (`settleTrailingPending(steps, error ? 'error' :
  'ok')`) - which is
  load-bearing whenever the `result` event never arrives (the
  inactivity backstop firing, a dropped channel, the edge function
  killed mid-flight). A pending row renders a spinner. Without the settle pass, the
  strip would animate forever under a header already reading
  "finished" beside a red timeout error. The wiki strip's
  `finalizeLibrarianSteps` is the same guard. Run liveness for every
  client is the shared
  `memory_librarian_inflight_expires_at` lease, watched via
  `memoryLibrarianLease` (`agents/inflight-lease.svelte.ts`,
  realtime off the `profiles` row), reflecting scheduled background
  passes too. Following the wiki librarian's pattern (see `./wiki.md`): the
  top-bar
  launchers stay ENABLED (they're navigation - they open the confirm
  strip), and the lease instead disables the confirm strip's **Run**
  submit and renders a "running in the background" spinner when a pass
  is in flight elsewhere. That spinner and the progress strip's
  in-flight step row both render `<SleepSpinner>` - three Z's with a
  brightness wave travelling up them, where the wiki strip uses the
  plain `<AsciiSpinner>` bar; the contrast is how you tell the
  memory strip and the wiki strip apart at a glance
  (`docs/dev/components.md`); settled step rows render `stepIcon`'s
  check/cross, which is why that helper's domain is the two settled
  statuses only. A third spinner sits at the BOTTOM of the step list
  whenever the run is live and the last row is already settled
  (`showsRunTail`, `src/lib/ui/librarian-run-tail.ts`, shared with the
  wiki strip). Without it the strip freezes visibly between a tool row (which arrives
  already in its settled state, since the event carries its
  outcome) and the next `thinking` event, which users read as a dead run,
  especially when the last row is a failed call and the agent is
  actually mid-retry. A collision still folds into a `busy`
  result. Manual runs never touch the cadence stamps. Run OUTCOME
  recovers across a reload the same way the wiki librarian's does: the
  detached handler writes a `{ runId, source, finishedAt, result }`
  envelope to `profiles.memory_librarian_last_run_outcome` (one column
  for both passes; `source` names rem vs deep-sleep), and
  `memoryLibrarianOutcome` (`createLastRunOutcomeWatcher`) reads it on
  mount + watches the profiles realtime UPDATE. A `$effect` in
  `Memories.svelte` bridges the watched outcome into
  `librarianRun.applyOutcome`, which re-renders the result strip via
  `outcomeToMemoryDisplay` (guarded by the store's `displayedRunId` so a
  live run isn't clobbered). The outcome column is a sticky last-value
  with no expiry, so the bridge also guards on age: `recoveredOutcomeUpdate`
  skips an outcome that finished longer ago than
  `MAX_RECOVERED_OUTCOME_AGE_MS` (10 min) via `recoveredOutcomeIsFresh`
  (`$lib/ui/manual-run-recovery`, shared w/ the wiki librarian's recovery
  bridge). Without that bound every cold app load would resurface the last
  run's strip, burying the changelog default surface
  behind a stale "Rem finished" card. A fresh realtime outcome (a run
  finishing while the tab is open) has `finishedAt ~= now`, so it always
  passes.
- **User memory CRUD through the assistant** - user asks "what
  do you remember about me?" or "forget that I liked X"; the
  main model calls `memory_search` / `memory_save` /
  `memory_delete` through the normal tool flow.
- **Memories browser** - the **Memories** drawer tab next to
  chats / recipes / journal. Tab pick navigates to
  `?drawer=memories` and lazy-loads via `runMemoriesSearch` if
  the store hasn't fetched yet. Sidebar (`MemoryList.svelte`)
  owns the search input; panel (`Memories.svelte`) owns the
  inline edit / delete / reaffirm / doubt / relate UX. Both read
  the same `memoriesStore`. The store searches via
  `searchMemoriesSemantic` (same helper the tool uses) and edits
  via `SupabaseService.updateMemory` / `deleteMemory`. No tool
  harness involved - the user has their own session-scoped
  supabase client, so RLS is already in force.

## Data model

- **`memories` table** (full definition in schema.sql).
  Key columns:
  - `id`, `user_id`, `label`, `data`, `created_at`, `updated_at`
  - `embedding vector(2048)` - padded from the 384-dim native
    gte-small embedding (see `padEmbeddingForStorage` in
    `models.ts` for why)
  - `embedding_model text` - records which model produced
    the vector; a future rotation reselects stale rows by
    `where embedding_model <> $current`
  - `embedding_claim_holder`, `embedding_claim_expires` - per-row
    claim for the embeddings backfill
  - `confidence real default 1.0` - starts at 1.0 on create
    (a fresh save accepts an optional initial value in [1.0, 10.0]).
    Everything else that moves confidence:
    - `memory_invalidate` halves it (reflection-only, x0.5).
    - `memory_reshape` rewrites content only and does NOT change
      confidence.
    - chat-side `memory_save` accepts an optional direct
      confidence set in [1.0, 10.0], for correcting a value that
      is outright wrong. Reflection's mirrored schema deliberately
      omits that parameter, so background agents move confidence
      only through the graded levers.
    - the `memory_reaffirm` lever calls
      `reaffirm_memory_confidence` (+0.5 cap 10.0) and
      `memory_doubt` calls `doubt_memory_confidence` (x0.7, no
      floor).
    - The `bump_memory_confidence` RPC exists in the schema but is
      currently unreferenced - no tool calls it.
    - Search floors at 0.05 and applies a log boost so
      corroborated memories rank higher.
    - `classifyMemoryConfidence` in `src/lib/memories.ts` is the
      single source of truth for the qualitative-tag thresholds
      (>=5.0 corroborated, >=1.5 neutral/no-tag, >=0.5 hedged,
      <0.5 shaky).
- **`memory_relations` table** - directed edges on the graph.
  Columns: `id`, `user_id`, `from_memory_id`, `to_memory_id`,
  `kind`, `note`, `created_at`. `kind in
  ('supports','contradicts','generalises','specialises')` as a
  check constraint. Unique constraint on `(user_id,
  from_memory_id, to_memory_id, kind)` collapses duplicate
  inserts. Both FKs have `on delete cascade`, so deleting a
  memory cleans up all its edges (in and out) automatically.
  Indexed on `(user_id, from_memory_id)` and `(user_id,
  to_memory_id)` for forward and reverse traversal.
- **`get_memory_relations(p_ids uuid[])` RPC** - the retrieval
  primitive the opening-recall, `memory_search`, and
  `Memories.svelte` paths all share. Returns outbound edges for
  the supplied ids, joined to the target memory's label / data /
  confidence fields, RLS-scoped by `auth.uid()` through the
  underlying tables.
- **Trigger `clear_memory_embedding_on_change`** - nulls
  `embedding`, `embedding_model`, and both claim columns when
  `label` or `data` changes. Ensures an in-flight backfill save
  can't land a now-stale embedding.
- **RLS policies** - all four (select / insert / update / delete)
  are `auth.uid() = user_id`. No cross-user read is possible
  via the publishable key.
- **`threads.last_reflected_msg_id`** - progress pointer for
  the reflection queue. A message id (not a timestamp) is the
  pointer because ids are stable across clock skew and
  terminal-assistant-detection is a straightforward query.
- **Reflection claim columns** - `threads.reflection_holder_id`
  and `threads.reflection_claim_expires_at` are the mutual-
  exclusion primitive for the server-side reflection path.
  The claim-RPC pair (`claim_next_thread_for_reflection_sweep` /
  `mark_thread_reflected_if_claimed`) uses a fresh random holder
  id per call; there is no `worker_leases` row for reflection.
- **`memories.last_librarian_visit_at timestamptz`** - per-row
  "when did deep-sleep last visit this neighborhood." Picked
  oldest-first (nulls first) as the seed for the next cycle.
  Trigger `clear_memory_librarian_visit_on_change` resets it on
  label/data change (so a memory whose text moved re-enters the
  pool); confidence-only nudges leave it alone.
- **`memory_conversation` table** - `(memory_id, conversation_id,
  user_id, last_seen_at, last_processed_at)` with unique on
  `(memory_id, conversation_id)`. The recall path upserts on
  every recall (memories the recall agent surfaced during a
  conversation are evidence of co-occurrence). Rem's
  eligibility predicate is
  `last_processed_at is null or last_processed_at < last_seen_at`.
  Cascade on delete from both `memories` and `threads` (the
  `conversation_id` column references `threads`; "thread" and
  "conversation" name the same thing here). Merge-on-
  consolidation handled in the `consolidate_memories` RPC.
- **`profiles.deep_sleep_last_run_at`,
  `profiles.rem_last_run_at`** - per-user cadence gates,
  mirroring `wiki_librarian_last_run_at`. Stamped by the global
  SECURITY DEFINER claims `claim_next_user_for_deep_sleep` /
  `claim_next_user_for_rem` (EXECUTE locked to `service_role`),
  which pick the most-overdue eligible user and stamp inside the
  claiming UPDATE - BEFORE the run, so a crashed run waits out
  the interval instead of retrying hot. Eligibility gates on
  `settings->>'memoryLibrarianEnabled' is distinct from 'false'`,
  the same string-compare-on-purpose shape as the wiki sweeps (a
  boolean cast could wedge the all-users sweep on one malformed
  value).
- **`consolidate_memories(survivor_id, loser_id, label, data)`
  RPC** - the librarian's atomic content-write. Sets survivor
  confidence to `greatest(survivor, loser)` (preserves stronger
  evidence; does NOT bump), halves loser, redirects
  `memory_conversation` rows and `memory_relations` edges, drops
  self-loops and unique-constraint duplicates from the
  redirected edges. Single transaction; no client-side
  coordination needed.
- **Shared in-flight guard** - `profiles.memory_librarian_inflight_holder` /
  `memory_librarian_inflight_expires_at`, taken via
  `claim_memory_librarian_inflight` and released via
  `release_memory_librarian_inflight` (atomic holder + 600s TTL,
  same shape as the wiki librarian's). ONE guard covers both
  passes and all four entry paths (two sweeps + two manual
  routes), so a rem run never overlaps a deep-sleep run for the
  same user regardless of how either started. The TTL unwedges a
  guard a crashed run left behind; release is holder-checked.
- **Realtime publication membership** - `memories` is a member of
  the `supabase_realtime` publication. Every agent that writes
  memory rows (reflection, the librarians, the chat tools) runs
  server-side, so an open Memories panel learns about writes
  through the browser's `postgres_changes` subscription rather
  than an in-page event.
- **`memory_changelog` table** - append-only audit trail of
  content-affecting mutations, parallel in shape and intent to
  `wiki_changelog`. Columns: `id`, `user_id`, `memory_id`
  (`on delete set null` so a hard delete doesn't take its history
  with it), `kind in ('create','update','delete')`,
  `label_at_change` (snapshot so a row whose memory was deleted
  still reads without a join), `message` (commit-style, 1-200
  char CHECK mirroring `MAX_MEMORY_CHANGELOG_MESSAGE_CHARS` in
  `src/lib/memories.ts`), `created_at`. Index on `(user_id,
  created_at desc)` for the panel's newest-first cursor paging.
  RLS is select + insert only - no update/delete policy.
  **What gets logged**: create / update / delete (from the
  volitional tools and the user's direct edits in
  `Memories.svelte`) plus librarian `memory_consolidate`, which
  records an `update` on the survivor with an auto-generated
  "Merged X into this" message. **What does NOT**: confidence-
  only operations (reaffirm / doubt / invalidate / the reflection
  auto-bump) and relation edges - they'd swamp the "what did I
  learn / forget / revise" signal with nudge churn. Writes are
  best-effort: a failed changelog insert never rolls back the
  mutation that already landed. Surfaced by
  `MemoryChangelogPanel.svelte` (the Memories tab's default
  no-selection surface) via `supabase.listMemoryChangelog`.

## Contracts

Every tool `execute` below runs function-side (the venice
function's `performToolCall` registry, or an agent toolbox built
from the same shared tool-port interfaces); the browser carries
only the wire schemas.

- `memory_save.execute({ label, data, message })` - create form (no id): inserts.
  The trigger nulls the embedding; the backfill embeds it on its
  next pass. `message` is required (commit-style) and appends a
  `create` changelog row.
- `memory_save.execute({ id, label?, data?, message?, confidence? })`
  - edit form: patches by id. Writes the changed fields and
  relies on the trigger to null the
  embedding if either text changed. Optional `confidence` sets the
  stored value directly ([1.0, 10.0]; exposed in the chat schema only,
  not reflection's mirror - see the column note above). `message` is
  optional (defaults to `Updated: <label>`) and appends an `update`
  changelog row. Subject to the body-length budget below.
- `memory_invalidate.execute({ id })` - halves confidence via
  `decay_memory_confidence` RPC. Not destructive. No changelog
  entry (confidence-only).
- `memory_delete.execute({ id, message })` - hard delete.
  User-directed only; the reflection agent's toolbox excludes
  this tool. `message` is required; snapshots the label before
  deleting and appends a `delete` changelog row (with
  `memory_id` null).
- `memory_consolidate.execute({ survivor_id, loser_id, label,
  data })` - librarian-only merge. Appends an `update` changelog
  row on the survivor with an auto-generated "Merged X into this"
  message (no `message` param on this tool - the label snapshot
  of the merged-away memory supplies the text). Subject to the
  body-length budget below, keyed off BOTH merge inputs.
- `memory_reaffirm.execute({ id })` - +0.5 cap 10.0 via
  `reaffirm_memory_confidence`. Gentler than the reflection
  agent's bump (+1.0). Returns `{id, confidence}` post-bump.
- `memory_doubt.execute({ id })` - multiplies confidence by 0.7,
  no floor, via `doubt_memory_confidence`. Gentler than invalidate's halving.
  Returns `{id, confidence}` post-decay.
- `memory_relate.execute({ from_id, to_id, kind, note? })` - inserts an edge. Rejects self-loops at the wire boundary.
  Duplicate edges (unique-constraint violation) are mapped to
  `{ok:true, already_exists:true, kind}` rather than an error.
- `memory_unrelate.execute({ id })` - deletes an edge row.
  Hard-delete; no soft variant. The `id` is the relation row's
  id, not a memory id.
- `memory_search.execute({ query, limit })` - vector search
  merged with ILIKE. Result shape now includes `confidence`,
  `confidence_tag` (nullable), and a `relations` array per row
  hydrated from `get_memory_relations`. Up to 5 edges per
  source (`SEARCH_RELATION_FANOUT`).
- `memory_recall` (the registered ToolDef in `agents/recall.ts`)
  - settles on a discriminated union:
  `{kind:'none'} | {kind:'note', note:string}`. The tool parses
  the model's JSON and hands it back to the main chat loop as the
  tool result.
- `runRemSweepTick(adminClient)` /
  `runDeepSleepSweepTick(adminClient)` - non-throwing by
  contract; return per-tick outcome summaries (`no-user` /
  `inflight-blocked` / `empty-queue` / `no-eligible` /
  `too-small` / `reviewed` / `error`) that pg_net ignores and the
  dev shim prints. (rem reports `empty-queue`; deep-sleep reports
  `no-eligible`.) The cadence stamp lands at claim time, so a
  tick that ends empty or blocked still consumes that user's
  cadence slot.
- `runRemManual(adminClient, userId, onProgress?)` /
  `runDeepSleepManual(adminClient, userId, onProgress?)` -
  non-throwing; the return value is a result union the HTTP
  routes relay to the caller
  (`ok` / `empty-queue` or `no-eligible` / `too-small` / `busy` /
  `error`). `busy` is the shared in-flight guard's collision
  surface. The `onProgress` hook feeds the panel's live step
  strip (`preparing` / the runner's `thinking` + `tool` /
  `done`); attaching it also injects the `activity` narration
  parameter into the tools' wire schemas, so the sweep paths
  (no listener) stay narration-free.
- `runReflectionSweepTick(adminClient)` - the edge function
  entry point. Drains day-gate-eligible threads (newest message
  on a prior calendar day in the owner's timezone, with >= 2 user
  messages) one at a time up to the per-tick cap/budget. Each
  cycle runs the reflection agent's headless tool loop and stamps
  `last_reflected_msg_id` via a claim-guarded RPC. The agent's
  "answer" is whatever `memory_*` tool calls it made; the final
  text is discarded. Non-throwing; returns a per-tick summary
  (`reflected` / `claimLost` / `emptySlice` counters plus what
  stopped the drain).

## The body-length budget (non-growth rule)

`supabase/functions/venice/tools/_memory_data_budget.ts` owns one
rule that every content-write path shares:

> A write may not push a memory body past
> `MAX_MEMORY_DATA_CHARS` (2500), and a *rewrite* may not make a
> body longer than it already is.

Formally the budget is `max(MAX_MEMORY_DATA_CHARS, current
length)` - keyed off the row being rewritten for the save tool's edit form /
`memory_reshape`, and off the longer of the two inputs for
`memory_consolidate`.

**Why.** Memory bodies ride inline into the context-recall
gather (the priming block context-recall assembles; see
`./context-recall.md`) - `CONTEXT_MEMORY_LIMIT` rows, verbatim,
on the
live turn's critical path, re-sent on every recall trigger (see
[context-recall.md](./context-recall.md)). The gather caps ROW
COUNT, which does nothing about bytes. Measured against a real
store, the top-6 gather shipped ~19k chars per recall while the
p75 body was only ~2286 chars, because the rewrite verbs ratchet:
they run on a cadence (the librarians revisit rows, reflection
refines them per turn) and an LLM asked to "refine" or "clean up" a
body reliably returns something slightly longer. Rows that had been
rewritten averaged 3341 chars against 1441 for rows only ever
created, and the confidence boost in
`search_memories_by_embedding` then selected exactly those inflated
rows into the gather.

**Why headroom rather than a flat ceiling.** A legacy row written
under the old 8000-char cap must not be wedged. It can still be
reframed or refined at its current size - it just cannot grow.
Forcing a hard truncation would also put `memory_reshape` in
conflict with its own contract, which forbids dropping facts.
Condensing those rows back under the ceiling is the librarians' job
(their wire-schema descriptions ask for it), not something a
validation error should demand in one shot.

**Deliberate divergence:** the embed-side truncation in
`supabase/functions/_shared/embed-input.ts` stayed at 8000 and must
NOT be synced down. Lowering it would re-embed every legacy row
longer than 2500, because the stored embedding was computed from
the untruncated body, making a row's vector depend
on when it happened to be embedded - the exact ranking drift that
file's preamble warns about.

The browser edit path mirrors the rule via `memoryDataBudget` in
`src/lib/ui/memories.ts`, so the Memories panel's textarea
`maxlength` and counter grant the same headroom.

### Shrinking what is already oversized

The budget only forbids growth - it never compels shrinkage, and a
rewrite of a 6000-char row may legally return 5999. Bringing legacy
rows back under the ceiling is the librarians' job, driven by a
graded per-row signal rather than a blanket instruction:

| tier | body length | what the librarian is told |
|---|---|---|
| `ok` | <= 2500 | nothing at all - no annotation |
| `trim` | 2501-5000 | tighten it if you are reshaping anyway; not worth a rewrite alone |
| `condense` | > 5000 | worth a rewrite for its own sake |

`memoryLengthTier` / `memoryLengthHint` in
`tools/_memory_data_budget.ts` own the boundaries. The `condense`
threshold is `2 * MAX_MEMORY_DATA_CHARS`, so it tracks the budget if
that is ever retuned.

Three details are load-bearing:

- **A healthy row gets NO annotation**, not `hygiene: 'ok'`. Absence
  is the signal. Annotating all ~360 within-budget rows would invite
  the librarian to rewrite short memories that were never a problem,
  spending model calls and risking fact loss for nothing.
- **The hint states the row's actual character count.** `memory_search`
  returns bodies, not sizes, and a model cannot judge length by eye - a
  prompt saying "shorten rows over 2500 chars" without supplying the
  number asks for something models are bad at.
- **Both hints repeat the no-fact-loss rule**, and `condense`
  explicitly says to leave a genuinely fact-dense row long. Shrink
  pressure without that guard pushes the model to drop facts to hit a
  number, against `memory_reshape`'s own contract.

The annotation attaches in `agents/_memory_librarian_tools.ts`
(`librarianMemorySearch`), NOT in `memory_search` itself: that tool is
shared with the main chat and reflection, neither of which carries
`memory_reshape`, and a "this wants condensing" note in front of a
caller that cannot act on it is noise on a hot path.

**This is opportunistic, not guaranteed.** Healing depends on the
librarians visiting a row and choosing to tighten it. Measured on a
real store, 93 of 95 over-budget rows had been written to within 90
days, so the opportunity is frequent - but a row that is genuinely
dense should and will stay long.

### Measuring it: changelog size deltas

`memory_changelog.chars_before` / `chars_after` record the body length
either side of every content write, which is how "is the ratchet
actually fixed, and are the librarians condensing anything" becomes
answerable after the fact rather than inferred. The history panel
renders the delta as a chip (`memorySizeDelta` in
`src/lib/ui/memory-changelog-panel.ts`).

- **NULL means unknown, 0 means empty**, and the UI depends on the
  difference. NULL is a row written before the columns existed; 0 is a
  create's before-size or a delete's after-size. Coercing NULL to 0
  would render an unrecorded size as an empty body.
- **`chars_before` is always THIS memory's prior length**, including for
  a consolidation, where the entry lands on the survivor.
  Deliberately not survivor+loser combined: if the columns held
  a combined value with per-kind semantics, summing the columns
  across rows would double-count.
- **One read serves two consumers.** `readMemoryDataLengths` is called
  once per write and feeds both the budget check and the before-stamp.
  It is id-keyed rather than a bare list precisely so consolidate can
  pick out the survivor.
- **The backfill only anchors the latest entry per memory.** Every
  `data` mutation writes a changelog row, so a surviving memory's most
  recent entry describes the body it carries right now - exactly
  recoverable. Older intermediate sizes were never stored and stay NULL.
  The statement in `schema.sql` is idempotent via a `chars_after is
  null` guard.

## Interactions with other features

- **Chat** - the main model invokes `memory_recall` as a tool
  mid-turn. The venice function's tool dispatcher runs it, the
  recall agent runs inline on the fast tier, the structured
  output becomes a `role='tool'` message, and the main model
  folds the returned note into its reply. The chat screen also
  owns the `memories` drawer tab, the `MemoryList` / `Memories`
  panel pair that render against the shared `memoriesStore`, and
  the realtime wiring: an effect in Chat.svelte subscribes
  `SupabaseService.subscribeToMemoryChanges(userId,
  emitMemoryChange)` so server-side writes flow into the same
  event bus every memory surface already listens on (coarse
  "something changed" with no row deltas, the same rationale the
  wiki changelog event uses). See `./chat.md`.
- **Settings** - the Memory group's single toggle
  (`memoryLibrarianEnabled`) gates the scheduled librarian
  sweeps. Consumed server-side by both claim predicates, so
  flipping it is just a settings write with no worker to start
  or stop. Manual runs ignore it - the user explicitly asked.
- **Tools** - the chat-facing memory tools ride the browser
  registry (`tools/index.ts`) as schema-only `serverSideTool`
  defs; the implementations live in
  `supabase/functions/venice/tools/`. Reflection uses a
  write-scoped subset (search + create + update + invalidate,
  NOT delete, NOT any recall) defined in its agent module; the
  librarians share `_memory_librarian_tools.ts` (consolidate
  instead of create/update). See `./tools.md`.
- **Embeddings** - the server-side backfill populates
  `memories.embedding` on a poll of `embedding is null`. Memory
  search's vector path reads that column; the ILIKE fallback
  covers the "just written, not yet embedded" window. Deep-sleep
  re-embeds its seed through the same gte-small model to query the
  scored neighbor RPC. See `./embeddings.md`.
- **Topics** - the memory-topics curation unit (server-side, in
  the venice function) tags each memory with 1-4 short topic
  strings so the Memories drawer can offer a topic filter. Both
  surfaces (search + filter) share the same
  `searchMemoriesSemantic` pipeline; the filter is an optional
  `selectedTopics` argument that the assistant-facing
  `memory_search` tool doesn't pass (no UI on the LLM side). See
  `./topics.md` under "Memory topics" for the unit shape, the
  schema deltas, and the trigger / claim discipline.
- **Rules** ([rules.md](./rules.md)) - the sibling conduct layer:
  a rule is how Nak treats the user, a memory is a fact about the
  user's world. The routing split is taught in both prompt blocks
  (system-prompt.ts); the store twins the changelog / realtime /
  semantic-search machinery here.

- **Summaries / conversation recall** - separate store (thread
  rows), separate agents. Both run in the venice edge function:
  summary from the completed-chat-turn tail with an hourly sweep
  as catch-up, reflection from its hourly sweep only. Both use
  the same per-row claim-RPC pattern on `threads` but have
  independent claim columns and no shared lease.
- **Logging** - the reflection agent and both librarian passes
  emit breadcrumbs through `createEdgeLogger` (sources
  `reflection`, `rem`, `deep-sleep`), which both writes to the
  Supabase function logs AND broadcasts to the user's `logs:<id>`
  channel so the entries land in the in-app Logs drawer alongside
  browser logs (see `./logging.md` "Edge-to-main relay"). The
  manual librarian runs additionally publish live step events
  over the sibling `agent-runs:<userId>` Broadcast topic
  (`_shared/agent-progress.ts`), same transport and
  flush-before-respond contract as the log relay.
- **Edge function auth** (`./edge-function-auth.md`) - the sweep
  routes are gated on `isServiceRole`; the manual routes on the
  gateway-validated user JWT. The cadence claims are SECURITY
  DEFINER global sweeps locked to `service_role`; the in-flight
  guard pair carries the `coalesce(p_user_id, auth.uid())`
  b-strict escape hatch.

## Gotchas

- **A write tool must not echo `topics`.** The save tool's edit form and
  `memory_reshape` select the row back with `RETURNING`, which runs
  AFTER `clear_memory_topics_on_change` has emptied the column to
  re-queue the row for the memory-topics curation unit. Echoing the
  field therefore reports an empty tag list at exactly the moment the
  model edited the text, and reads as "your tags were dropped" on a
  write that lost nothing - the same false alarm the recipe tools hit
  (see `./cookbook.md`). Both tools leave `topics` out of the select
  entirely; `tests/memory_write_shape.test.ts` asserts on the column
  list, not just the response, so re-adding it to the select fails the
  gate. Selecting it only on the edit form's confidence-only path
  (where the trigger does not fire and the tags do survive) would
  be worse than omitting it: an empty list would then be
  ambiguous - the reader could not tell whether the memory
  genuinely has no tags or whether the edit re-queued it for
  retagging. `memory_search` and
  `memory_get` are the read-back paths. The create form keeps its
  `topics` because an insert never fires the trigger - a new memory
  genuinely has no tags yet.
- **DELETE events need the (id, user_id) replica identity.** The
  `subscribeToMemoryChanges` relay filters on `user_id`, but a
  DELETE's WAL record carries only the table's replica identity - with the default primary-key identity, realtime can't match the
  filter and silently drops the event, so a chat-driven
  `memory_delete` never refreshes an open Memories panel.
  `memories_replident_idx` in `schema.sql` exists solely to put
  `user_id` into the old tuple; dropping it silently degrades the
  identity to NOTHING and breaks DELETE replication. Full rationale
  on the schema block.
- **Invalidate vs delete is load-bearing.** The reflection
  agent's prompt explicitly tells it "use memory_invalidate,
  not memory_delete" and its toolbox doesn't even
  contain delete. Halving confidence is reversible; if new
  evidence re-confirms a memory the agent invalidated, the
  next update can promote it back. Hard deletes are
  user-directed ("forget that I ever liked X") and come through
  the main chat's full tool set.
- **Main chat's `memory_recall` is excluded from every agent
  toolbox.** A reflection agent running `memory_recall` would
  spawn another recall agent - recursion with no purpose,
  because the reflection already has the whole transcript in
  context. The recall agent's own toolbox likewise excludes
  `memory_recall` - no nested recall on its own loop.
- **Pre-recall message trimming.** The recall tool is invoked
  from inside the chat loop, which means at the moment
  `memory_recall` fires, the main model has already emitted an
  assistant row with `tool_calls` on it. That row is in the
  transcript the recall agent would otherwise read, and it
  confuses the agent into re-invoking the same recall it was
  meant to satisfy. The recall agent (`agents/recall.ts`) drops
  any trailing assistant-with-tool_calls row before handing the
  transcript to its model.
- **Embedding dimensions are padded.** The current model
  (gte-small) emits 384 dims; the column is `vector(2048)` for
  future compat. The padding is zero-extension; cosine similarity is
  invariant. If you wire a different embedding source, route it
  through `padEmbeddingForStorage` or it'll hit a shape error
  on write.
- **Memory search vector path ignores invalidated rows by
  threshold, not predicate.** The RPC floors confidence at
  0.05 and applies a log boost; a very-invalidated memory is
  effectively hidden but still on disk. This is intentional - the
  row is recoverable if the agent re-learns the fact - but it
  means "why is this memory not showing up in search"
  can have two answers (unembedded, or invalidated-below-
  threshold).
- **A memory rewrite does not bump confidence.** Content
  edits and confidence moves are independent: the graded levers
  (reaffirm/doubt/invalidate) and the chat-side direct set are the
  only confidence writers, so a no-op rewrite cannot inflate the
  counter.
- **Confidence deltas are per-layer.** Reflection agent uses
  the stronger bump (+1.0) and halving decay (x0.5) because it
  operates on settled evidence; the chat-side reaffirm (+0.5)
  and doubt (x0.7) are mid-turn nudges on a single exchange.
  Do not collapse them without reconsidering the implied
  "evidence strength" of each path.
- **`memory_invalidate` stays alongside `memory_doubt`.** The
  former halves; the latter multiplies by 0.7. Kept as separate
  tools so the reflection agent can act decisively on
  settled-evidence contradictions while the chat model has a
  gentler lever mid-turn. If observation shows the two
  collapse in practice, revisit.
- **`contradicts` edges are stored asymmetrically.** Writing
  `A contradicts B` does not auto-insert `B contradicts A`.
  The LLM chooses whether the relationship is directional.
  Retrieval only traverses outbound edges, so asymmetry
  matters: if both directions should surface, both need to be
  asserted.
- **Relation cycles are legal.** The schema does not enforce
  acyclicity. Opening-recall's bounded traversal (1 hop, cap 5
  fan-out) is what prevents a cyclic graph from blowing the
  priming budget; callers adding deeper traversal must add
  their own cycle-bound.
- **Error-path stamping differs between sweep and manual runs - deliberately.** It reads like an inconsistency; it isn't. A
  SWEEP agent error leaves the work unit unstamped (rem's
  `memory_conversation` rows stay unprocessed; deep-sleep's batch
  stays unvisited) so the next scheduled cycle retries it - nobody is watching, so silent retry is the right failure mode.
  A MANUAL deep-sleep run stamps the batch visited even when the
  agent errors: the seed picker is deterministic
  (oldest-unvisited first), so without the stamp a poison
  neighborhood - one whose batch reliably kills the agent - would
  wedge the button on the same batch click after click. Stamping
  on error costs one skipped neighborhood per cadence slot;
  wedging the button costs the feature. (Manual rem keeps the
  leave-unprocessed shape - its queue is multi-conversation per
  run, so one failing conversation doesn't pin the button.)

  A run that stops on the wall-clock BUDGET is a third ending,
  distinct from both. On every ending, `visitStampIds` stamps the
  seed - and only the seed - as visited. The batch is healthy and merely ran long, so the
  seed retiring keeps the queue advancing (no wedge) while the
  neighbors the agent never reached stay queued rather than
  retiring as reviewed.
- **Cadence stamps land before the run.** The claim RPCs stamp
  `rem_last_run_at` / `deep_sleep_last_run_at` inside the
  claiming UPDATE, so a tick that ends `empty-queue`,
  `too-small`, or `inflight-blocked` still consumes that user's
  cadence slot (deep-sleep 3h, rem 12h). A crashed run waits out
  the interval instead of
  retrying hot; the cost is that a blocked tick still uses up
  that cycle's librarian activity for the user. Manual runs never touch the stamps.
- **One in-flight guard, two passes, four paths.** The shared
  guard means a manual deep-sleep click can come back `busy`
  because a scheduled REM sweep happens to be mid-flight - not
  just another deep-sleep. Intentional: both passes reason over
  the same memory rows, and two agents reshaping the same
  neighborhood concurrently would make conflicting decisions.
- **Tag leakage into the LLM's voice is expected.** The
  qualitative tags (`[corroborated]` / `[hedged]` / `[shaky]`)
  ride inline in the injected memory text on purpose - the
  model's reply voice will pick up hedging cues from them. If
  you're reviewing a PR and see the model suddenly qualifying
  more, that's the volitional layer doing its job, not a
  regression.

## Where to go next

- `docs/user/memory.md` - user-facing version of the same
  story. Useful for framing.
- `./embeddings.md` - the backfill that makes semantic search
  work.
- `./conversation-recall.md` - the sibling recall surface that
  targets thread summaries, not memory rows.
- `./tools.md` - the registry + executor pattern the memory
  tools plug into.
