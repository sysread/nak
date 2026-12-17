# Embeddings

The pipeline that turns memories, conversation transcripts,
recipes,
wiki articles, and samskara observations into embeddings
(vectors describing meaning) so semantic search works.
(Samskara is Nak's instinct-forming feature; its raw observations
are one of the embeddable sources.)
Backfill (turning `embedding is null` rows into vectors) runs
server-side: a `pg_cron` schedule POSTs to a route on the `venice`
edge function every minute, and the function does the work.
The browser still triggers query embeddings synchronously at
each call site (the call goes through the function - see Role
below). This doc covers both halves plus the per-row claim
protocol the backfill consumes rows through (each row is
"claimed" - stamped with a claim holder and expiry - before the
work starts, so two workers never embed the same row).

## Role in the app

A memory that's just been written is `embedding is null`; so is a
thread chunk the rechunk job (the conversation-recall curation
unit that re-slices transcripts) just rewrote, and the
same for recipes, wiki articles, and substrate rows (the raw
per-turn observations samskara forms instincts from). A `pg_cron` job
fires every minute, POSTs to the edge function's `/backfill`
route, and the function acks immediately, then - detached, under
`EdgeRuntime.waitUntil` - claims pending rows across every
registered source, embeds them with the built-in gte-small model,
and writes them back under a claim guard - all server-side, no open
tab required.

Embeddings are produced by `Supabase.ai.Session('gte-small')`, a
native Rust ONNX runtime pre-bundled in the edge-runtime Docker
image. No external API call, no Venice dependency. The model emits
384-dim vectors, zero-extended to the 2048-dim storage column by
`padEmbeddingForStorage`. Cold start (model load) takes ~7s on a
fresh worker; warm inference is ~100-180ms per call. The edge
runtime's 2s CPU-time budget per isolate caps the backfill batch at
6 rows per invocation (see Timing below for the sizing).

Downstream: `memory_search`, `conversation_search`, and the
drawer searches (the search boxes in the app's drawer panels)
run cosine-similarity against these vectors. Unembedded
rows are covered by ILIKE fallbacks on the search side, so a just-
written memory is never invisible - just semantically under-ranked
until the next sweep catches up (at most ~1 minute).

The other direction - embedding a *search query* to run cosine
search - also runs on the function: the browser call site calls
`venice/embed` synchronously and the function runs inference. `SupabaseService.embed`
calls `venice/embed`, which runs the query through
`Supabase.ai.Session('gte-small')` and returns a single vector
synchronously. Browser callers (`memory_search`,
`conversation_search`, the drawers, context recall) keep the same
`{ model, input } -> { data: [{ embedding }] }` request/response
shape they had against `VeniceClient.embed`; the only change at the
call site is which client handle they hold.

## Files

- `supabase/functions/_shared/local-embed.ts` - the
  `Supabase.ai.Session('gte-small')` wrapper. Module-scoped session
  persists across requests in the warm window. Exports `localEmbed`,
  the `string -> number[]` function all embed callers use.
- `supabase/functions/venice/index.ts` - the edge function.
  `/embed` is the thin per-call proxy (one vector for a query);
  `/backfill` is the cron target that acks `{accepted:true}` and
  runs the server-side drain detached. Service-role-only on
  `/backfill`.
- `supabase/functions/_shared/backfill.ts` - `runBackfill`, the
  claim -> embed -> pad -> save orchestration. I/O-free (injected
  deps) so it unit-tests offline. Also holds the ported
  `padEmbeddingForStorage` and the model constant (`EMBEDDING_MODEL`).
- `supabase/functions/_shared/embed-input.ts` - per-source text
  composition (which columns, soft boundary, char caps) plus the
  `EMBED_SOURCES` registry mapping each source to its claim RPC,
  save RPC, and input builder. Ported from the old browser adapters;
  kept in TS so truncation stays character-identical (same UTF-16
  units) to historical rows.
- `supabase/schema.sql` - the `claim_next_pending_*` /
  `save_*_embedding_if_claimed` RPCs (now `security definer` global
  sweeps; see below), the `clear_*_embedding_on_change` triggers,
  the `nak_trigger_embed_backfill()` dispatcher, and the `pg_cron` /
  `pg_net` setup block.

## Entry points

- **`pg_cron` -> `nak_trigger_embed_backfill()`** - every minute,
  the job calls the trigger function, which reads the `project_url`
  and `service_role_key` Vault secrets and `pg_net.http_post`s to
  `/functions/v1/venice/backfill`. No-ops if the secrets are
  unseeded, so an un-provisioned project simply doesn't backfill.
  The every-minute cadence (up from every 5 minutes) was set when
  the model
  switched from Venice's hosted bge-m3 to local gte-small
  inference, to drain the backlog of rows needing re-embedding
  under the new model; once that drain completes, the cadence can
  be relaxed.
- **`handleBackfill` in the function** - authenticates the caller
  with the shared service-role bearer check (both the legacy
  service-role JWT and the modern `sb_secret_` key; see
  `_shared/service-role-auth.ts`), acks `{accepted:true}`
  immediately, and drives `runBackfill` detached over every
  registered source, bounded by a batch cap (6 rows) and a time
  budget (30s) per invocation. The schedule resumes the drain next
  tick. (The source count is whatever `EMBED_SOURCES` holds at
  runtime - do not trust a number quoted here.)
- **`runBackfill(deps, opts)`** - round-robins one claim attempt per
  source per pass; embeds and saves whatever it claims; stops when a
  full pass claims nothing (queue drained), the cap or budget is
  hit. (Local inference has no rate limits; that stop
  condition is vestigial from the old Venice-hosted backend.)

## Data model

### Per-row claim

This is the mechanism the backfill drains through, unchanged in shape
from the browser era - only the driver moved. Each source row carries
`embedding_claim_holder` + `embedding_claim_expires`. The
`claim_next_pending_*` RPCs use `for update skip locked` to atomically
pick one row and stamp it with the invocation's holder id + a 120s
claim TTL. The save RPC only commits if the claim still belongs to the
caller (`where claim_holder = $me and claim_expires > now()`). A
trigger nulls the claim columns (and the embedding itself) on user
edits, so an in-flight save can't land a stale vector. The claim TTL
outlives a single invocation, so two overlapping ticks can't both save
the same row.

### SECURITY DEFINER global sweep

The `claim_next_pending_*` / `save_*_if_claimed` RPCs are
`security definer` and sweep **every member's** pending rows with no
`auth.uid()` filter - cron has no user session, so a user-scoped
`security invoker` RPC (their original shape) would match nothing.
Because they now run as the owner and ignore user scoping, **the
EXECUTE grant is the security boundary**: each is revoked from
`public`/`anon`/`authenticated` and granted only to `service_role`.
Leaving them open to `authenticated` would let any signed-in member
claim and read another member's row text. The edge function (service
role) is their only caller.

### Padding

The gte-small model emits 384 dims; the column is `vector(2048)` for
forward compat. `padEmbeddingForStorage` zero-extends. Cosine
similarity is invariant under zero-extension. The function pads
(rather than the SQL) so one code path owns the transform and the
stored shape is always the same.

### Timing

- Cron cadence: every minute (`* * * * *`).
- Per-invocation bounds: 6 rows or 30s, whichever first.
- The 6-row cap is set by the edge runtime's 2s CPU-time budget per
  isolate, and the sizing assumes a COLD isolate: the edge
  runtime retires (kills and rebuilds) an isolate that spends
  more than 50% of its CPU budget, ~1s here, so
  consecutive ticks never share a warm worker and every tick pays
  the bundle parse plus the ~7s model load before the first
  inference. At the typical ~100ms of CPU per gte-small
  inference, 6 rows fit inside the 1s line with margin (the
  180ms worst case would not - the cap is set by the typical
case, and a tick that overshoots is handled below).
- Row claim TTL: 120s. No rate-limit back-off (local inference
  has no rate limits); a rare budget overshoot strands the
  unfinished rows until the TTL lapses, and a later tick (at
  most 2 minutes after the overshoot) re-claims them.

## Worker-fleet coordination (retired)

The cross-tab Web Lock + Supabase `worker_leases` + heartbeat
model is gone: the browser worker fleet retired, and every
background job coordinates through per-row claims instead (see
[`./architecture.md`](./architecture.md), "Background-job model").
The schema keeps only an idempotent teardown block that drops the
`worker_leases` table and its RPCs on databases that ever had
the lease-era schema applied.

## Contracts

- `EMBED_SOURCES[i]` - per-table descriptor: `name`, `claimRpc`,
  `saveRpc`, and `buildInput(row)`. Adding an embeddable table is one
  registry entry plus its claim/save RPC pair in schema.sql.
- `runBackfill(deps, opts): Promise<BackfillSummary>` - `deps`
  injects `claim(sourceIndex)`, `embed(input)`, and `save(...)`; the
  summary tallies embedded / rejected / no-embedding / errors /
  rate-limited / duration. Never saves a claimed row twice;
  treats a
  `false` save as a normal skip.
- `claim_next_pending_*(p_holder_id, p_ttl_seconds)` - returns the
  next claimed row's raw columns or no rows. `save_*_if_claimed(...)`
  - returns true if the write landed (claim still ours), false if we
  lost the row. False is not an error.

## Interactions with other features

- **Memory** - `memories` is one of the backfill sources. The  `clear_memory_embedding_on_change` trigger reselects edited rows.
  `memory_search`'s vector path reads `memories.embedding`; ILIKE
  fallback covers unembedded rows. See `./memory.md`.
- **Rules** - the `rules` source (added with the rules feature):
  the embed input is the situation text VERBATIM (the fire path
  matches user-message embeddings against it, and the tool's
  create-time dedup check embeds the same text the save wrote -
  any composition would split the space; the
  samskara-predictions verbatim lesson). The situation-edit
  trigger nulls the vector and the rule silently stops firing
  until the next drain - accepted, stated in `./rules.md`
  Gotchas.
- **Summaries** - no longer an embedding input. `threads` used to be
  a source, vectorizing `title + summary`; that column and its
  trigger are gone. Summaries survive as the text a search hit shows
  the model, not as something retrieval ranks on. See
  `./summaries.md`.
- **Conversation recall** - `thread_chunks` is the source behind
  every conversation search: the transcript sliced into
  embedding-sized pieces, ranked per chunk and aggregated to threads
  by best match. Unlike every other source it is fed by a curation
  unit (rechunk) rather than by a column trigger, because its
  input is the thread's messages (the transcript text) rather
  than any single column on `threads`. See
  `./conversation-recall.md`.
- **Cookbook** - `recipes` is a source so the drawer's recipe search
  can rank by meaning; `clear_recipe_embedding_on_change` fires on
  `title | cooklang | source`. See `./cookbook.md`.
- **Wiki / Samskara** - `wiki_articles` and `samskara_substrate` are
  sources; the substrate claim skips unassimilated rows
  (`situation is null`). See `./wiki.md`, `./samskara.md`.
- **Shared config** - embeddings no longer need the Venice key. The
  function uses `Supabase.ai.Session('gte-small')`, a model pre-bundled
  in the edge runtime. The Venice key in `app_config` is still used by
  the chat, image generation, and text extraction routes.
- **Build & deploy** - the `pg_cron`/`pg_net` block and the converted
  RPCs ship in `schema.sql`, and the `venice` function is deployed,
  both by the deploy's `sync-supabase` job (the schema via
  `schema.sql` apply, the function via a
  `supabase functions deploy` step). The Vault secrets that
  authenticate the cron call are seeded once by `mise run
  supabase-init`. See `./build-deploy.md`.
- **Edge functions** - `/backfill` is one route on the fat `venice`
  function; `/embed` is its sibling. See
  [`../../supabase/functions/README.md`](../../supabase/functions/README.md).

## Gotchas

- **The EXECUTE grant is load-bearing, not boilerplate.** The
  claim/save RPCs are `security definer` with no user filter, so the
  `revoke ... from public, anon, authenticated` + `grant to
  service_role` is what stops a signed-in member from reading another
  member's rows through them. The `anon, authenticated` is not
  optional: Supabase grants EXECUTE on public functions to those roles
  *explicitly*, so `revoke from public` alone leaves the function wide
  open (`has_function_privilege('authenticated', oid, 'execute')`
  stays true). Verify with exactly that query after any change; don't
  "tidy" the grants away.
- **Cron auth accepts two key shapes.** The shared bearer check
  (`_shared/service-role-auth.ts`) admits both a service-role JWT
  (the local stack's shape - its gateway rejects the modern key) and
  the modern `sb_secret_` service key matched against the injected
  env (the hosted project's shape). The Vault `service_role_key`
  secret may hold either; the November 2026 outage (a real
  incident: cron backfills silently failing in production) came
  from a JWT-only
  check meeting a vault re-seeded with the modern key.
- **Text composition stays in TS.** Moving the per-source builders
  into the SQL claim RPCs would diverge from historical vectors: JS
  `String.slice` counts UTF-16 units, SQL `left()` counts characters,
  so an emoji on a truncation boundary changes the string. Compose in
  `_shared/embed-input.ts`.
- **The schema must apply on a DB without pg_cron/pg_net.** The local
  dev stack ships neither, so the extension + `cron.schedule` setup is
  gated on `pg_available_extensions` inside a guarded `do` block, and
  the trigger function uses dynamic SQL so it compiles regardless. It
  all no-ops locally; cron is a hosted-only concern.
- **`save`-false is not an error.** The row was edited, the TTL
  lapsed, or the row was deleted. The summary counts it as `rejected`
  and moves on; that's why the save RPC returns boolean.
- **`pg_net` confirms dispatch, not completion.** A tick fires the
  HTTP call and returns; it does not wait for the backfill to finish.
  That's why each invocation self-bounds and the claim protocol
  resumes the drain - never assume one tick drains the whole queue.
- **CPU time, not I/O, is the binding constraint.** The Venice-era
  backfill was I/O-bound (most of the 25s budget was awaiting Venice
  HTTP responses). Local inference is CPU-bound: each `session.run()`
  call uses ~100-180ms of the isolate's 2s CPU-time budget. The
  6-row batch cap is sized for a cold isolate (see Timing). Past
  the budget, the isolate is killed mid-batch and the caller gets
  HTTP 546 WORKER_RESOURCE_LIMIT (a Supabase edge-runtime status
  code, not a standard HTTP one) - and because the backfill is
  the
  project's only every-minute cron route, a per-minute run of
  546s in the pg_net bookkeeping table (`net._http_response`,
  where pg_net records each HTTP response) reads as "the cron
  fleet is dying" even
  while the drain keeps landing rows.
- **The tick acks, it does not summarize.** Nobody reads the
  `/backfill` response body (pg_net ignores it), so the drain runs
  detached and reports through the Logs drawer. Drain progress is
  the pending-embed count falling, not anything on the HTTP surface.

## Where to go next

- `./memory.md` - first consumer: memory search + the ILIKE fallback.
- `./summaries.md` - the sibling worker (sibling to this
  backfill: another cron-driven embedding-adjacent job) that
  produces the
  `threads.summary` field search hits carry, though nothing
  embeds it any more.
- `./conversation-recall.md` - second consumer: thread search.
- `./architecture.md` - the background-job model (per-row
  claims, now that the browser worker fleet is retired) in
  context.
