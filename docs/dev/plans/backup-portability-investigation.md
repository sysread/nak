# Backup portability investigation

Investigation report, 2026-12-17. Question: can nak's DATA survive
Supabase itself disappearing - migrate to another Supabase SaaS
project, to self-hosted Supabase, or eventually to a non-Supabase
backend - and how entangled is the system with Supabase-specific
features?

Method: read scripts/backup.mjs and scripts/restore.mjs in full,
grepped src/, supabase/functions/, scripts/, and .github/workflows/
for Supabase surface, and probed the linked prod project
(ymcphlmneiiltfudsvkk) read-only (catalog + COUNT queries only,
2026-12-17) plus the one existing archive in backups/
(2026-08-21-09-57-20-linked.tar.gz, streamed, never extracted).

## 1. Current coverage

### What `mise run backup` produces

scripts/backup.mjs targets the local stack by default, or the linked
cloud project with `NAK_TARGET=linked` (backup.mjs:62-67). The
archive is `backups/<timestamp>-<target>.tar.gz` containing:

| Member | Produced by | Cite |
| --- | --- | --- |
| schema.sql | `supabase db dump --schema-only` (public schema DDL: tables, functions, triggers, policies, indexes, sequences, extension `create` statements) | backup.mjs:97-109 |
| data.sql | `supabase db dump --data-only` (all schemas: public rows, auth rows, storage metadata) | backup.mjs:111-123 |
| storage.sql | a byte-copy of the repo's supabase/schema.sql, included because pg_dump excludes the storage schema where the bucket defs and object RLS live | backup.mjs:125-134 |
| storage/ | every object in every bucket, discovered at backup time via `supabase storage ls` (bucket names are never hardcoded), downloaded with `supabase storage cp -r ... --experimental` | backup.mjs:41-60, 136-187 |
| manifest.json | timestamp, target, bucket list, file names | backup.mjs:189-205 |

Explicitly NOT in the archive: edge functions (redeploy from git) and
auth config such as email templates and provider settings (backup.mjs:26-28).

### What `mise run restore` rebuilds

scripts/restore.mjs picks an archive (filtered by target suffix,
restore.mjs:61-74), then: wipe the target, apply schema.sql, apply
data.sql, apply storage.sql, re-upload storage objects (restore.mjs:11-25).

For the linked target the wipe is `drop schema public cascade; create
schema public;` plus `truncate table auth.users cascade;` behind two
confirmations (restore.mjs:143-175). For the local target it is
`supabase stop --no-backup` + `supabase start` (restore.mjs:176-186).
After the dumps it truncates storage.objects and re-uploads the files,
which recreates the metadata rows (restore.mjs:298-341). Post-restore
it tells you to redeploy functions and re-check auth config in the
dashboard (restore.mjs:358-364).

### The auth-schema question: does pg_dump carry auth.users?

Yes. The `supabase db dump --data-only` output is not limited to the
public schema. Streaming the 2026-08-21 archive's data.sql and
census-ing the statement headers (column lists only; no row content
read) shows one multi-row INSERT statement per table for:

- public: every app table, including app_config
- auth: users, identities, sessions, refresh_tokens, mfa_amr_claims
- storage: buckets, objects

The auth.users INSERT column list includes `encrypted_password`, so
**password hashes ride the dump**. Sign-in survives a restore to any
project. Sessions and refresh tokens also ride the dump; they are
harmless stale rows after a move because the new project has a
different JWT signing secret, so old tokens fail validation and users
just sign in again.

Two dump mechanics that make the restore safe:

- The data dump sets `session_replication_role = replica` (present
  once in data.sql), which disables the ordinary
  `handle_new_user` trigger on auth.users (schema.sql:117-119) while
  the rows load. Without it, restoring auth.users would fire the
  trigger and collide with the profiles rows that are also in the dump.
- The schema dump (schema.sql) contains only public DDL: 51
  `CREATE TABLE IF NOT EXISTS "public".` statements, zero auth or
  storage DDL, and no CREATE ROLE statements. The restore therefore
  depends on the TARGET already having the auth and storage schemas -
  true of any Supabase project (SaaS or self-hosted), not of a bare
  Postgres. Extension `create` statements (pg_cron, pg_net, vector,
  pgcrypto, and friends) are included in the schema dump.

Known gaps, confirmed rather than trusted: cron job registrations and
vault secrets are NOT in the data dump (no cron.job or vault rows in
the archive census). Both are rebuilt out of band: cron jobs are
re-scheduled by the guarded blocks at the bottom of schema.sql
(schema.sql:1096-1101 and the repeated blocks), vault secrets are
re-seeded by scripts/setup-supabase.mjs seedCronSecrets via
`vault.create_secret` / `vault.update_secret` (setup-supabase.mjs:208-225).
Edge functions are not backed up. Auth config (site URL, redirect
allowlist, email templates) is not in pg_dump; the allowlist half is
patched by scripts/sync.mjs via the Management API (sync.mjs:142-167).

One hygiene note found in the archive: the data dump carries three
stray unqualified tables (`new_table`, `new_feature_table`,
`webapi_scanactivitylogentry`, 2-8 rows each) that do not exist in the
repo's schema.sql. Prod contains tables the repo does not describe.
Harmless for portability, but it is drift worth knowing about.

## 2. The fractal map: every Supabase-specific dependency

Probed live 2026-12-17 on prod: extensions installed are hypopg,
index_advisor, pg_cron, pg_net, pg_stat_statements, pgcrypto, plpgsql,
supabase_vault, uuid-ossp, vector. 23 cron jobs registered. 15 tables
in the supabase_realtime publication. 5 storage buckets, all private.
204 RLS policies, 202 of them referencing auth.uid().

| Dependency | Where | (a) Other SaaS project | (b) Self-hosted Supabase | (c) Non-Supabase Postgres |
| --- | --- | --- | --- | --- |
| Postgres data model (tables, claim RPCs, `for update skip locked`, pgvector) | supabase/schema.sql throughout; vector at schema.sql:73 | Transfers via dump | Transfers via dump | Transfers; pgvector is available on most hosts; claim-RPC pattern is plain Postgres |
| RLS bound to auth.uid() | 202 of 204 policies (probe); schema.sql:93-101 style | Works unchanged (JWT sub claim drives auth.uid()) | Works unchanged | Needs an auth layer that issues JWTs with sub, and a PostgREST-equivalent that evaluates RLS per request; policies transfer as text |
| FK to auth.users + auth users | schema.sql:79; trigger at schema.sql:117-119 | Transfers via dump; hashes included | Transfers (GoTrue included) | auth.users does not exist; need a users table shim and to rebind FKs + trigger |
| GoTrue auth (sign-in, sessions, refresh) | src/lib/supabase.ts:266 client; auth surface in the facade | Built in | Built in (docker compose) | Replace with any JWT issuer; rebind the app's session code |
| Storage (buckets + objects + RLS on storage.objects + signed URLs) | schema.sql:1462-1487 and repeated per bucket; browser signed URLs in 6 slice modules (e.g. src/lib/supabase/documents.ts:262) | Bucket defs ride data dump; policies via storage.sql; objects re-uploaded | Included | Replace with S3 or a file service; rewrite signed-URL calls |
| Realtime: postgres_changes relays + private Broadcast channels | src/lib/supabase/realtime.ts:17-26 (two flavors); src/lib/chat/stream-transport.ts:366-372 (private channels); publication membership schema.sql:14883-14892; edge publishes under service_role | Works unchanged | Works unchanged | No equivalent in stock Postgres/PostgREST; the streaming turn UI, live thread list, agent progress, and log drawer all ride this - the biggest rebuild |
| pg_cron + pg_net dispatch fleet | 23 jobs (probe); guarded blocks schema.sql:1096-1101, 15690-15702 and repeats; pg_net POSTs with vault-read bearer (schema.sql:3135-3136) | Works unchanged | supabase_vault, pg_cron, pg_net all installed on self-hosted compose; the CLI local stack lacks pg_cron (shimmed, see section 3) | pg_cron exists on some managed hosts, pg_net rarely; replace with app-level scheduler + HTTP client, or keep if self-managing Postgres |
| supabase_vault secrets (project_url, service_role_key for cron POSTs) | schema.sql:3135-3136, 15592-15595, 15747+ (reads); setup-supabase.mjs:208-225 (seed) | Must re-seed after restore (secrets do NOT ride the dump) | Same | Replace with env vars / KMS; trivial mechanism-wise |
| Supabase.ai.Session (local ONNX embeddings, gte-small) | supabase/functions/_shared/local-embed.ts:35-48; model at /etc/sb_ai/models/gte-small (local-embed.ts:5); types.d.ts:2 | Works (same edge runtime) | Works (same image) | Deepest runtime coupling: the global is injected by the edge runtime. Isolated in ONE module seam (local-embed.ts), so swap to any embedding provider is contained |
| EdgeRuntime.waitUntil (detached post-turn + sweep work) | supabase/functions/venice/index.ts:251-252, getStreamingResponse.ts:5, priming.ts:4, _shared/edge-log.ts:19 | Works | Works | Replace with a background task runner in a long-lived service |
| Platform-injected env (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) | venice/index.ts:153-154; _shared/service-role-auth.ts:34; all four GC functions | Injected by platform | Injected by local CLI/runtime | Provide your own config; the two-shape auth helper (JWT or sb_secret_) already exists |
| Edge functions hosting + deploy (esbuild bundling via Management API) | deploy.yml:61-83; .mise.toml functions-deploy task | `supabase functions deploy` against the new ref | No Management API; self-hosted edge-runtime container or `functions serve` behind a proxy | Host the Deno code as a plain service; the functions are already Deno with an import map |
| Management API (project create, keys, auth config, runSql) | scripts/lib/supabase.mjs:43-158; sync.mjs; deploy.yml:55-59; setup-supabase.mjs | Same API, new ref | Gone; replace with direct psql / compose config | Gone; setup tooling only, not runtime |
| Data API grants to anon/authenticated/service_role | grant block at end of schema.sql; tests/schema-grants.test.ts | Recreated by schema apply | Recreated | PostgREST role convention; map or recreate the three roles |
| Publishable-key + runtime endpoint config (no build-time URL) | Setup screen / config.ts; local config handoff | Re-enter URL + key (Setup supports a #setup= link) | Same | The app's endpoint-agnostic config is the main thing that makes a swap thinkable at all |

Minor but real: the realtime WebSocket apikey must be a JWT on the
CLI local stack (upstream bug supabase/cli#4219, documented at
.mise.toml:34-46); hosted and self-hosted resolve opaque keys. Edge
logs are console + realtime broadcast only, never persisted, so they
are not part of any backup by design.

## 3. Runbook deltas

### (a) Restore into a DIFFERENT Supabase SaaS project

What already works: the archive itself is complete for data
(schema, all rows including auth users with password hashes, storage
metadata) plus object bytes. `supabase db dump`/`db query` follow
whatever project is linked, so relinking and running the existing
restore lands the data.

What the runbook must gain, in order:

1. Create/link the new project: `mise run supabase-init` already
   creates a project via the Management API (setup-supabase.mjs:318),
   applies schema, seeds the main user, and updates .nak/state.json.
2. Restore: `NAK_TARGET=linked mise run restore` after relinking
   (unchanged mechanics; the linked wipe path is exactly this flow).
3. Vault secrets: NOT in the dump. Re-run the cron-secret seeding -
   currently buried in setup-supabase.mjs seedCronSecrets:208-225.
   A standalone `mise run cron-secrets` (or folding it into restore's
   next-steps output) closes this.
4. Edge functions: `mise run functions-deploy` / the CI deploy block
   against the new ref (deploy.yml:79-83 pattern).
5. Auth config: site URL + redirect allowlist. sync.mjs:142-167
   already merges the Pages URL allowlist; email templates and
   provider toggles remain manual (dashboard). nak uses only
   email/password auth, so this is small, but nothing currently
   EXPORTS the config - see recommendation 3.
6. App config: re-enter the new project URL + publishable key in the
   app (Setup screen, or the existing #setup= invite-link flow).
   Every browser re-authenticates; passwords survive the dump.

Also note: app_config.venice_api_key rides data.sql in plaintext
(INSERT INTO "public"."app_config" in the dump census). Portability-
wise that is convenient; security-wise the archive contains a live
LLM key, so archives deserve the same care as keys.

### (b) Self-hosted Supabase

The CLI local stack IS a self-hosted Supabase (same container family:
Postgres, GoTrue, Storage, Realtime, edge runtime, Studio), and nak
already runs it permanently-adjacent: dev-start provisions it,
applies schema.sql, seeds a user, and the PWA points at it as plain
runtime config. Backup/restore already target it first-class
(NAK_TARGET=local uses direct psql, restore.mjs:194-236).

Viable as a permanent host, with these deltas:

- pg_cron: absent from the CLI local stack (the schema's guarded
  blocks no-op cleanly, and scripts/dev-backfill-cron.mjs exists
  precisely because the embed-backfill cron is not there,
  .mise.toml:251-255). The shim only drives /backfill; a permanent
  local host would want a small loop (or host crontab) POSTing all
  sweep routes, or self-hosted compose where pg_cron/pg_net are
  available and the schema schedules itself.
- Supabase.ai.Session: works locally (the edge-runtime image bundles
  gte-small; the local embed backfill runs in dev-start today).
- Realtime: works, but with the legacy-JWT-key caveat above.
- Functions deploy: there is no Management API to deploy to; run
  `supabase functions serve` (what dev-start does) or the edge-runtime
  container with the bundled functions.
- Secrets: vault secrets re-seed the same way; the Venice key loads
  into app_config via setup.
- Durability: `supabase stop` preserves the DB volume, but the host
  is one machine - the linked-backup cadence matters more, not less.

Self-hosted is the natural degradation target precisely because the
app already treats a Supabase project as interchangeable runtime
config, and the daily-driver local stack is evidence for most of the
surface working outside SaaS.

## 4. The honest post-Supabase assessment

If Supabase the company folded and no SaaS equivalent existed: what
does a pg_dump + storage copy NOT carry?

Carried by the dump (no loss): every conversation, memory, recipe,
wiki article, samskara record, intent, grocery row, digest, agent log;
all embeddings (stored in pgvector columns); auth users with password
hashes; storage object bytes.

Not carried by any dump, by architecture:

1. **The realtime layer** - postgres_changes relays and private
   Broadcast channels. This is architectural, not cosmetic: the
   streaming chat turn, live thread list, agent-run progress, edge
   log drawer, and priming feedback all arrive over it
   (realtime.ts:17-26; stream-transport.ts:366-372). Stock Postgres
   has no equivalent; this is the largest rebuild.
2. **The edge-function fleet as a hosting model** - Deno code is
   portable, but EdgeRuntime.waitUntil detached work, platform env
   injection, and Management-API deploys are SaaS shapes. The logic
   survives; the host must be rebuilt (a plain Deno service plus a
   task runner gets 90% of it).
3. **Supabase.ai.Session** - the ONNX embed runtime injected into the
   edge isolate (local-embed.ts:35-48). Architectural dependency,
   trivially replaced in practice because the seam is one module and
   gte-small is an open model: point localEmbed at any embedding API.

Cosmetic losses: Studio, hosted log drains, the dashboard auth UI.

Order-of-magnitude cost of a backend swap (one engineer, the app as
it stands):

- To another Supabase SaaS project: **hours to a day**. The restore
  script plus the six-step runbook above; hardest part is not
  forgetting the vault re-seed.
- To self-hosted Supabase: **days**. Docker compose, the same schema,
  the same dump; the deltas are hosting functions and replacing
  pg_cron with a shim.
- To a non-Supabase backend: **weeks, plausibly a couple of months**.
  Named deepest couplings, in order: (1) the realtime layer (stream
  transport + 12-plus subscribe surfaces), (2) auth.uid() RLS woven
  through 202 policies plus auth.users FKs (kept workable only if the
  replacement still speaks "JWT sub + per-request role", which is
  exactly PostgREST's model), (3) the edge-function runtime contract
  (waitUntil + injected env). The mitigating fact is structural: one
  client is constructed in one place (src/lib/supabase.ts:266), all
  queries flow through the SupabaseService facade and slice modules,
  and embeddings are isolated in local-embed.ts. The LLM provider is
  Venice, not Supabase, so the expensive intelligence is already
  backend-agnostic.

## 5. Recommendations (ranked; proposed only)

1. **Scheduled linked backups.** The only existing archive is from
   2026-08-21; four months of prod data has no snapshot. Wire
   `NAK_TARGET=linked mise run backup` into a weekly automation with
   modest retention (keep the last 4). Highest data-risk reduction
   per unit of work.
2. **Restore-into-fresh-project rehearsal.** Once: create a throwaway
   project with supabase-init, restore the latest linked archive into
   it, point a browser at it, sign in, send a message. The rehearsal
   converts the section-3(a) runbook from theory into a tested
   checklist and surfaces the vault/auth-config gaps for real. Repeat
   after any restore-script change.
3. **Auth-config export.** scripts/lib/supabase.mjs already has
   getAuthConfig (supabase.mjs:94-96); add a `mise run auth-export`
   that snapshots the /config/auth JSON into the archive and a
   symmetric apply (updateAuthConfig). Removes the last "check the
   dashboard" step from the runbook.
4. **Fold vault seeding into the restore path.** Extract
   seedCronSecrets (setup-supabase.mjs:208-225) into a standalone
   script and have restore print it in next-steps. Without it a
   restored project's cron fleet 401s - the exact 2026-11 outage
   shape.
5. **Manifest verification data.** Record per-table row counts at
   backup time in manifest.json so a restore can prove completeness
   (COUNTs only; no content). Cheap, and it makes the rehearsal in
   recommendation 2 assertable.
6. **Function bundle snapshot (optional).** Tar supabase/functions/
   into the archive so an archive is self-contained even if the repo
   were unavailable. Git already carries the code; this is belt and
   suspenders, lowest rank.

Standing verdict: the data is portable today, more than the seed
assumptions suggested - auth password hashes and storage metadata all
ride the existing dump. The portability frontier is not the data at
all; it is the live layer (realtime, edge hosting, embeddings
runtime), and even that is seam-isolated rather than smeared through
the codebase.
