# Architecture

Nak is a Supabase-powered PWA - a self-hosted AI chat app whose
data lives in your own Supabase project. The browser shell renders the UI and
owns user-triggered single-action work (composer send, rename,
settings change, attachment upload). Long-lived correctness-critical
work - streamed chat turns, tool dispatch, embedding backfill,
attachment expiry - runs server-side in Supabase edge functions, which
hold the project-global Venice API key (Venice is the AI API
provider) and persist their own writes. Both
halves write to the same Supabase tables; the split is by
production-path ownership, not by which table each side touches (see
"Production-path ownership" below).

This page frames the top-level pieces - the boot flow, the phase
state machine, the data layer, the Venice adapter, the
background-job model, and the production-path ownership split - so individual
feature docs have a shared vocabulary to refer back to.

## Framework and build

- **Svelte 5 + Vite.** Runes-based reactivity (`$state`, `$derived`,
  `$effect`). Build is Vite 5; there is no SvelteKit router - the
  single-page shell is `src/App.svelte`, which phase-routes to one
  of three screens.
- **vite-plugin-pwa.** Generates the service worker and Web App
  Manifest. Offline caching is automatic for every bundled asset,
  including the user-facing docs imported via `import.meta.glob`.
- **TypeScript strict.** `src/app.d.ts` pulls in `vite/client` types
  so `import.meta.glob` is typed; `tsconfig.json` paths `$lib/*` to
  `src/lib/*`.
- **Entry point:** `src/main.ts` mounts `App.svelte` onto `#app`.

## Phase state machine

`src/lib/state.svelte.ts` is the facade (`$lib/state.svelte`) over
`src/lib/app-state/` - `root.svelte.ts` holds the single reactive `app`
object every screen reads, `settings.ts` the setters / persistence /
hydration of the server-synced settings blob, and `lifecycle.ts` the phase transitions and
service construction. Three phases:

```text
 loading -------- setup       (no stored config)
          \----- unlocked    (config present + Supabase session live)
```

- `loading` - initial paint only, while `App.svelte` runs its
  session-restore check.
- `setup` - no `nak:config:v2` key in localStorage. Renders
  `Setup.svelte` to collect the Supabase URL + publishable key.
- `unlocked` - config is in memory, `SupabaseService` and
  `VeniceClient` are instantiated.
  Renders `Chat.svelte` which gates an internal `<Auth />` screen
  until the Supabase session lands.

`activate(config)` is the load-bearing transition: it stores the
config, instantiates the services, seeds the settings defaults, and
flips phase to `unlocked`. Sign-out doesn't leave `unlocked` - the screen renders `<Auth />` until the next sign-in - so there's
no separate "locked" phase any more. `resetForSignOut()` clears the
in-memory profile/system-prompt state so the previous account's
preferences don't bleed into a sign-in-as-someone-else.

## Session lifecycle

`src/lib/config.ts` owns the `nak:config:v2` localStorage blob - plaintext JSON with the Supabase URL + publishable key. There is no
master password and no encrypted-at-rest envelope: the publishable
key is RLS-safe (every policy is `auth.uid() = user_id`), the
project URL is not a secret, and the Venice API key is project-
global and held server-side in `app_config`. The browser never
holds the Venice key.

The Supabase auth session itself (the JWT) is owned by
`supabase-js`'s own auth client and persists via its own storage
(`localStorage['sb-<project>-auth-token']`). The browser is signed
in until the user explicitly signs out or the refresh token
expires.

`src/lib/session.ts` keeps a tab-scoped pointer to the
last-active thread id in `sessionStorage` so a refresh re-opens the
same conversation. Cleared on sign-out by the `signOut()` handler
in Chat.svelte; the localStorage config stays so signing back in
re-uses it without going through Setup.

The full writeup lives in `./auth-session.md`.

## Data layer - SupabaseService

`src/lib/supabase.ts` is the single class every UI surface and
background agent uses to
hit the user's Supabase project - a **facade** (~1.5k lines) whose
methods delegate one-for-one to per-domain slice modules. Scope
covers auth, settings, the Venice edge-function proxies, threads,
messages, memories, cookbook, wiki, documents, agent runs, realtime
subscriptions, samskara, and bias; the class preamble carries the
banner-grouped directory - grep a banner name to jump to its block.

The layout:

- **Row types** live in `src/lib/supabase/types/<domain>.ts`,
  re-exported through `$lib/supabase` so consumers keep a single
  import surface.
- **Query implementations** live in plain-function modules at
  `src/lib/supabase/<domain>.ts` (samskara, settings, venice-proxy,
  threads, topics, memories, cookbook, recipe-records, wiki,
  wiki-records,
  wiki-sources, agent-runs, documents, messages, realtime, bias).
  Each function takes the shared `SupabaseClient` as its first
  argument and keeps the name of the facade method that delegates to
  it, so grep hits the implementation, the delegate, and every call
  site under one token. Call sites never change
  (`app.supabase.<method>()` throughout), and the slices are
  unit-testable against a stubbed client without constructing
  `SupabaseService`.
- **Shared helpers**: `SupabaseError` in `src/lib/supabase/error.ts`;
  the cross-domain query builders (topics filter, the two ILIKE
  pattern builders, base64 decode) in
  `src/lib/supabase/query-utils.ts`. Both are internal to the data
  layer.
- Slices that need the signed-in user call the shared
  `getSession(client)` helper in `src/lib/supabase/session.ts`
  rather than reaching back into the class - the facade imports
  the slices, so a slice importing the facade would create a
  cycle. `session.ts` sits alongside `error.ts` and
  `query-utils.ts` as a cross-slice helper.

Only auth/session methods (which own the client's auth surface) and
the `listIntents` straggler (waiting on an intents slice) remain
inline in the facade. UI code should not import slice modules
directly - the facade is the API. New query wrappers go in the
owning slice module with a delegating method on the class.

Security posture: the browser connects with the **publishable key**. Every
table has RLS enabled, and every policy is `auth.uid() = user_id`
(or a join via `threads`). The publishable key is safe to ship; the
secret key (service-role-class) never reaches the browser. The same file
comments this at the top - the comment is load-bearing.

### Conversation-recovery synthesis on read

`listMessages` runs every result through
`synthesizeRecoveryMessages` (`src/lib/conversation-recovery.ts`)
before returning. This walks the message list and inserts in-memory
recovery rows wherever the wire shape is invalid. Three failure
modes covered:

- Trailing `tool` row with no follow-up assistant, which trips
  "Unexpected role 'user' after role 'tool'" the moment the next
  prompt is appended.
- Trailing `assistant`-with-tool_calls whose results never landed,
  which trips "Not the same number of function calls and responses".
- Mid-conversation partial fan-in - an `asst_with_tool_calls` whose
  tool block is short by one or more results, followed eventually
  by another user/assistant turn. (Fan-in: the tool-call block and
  its results must arrive as a matched set.) The failure is the
  same call-count mismatch as above, just buried in the transcript
  instead of at the end. Arises when the
  chat-loop crashed (or the device went offline) between persisting
  some-but-not-all tool rows and persisting the assistant follow-up.

The walk visits every `asst_with_tool_calls`, reads the consecutive
tool block that follows, fills in synthetic rows for any
unanswered `tool_calls[].id`, and inserts a recovery assistant
whenever the resulting tool block runs into a non-assistant message
(or end of conversation). It's naturally idempotent - a second pass over an
already-healed conversation finds every tool block complete and
inserts nothing.

Synthesized rows carry `synthetic: true` (TS-only - never written
to the DB) and a `RECOVERY_MARKER` HTML comment in their content.
The marker lets the chat-loop's persistence path tell synthetic
rows from real ones; the model treats the comment as scratch
(the same trick the intuition and context-recall priming blocks
use - synthetic content the model reads but the persistence path
ignores).

False-positive posture: the walk only synthesizes when an
`asst_with_tool_calls` has tool_call_ids missing from its
following tool block, OR when a complete tool block runs into a
user turn (which is itself a wire violation). Tool results
matched by id - the walk doesn't care about positional ordering - so parallel tool fan-outs that complete out-of-order pass through
untouched. The full `tests/conversation-recovery.test.ts` file
pins the false-positive guards as load-bearing.

The chat-loop's send path (in `Chat.svelte`) calls
`persistSyntheticRecovery` ahead of the next user-message insert,
which writes the in-memory recovery rows to the DB so the
conversation heals permanently. No other reader persists the
synthesis - it is regenerated on each read until the user
revisits and sends.

The curation units' `condenseForCuration` (in
`_curation_helpers.ts`, shared by summary and thread-topics)
additionally trims the split point via `trimToCompleteTurn` /
`trimToFirstUserOrSystem` from the same module: when a long
thread is split for curation, the cut can land between a tool
result and the next user message, and these helpers move it to a
complete-turn boundary.

## Schema conventions

`supabase/schema.sql` is the single source of truth. It's applied
start-to-finish on every `mise run sync`, so **every statement must
be idempotent** (`create table if not exists`, `drop policy if
exists` + recreate, `do $$` guarded `alter publication`). The rules
at the top of the file are authoritative; the `./build-deploy.md`
page covers how `mise run sync` and the `sync-supabase` CI job
apply it.

Load-bearing patterns the schema uses repeatedly:

- **Columns over migrations.** New per-row state is an
  `add column if not exists`, not a new table. E.g. `threads` has
  grown `archived`, `summary`, plus reflection/
  summary claim columns - no migrations, just idempotent column
  adds. (Thread-level embeddings moved to `thread_chunks`; the old
  `threads.embedding` columns were dropped. The retired
  `tools_enabled` / `toolboxes_enabled` gating columns are queued
  for the same treatment - the drop is deferred one release so the
  previously-deployed frontend, which still writes
  `toolboxes_enabled`, survives the mixed-version window; see
  `supabase/schema.sql`.)
- **Claim-RPC pattern.** Any row a background job might process
  carries `<kind>_claim_holder text` + `<kind>_claim_expires
  timestamptz`. The RPC `claim_next_pending_<kind>` picks the oldest
  unclaimed row via `for update skip locked` and stamps it; the
  save RPC only commits if the claim still belongs to the caller
  (`where claim_holder = $me and claim_expires > now()`). A trigger
  (`clear_*_embedding_on_change`) nulls the claim on user edits so
  a stale in-flight save can't land. This is the concurrency
  primitive the entire background-job subsystem relies on.
- **Partial claim indexes.** Each claim column has a partial index
  where the holder is non-null, so the index stays tiny in steady
  state (0 rows claimed is the common case).
- **Data API grant block.** Supabase stopped auto-granting Data API
  access to new tables in `public` on 2026-10-30. One idempotent
  block at the end of `supabase/schema.sql` grants DML on all
  tables (plus sequences) to the Data API roles, so new tables need
  no grant statements of their own - which only holds while every
  table is created above that block. Enforced by
  `tests/schema-grants.test.ts`. RLS remains the actual security
  boundary.
- **Retired `worker_leases` / browser-worker apparatus.** One row per
  `(user_id, worker_kind)` once implemented the "at most one
  device per worker kind" singleton for the retired browser
  worker fleet. Nothing acquires a worker lease today - per-row
  claims carry all the mutual exclusion - and the old table plus
  its `acquire` / `heartbeat` / `release` RPCs have now been
  dropped from the schema. The only remaining "lease" concept in
  the browser is the per-profile TTL-backed run-liveness watch
  that the manual and scheduled librarian buttons use; it is unrelated to the
  deleted worker-leases system.

## Venice adapter

The Venice API key is project-global and held server-side in the
`app_config` table. Every Venice call (streaming chat, one-shot
chat, text extraction, image generation, billing usage) routes
through the `venice` edge function, which reads the shared key,
talks to Venice, and relays the response. Embeddings are the
exception: they run locally via `Supabase.ai.Session('gte-small')`,
a native ONNX model pre-bundled in the edge-runtime image, with no
Venice key or external API call. The browser never holds the key. The wire shape differs between browser and
edge function:

**Browser side** (`src/lib/venice.ts` and `src/lib/supabase.ts`):

- `VeniceClient.streamChat(req)` - async generator yielding
  `StreamEvent`s (`text`, `reasoning`, `tool_call`, `usage`,
  `citations`, `guard_retry`, `tool_call_response`, `END`,
  control events). Internally posts to the venice edge function's
  `/stream` route with a thread id + anchor-message context (the message the
stream is anchored to, for resume),
  subscribes to the `thread:<id>:stream` Broadcast channel, and
  yields the function-published event union. Used only by the
  main user-facing chat (`chat/loop.ts`).
- `SupabaseService.decide(body)` - the beta decision-models relay
  (`POST /decisions`): one `clef-api` call (Nak's decision-model API route) evaluates
  a JSON state against typed questions and returns `{ model, answers, usage }`
  verbatim. Used by the grocery section classifier
  (`src/lib/grocery-section-agent.ts`), a text-only call.
  The server-side agent fleets (reflection, samskara, curation, bias,
  the recall agents, and both wiki agents - autonomous and the
  per-article manual update - plus intuition's models) run inside the
  venice function and call Venice directly rather than routing through
  this browser method. (Retired.) The old non-streaming chat relay
  (`SupabaseService.complete` / venice/complete) was retired with the
  grocery classifier's move to the decision-models API - no
browser caller needed a chat completion.
- `SupabaseService.embed(req)` - per-query vector. Routes through
  venice/embed.
- `SupabaseService.extractText(file, filename)` - multipart upload
  to venice/text-parser for the per-attachment text extraction. It
  returns a document's TEXT LAYER only; PDFs are additionally
  rasterized in the browser so the model can look at a page (see
  [Attachments](./attachments.md), "PDF page rendering").

All four browser entry points share Venice's wire-body builder via
`buildChatBody(req, streaming)` exported from `venice.ts` - one
source of truth for tools, reasoning_effort, verbosity, web search,
response_format, and the model id. Browser code never sees the
Venice base URL; the function does.

**Function side** (`supabase/functions/venice/`):

- `/stream` - the streaming round chain (one model call plus
its tool dispatches, looped). Owns tool dispatch, output
  guards, persistence, retry/control-channel fan-out. See
  [Streaming and tool dispatch in the venice edge function](./chat.md).
- `/embed`, `/text-parser`, `/usage`, `/models`,
  `/image/generate`, `/decisions` - one-shot relays. `/embed` uses the
  built-in `Supabase.ai.Session('gte-small')` (local ONNX inference,
  no Venice key); the rest relay to Venice.
- `/backfill` - service-role-only, the embedding backfill cron
  target; acks immediately and drains the backlog in the
  background (the same shape as the
  sweep routes - the cron-driven jobs described below).

See [`../../supabase/functions/README.md`](../../supabase/functions/README.md)
for the function-side layout and the Deno-island duplication stance.

Token-usage reporting still requires `stream_options:
{ include_usage: true }` on the request; the function forwards
Venice's trailing `usage` SSE frame as a typed `usage` event and
stores it on the assistant message row at terminal-commit time. The
browser's context-ring indicator reads it back from
`messages.usage`.

Web-search is configured via `venice_parameters.enable_web_search`.
The main chat loop maps the user's `webSearchEnabled` boolean to
`'on'` or `'off'` (not `'auto'` - `'auto'` leaves too many "I can't
access the internet" refusals on the table). Background agents
omit their requests' recall field (set it to `undefined`) so
context recall never inflates search costs.

## Background-job model

There are no browser Web Workers and no browser background
jobs. Every background job satisfies the rule the
de-browser-background-jobs migration set out: **a job that is
not UI-scoped or ongoing-chat-scoped must not depend on a
browser tab being open.** Every background agent (the agent fleet) runs server-side in the
venice edge function on two kinds of trigger:

- **Chat-turn tail** - `getStreamingResponse` registers a
  sequential curation -> samskara chain under
  `EdgeRuntime.waitUntil` after each completed turn. The tail
  is the low-latency driver for work the user notices
  in-session: thread titles, samskara record creation. Reflection is
  deliberately NOT in the chain - memory formation is
  sweep-only so it keeps a fixed, predictable cadence (see
  `memory.md`).
- **pg_cron sweeps** - scheduled jobs that pg_net-POST a
  function route, as the catch-up and maintenance drivers.
  The minute ladder: embed backfill `* * * * *` (every minute, up
  from `*/5` for the gte-small migration drain), bias `:03`, wiki
  `:07`, samskara reap `:13`, rem (one of the two memory-librarian passes) + wiki-records `:17`, rules `:21` (one schedule, two work
  units: the capture worker mines settled conversations into
  pending candidates, then the judging worker's autonomous
  triage of the pending pile), samskara
  sweep `:23`, reflection `:27`, intent-employment `:33`,
  librarian + recipe-image GC `:37`, fork-gc `:43`,
  deep-sleep `:47`, conversation digest `:53`, curation `:57`;
  the evaluation and backfill sweeps poll `*/10`. The authoritative list is the
  schema's `cron.schedule` calls, not this ladder.

Mutual exclusion between a tail and the sweep that backs it up
is the per-row claim columns ("Claim-RPC pattern" above) - no
leases, no locks.

What the browser still owns is UI-scoped: the mood pill, the
Intuition / Recall / Bias diagnostics modals, and the stub row
that reserves the samskara write at end of turn. The priming layers themselves
(intuition, context recall, the samskara cosine fire + compound read,
the bias appendix) moved into `getStreamingResponse`'s priming stage so
they survive a disconnect; the browser only renders their feedback off
the priming events the function publishes. (A fuse is a condition that forces a priming refresh.) On top of
the deterministic fuses (cold / mood-shift / 8-round / 1-hour), a
decision-model gate (`venice/priming/pivot-gate.ts`) fires a
refresh when the conversation's topic pivots semantically, and
vetoes the round-fuse refresh when the cached priming content is
still relevant. The gate makes one `clef-api` decision call per
eligible turn. When the call fails, the gate falls back to the
deterministic verdict and never extends the turn's round limit. See `docs/dev/plans/priming-pivot-gate-plan.md`.

A representative server agent:
`supabase/functions/venice/agents/reflection.ts` fires from the
completed-chat-turn tail, reads one thread that passes the daily eligibility gate (see
`./memory.md`),
and calls the memory tools via a headless tool loop to update
long-term memory. Covered in `./memory.md`. The samskara
formation pipeline (`agents/samskara.ts`, dual tail + sweep
drivers) is the other fully-worked example; see `./samskara.md`.

## Production-path ownership (browser vs edge function)

Both halves of nak are first-class writers to Supabase - the browser
calls `addMessage`, the venice edge function calls
`commit_assistant_message` and the tool-result inserts. The split
between them is **not** "which side touches the database." It's
**which side owns the lifecycle of the work that produces the row**.

Three categories of work:

1. **User-triggered single-action work - browser owns.** Composer
   send, thread rename, recipe edit, settings change, manual
   attachment upload. The production path is one click -> one
   INSERT/UPDATE. A tab crash mid-click is "user retypes"; there
   is no state machine to recover, so the work doesn't need a
   runtime that outlives the trigger.

2. **Work that must survive the tab closing - function owns.** A
   streamed turn that may take 30+ seconds while the user closes
   the tab or background-suspends the PWA. The embedding
   backfill chewing through thousands of rows. Image generation.
   `EdgeRuntime.waitUntil` is the runtime contract these depend
   on - work registered with it survives the request that
   triggered it.

3. **Per-turn priming scoped to the live conversation - function
   owns.** Intuition, context recall, the samskara cosine fire +
   compound read, and the bias appendix all run as the opening stage of
   `getStreamingResponse` (`supabase/functions/venice/priming.ts`
   `runServerPriming`), under the same `EdgeRuntime.waitUntil` as the
   streaming loop, so a tab that closes mid-priming still comes back to
   a fully-primed, finished turn rather than an unprimed or dropped one.
   The browser keeps only the deterministic metadata inputs (user-round
   count, attachment inventory) and the end-of-turn samskara substrate
   stub (`recordSubstrateStub`), neither of which is LLM priming.
   Anything with a longer lifecycle than the turn - the agent fleets,
   the curation units, the samskara formation loop - lives in the venice
   function off the chat-turn tail and the cron sweeps (see
   "Background-job model").

Each row in the database has exactly **one writer-of-record**, set
by which production path birthed it. The shared table is fine
because the granularity at which ownership is unambiguous is the
*row*, not the table. Inventory of who writes what during a chat
turn:

| Row | Writer | Production path |
| --- | --- | --- |
| `messages` (role=`user`) | Browser | Composer send |
| `messages` (role=`user`, status=`draft`) | Browser | The fork-and-edit flow (see `./user-message-editing.md`) inserts a draft row |
| `messages` (role=`user`, draft promotion) | Browser | `promoteDraftMessage` UPDATE clears status to null on send |
| `messages` (role=`user`, edit replacement) | Function | `commit_assistant_message` RPC inserts via `p_replace_user_message_content` |
| `messages` (role=`assistant`) | Function | Venice stream completion via `commit_assistant_message` |
| `messages` (role=`tool`) | Function | Tool dispatch in `performToolCall` |
| `messages` (role=`system`, recovery rows) | Function | Wire-shape repair during a turn |
| `tool_calls` | Function | Round loop in `getStreamingResponse` |
| `attachments` (user upload) | Browser | File picker / paste / drag |
| `attachments` (generated image) | Function | Per-round `attachGeneratedImages` |
| `message_attachment_pages` (rasterized PDF pages) | Browser | `renderPdfPages` at attach time, uploaded on send |
| `threads` (insert) | Browser | New-thread button |
| `threads.title` (manual rename) | Browser | Inline-rename UI |
| `threads.title` (auto-title) | Function | Curation tail after a completed turn + hourly sweep |
| `threads.status` / streaming row state | Function | Round loop terminal kinds |
| `threads.last_error` | Function | Terminal-error path in `getStreamingResponse` |
| `threads.intuition_payload` / `context_recall_payload` | Function | Priming stage in `getStreamingResponse` |
| `threads.bias_active_at_turn` | Function | Bias priming in `getStreamingResponse` |
| `topics`, recipe edits, memory rows, settings | Browser | Direct user action UIs |
| `skills` (panel create/edit/delete) | Browser | Skills panel edits (stamp `last_author 'user'`) |
| `skills` (model CRUD incl. delete) | Function | `skills` combination tool dispatch (stamps `last_author 'assistant'`) |
| `topics` / `summary` derivations | Function | Curation tail after a completed turn + hourly sweep |
| `grocery_products` / `grocery_list_entries` (chat-driven list edits) | Function | `grocery` tool dispatch in the venice function |
| `feedback_reports` | Function | `feedback` tool dispatch (admin-gated; the model creates + reads + governs terminal transitions) |
| `feedback_report_replies` / `feedback_status_transitions` | Function | `feedback` tool dispatch (reply + the close/reopen audit rows; the desk CLI stamps 'desk' transitions) |
| Embedding rows | Function | `pg_cron` + venice `/backfill` |
| `samskaras` / substrate enrichment | Function | Samskara tail + hourly sweep |

The auto-title case is the test of the frame: the same
`threads.title` column has two writers, but they write for
different reasons in different production paths. The function
writes auto-title because it owns the streamed-turn lifecycle
end-to-end (the curation tail runs after the turn commits). The
browser writes manual-rename because it owns the inline-rename
UI. Writer-of-record is a property of the production event, not
the column.

**Heuristic for new work.** Ask: if the tab closed, would losing this state be a correctness
problem? If yes, it belongs function-side.
If no, browser is fine.

See `supabase/functions/README.md` for the function-side
perspective (which functions exist, what each one owns, the
"Deno island" pattern with respect to `src/lib`).

## Where state lives

| Scope | Where | What |
| --- | --- | --- |
| Reactive, in-memory | `app` rune in `app-state/root.svelte.ts` (facade: `state.svelte.ts`) | Phase, services, user defaults, theme, system prompts, web-search toggle |
| Ephemeral per-tab | `sessionStorage` (last-active thread id) | The id the next refresh re-opens; cleared on sign-out |
| Auth session | `localStorage['sb-<project>-auth-token']` | Supabase JWT + refresh token; owned by supabase-js |
| Persistent per-origin | `localStorage['nak:config:v2']` | Plaintext Supabase URL + publishable key (no Venice key) |
| Persistent per-origin | `localStorage['nak:theme:v1']` | Cached theme (non-secret; used by the pre-paint boot script in `index.html`) |
| Per-account, remote | Supabase tables | Threads, messages, memories, profile settings, embeddings - the data plane |
| Per-account, remote | Supabase Storage buckets | User file bytes - chat attachments, Library documents, recipe photos. Tables hold only a `storage_path` pointer; see [File storage](./file-storage.md). |
| Project-global, remote | `app_config` table | Venice API key (read server-side; browser never reads it) + optional model price caps (`max_input_usd_per_m` / `max_output_usd_per_m`, USD per 1M tokens, null = uncapped) + the feedback tool's administrator allowlist (`admin_user_ids`, uuid[]) + the rules sweep's last-tick stamp (`rules_last_sweep_tick_at` / `rules_last_sweep_summary`, written by the venice function, read by the Rules diagnostics page). Written only via the service role (`mise run setup` for key + caps; `mise run admin-grant` for the allowlist; no in-app editor, no write policy). The venice function reads the caps to reject a user-chosen chat model whose live Venice price exceeds them, and reads the allowlist to gate the `feedback` tool at dispatch (per-call re-check - the column is readable by every authenticated account, so it is never trusted client-side). |

A new per-user setting lands in `profiles.settings` (JSONB) without
a schema change. A new per-thread flag lands via `alter table
threads add column if not exists`. A new background-job table
follows the claim-RPC pattern.

## Refactoring lessons

Distilled from the cross-runtime architecture audit; kept because
each one changed how we judge a refactor.

- **`instanceof` checks across a serialization boundary are dead
  code.** An error class thrown server-side crosses the Broadcast
  channel as a plain object and is reconstructed browser-side as a
  generic error instance - class identity does not survive
  transit. Detect by a structured kind/code in the payload (or a
  well-known message prefix), never by `instanceof`. Detection
  signal: `instanceof FooError` where FooError comes from a module
  this runtime only imports for types.
- **When execution of a concern moves across the runtime boundary,
  audit the source runtime for fossils.** The migration can be
  complete on the destination side while the source keeps parallel
  copies of types, constants, and guards that silently diverge.
  Knip (the unused-export detector) cannot catch "used only by dead
code" chains - trace them manually. Detection signal: a file whose docstring claims a
  concern the other runtime now owns, with a single production
  import.
- **Not every long block should be extracted.** A block deeply
  coupled to its enclosing function's state - many closed-over
  variables, shared closures - is one concern that happens to be
  long. Extracting it trades a readable flow for a grab-bag
  parameter interface. Extract when the signature would read as a
  coherent object; leave it inline when it would read as
  "everything the block happened to need."

## Where to go next

- `./frontend-organization.md` - the UI-primitives /
  Svelte-composition split. How to decide which layer a
  change belongs in.
- `./components.md` - the Svelte components `Chat.svelte` and
  friends compose.
- `./chat.md` - the chat loop and the UI that drives it.
- `./auth-session.md` - the full session lifecycle picture.
- `./embeddings.md` - the server-side embed backfill and the
  claim-RPC pattern in its canonical form.
- `./memory.md` - reflection, the memory-writing job that fires
  from the edge function's chat-turn tail.
