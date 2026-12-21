# Local dev stack

## Role

An isolated, ephemeral local dev environment, with no risk of
touching a linked cloud project. Nak's only backend is one
Supabase project, and the app reads its endpoint from runtime
config (entered via Setup, stored in localStorage), not a
build-time env var. Because the endpoint is runtime config,
nothing in the app enforces a local target: point
the app at your cloud project and every schema experiment
mutates it. `mise run dev-start` makes the isolated thing the
easy thing: one foreground command brings up a disposable
Postgres + Auth + Realtime (+ Storage) on localhost, applies
`supabase/schema.sql`, seeds a login, writes a credentials file
the app can import, and runs Vite - then stops the stack when
you exit. Pointing at the real project is still possible, but
only as a deliberate manual act (enter the prod keys in the
app's settings UI).

There is no local Postgres anywhere else in the project. `mise
run dev-frontend` is just Vite serving the SPA; it applies no
schema and talks to whatever Supabase URL the imported config
points at (where configs come from: the import handoff below).

## Files

- [`scripts/dev-local.mjs`](../../scripts/dev-local.mjs) - the
  provisioner + lifecycle owner behind `mise run dev-start`.
- [`scripts/dev-stop.mjs`](../../scripts/dev-stop.mjs) - the full
  stop behind `mise run dev-stop`: kills any native processes a
  crashed dev-start left behind, then stops the containers.
- [`scripts/lib/dev-pids.mjs`](../../scripts/lib/dev-pids.mjs) - the
  shared process-group bookkeeping (pidfile + identity-verified group
  kills) both scripts use.
- [`supabase/config.toml`](../../supabase/config.toml) - the
  CLI stack definition (`supabase init` output; `project_id =
  "nak"`). Ports: API 54321, DB 54322, Studio 54323, Mailpit
  54324.
- `nak-local-config.json` - generated, git-ignored, plaintext.
  The importable credentials (see Entry points).
- `.nak-dev-pids.json` - generated, git-ignored. The supervised
  children's process groups, written as each child spawns and
  removed at teardown; `dev-stop` reads it to kill what a crashed
  dev-start left behind.

## Entry points

- `mise run dev-start` - bring up the stack, provision it, run
  Vite in the foreground, and stop the stack on exit. Reuses an
  already-running stack (and still stops it on exit). Idempotent
  provisioning, so reuse and restart are safe.
- `mise run dev-stop` - the full stop: kills the native processes
  (Vite, functions serve, backfill shim) a crashed dev-start left
  behind, then `supabase stop`. The crash-cleanup fallback for a
  `dev-start` that exited without tearing down, and the way to stop a
  session from another shell. Safe to run with nothing running. Data
  preserved; add `--no-backup` for a clean wipe (passed through to
  `supabase stop`).

First run pulls several GB of Docker images and is slow once.

### Lifecycle

`dev-start` owns the stack for the session. On exit - Ctrl-C, a
Vite crash, a kill signal, the supervisor (mise / shell) dying,
or the local stack vanishing under a running session - it stops
everything it started, so the setup never outlives the command.
`supabase stop` preserves the database between sessions (only
the containers go down), so dev data survives a restart.

Each supervised child (Vite, functions serve, the backfill shim)
is spawned detached - in its own process group - with the group
recorded in `.nak-dev-pids.json` as it spawns. Teardown signals
the whole group (SIGTERM, then SIGKILL for holdouts), which is
what makes the kill reliable: the port-holders are grandchildren
(`node -> pnpm -> vite`), and signaling the launcher alone left
them running whenever the launcher died without forwarding. The
once-only guard makes teardown run exactly once whether a signal,
a child's exit, or one of the watches triggers it.

Two watches backstop the signal handlers, because signals have
known blind spots:

- **Orphan watch.** mise does not forward signals to the task it
  runs, so ANY signal that kills the mise wrapper (SIGTERM, SIGKILL)
  orphans the whole tree
  (vite keeps serving, teardown never fires). The script polls
  its own parent pid - a changed ppid means the supervisor is
  gone and teardown fires itself. The cron shim
  (`scripts/dev-backfill-cron.mjs`) carries the same watch: an
  orphaned shim would otherwise tick forever, and ten such
  orphans were found during the 2026-09-15 disk-full incident.
- **Backend health watch.** If the local containers vanish
  (Docker restart plus `docker container prune`), the script
  polls the GoTrue health route and stops the session after three
  consecutive misses (~30s), instead of serving a dead API
  forever.
- **SIGKILL to the script has no in-process backstop** - a dead
  process runs no watches. That is the case `mise run dev-stop`
  exists for: it reads `.nak-dev-pids.json`, verifies each
  recorded process group still matches what dev-start spawned
  (a pgid can name a different process after a reboot - those are
  reported and skipped, never killed), kills the verified groups,
  then stops the containers. Stale or corrupt pidfiles degrade to
  containers-only cleanup, the old behavior.

### The import handoff

The app already has a Setup -> Import from JSON flow
(`parseExportedConfig` in
[`src/lib/config.ts`](../../src/lib/config.ts)) that accepts
`{kind:"nak-config", version:2, supabaseUrl,
supabasePublishableKey}`. `dev-start` writes exactly that shape, so the
handoff needs no app code. It is a one-time act per browser - the local publishable key and the config file are stable across
sessions:

1. In the app (Vite is already running): Setup -> Import from
   JSON -> pick `nak-local-config.json`.
2. Click Save and continue - the imported values are stored as
   plaintext JSON in this browser (neither is a secret) and the
   file is left untouched.
3. Log in with the seeded credentials (default
   `dev@nak.local` / `devpass123`).

## How it works

1. **Preflight.** mise provisions the supabase CLI, but nothing
   can provision the Docker daemon - so the script checks
   `docker info` and bails with a fixable message if it is down.
2. **Ensure stack.** Probe `supabase status -o json`; reuse if
   up, otherwise `supabase start`.
3. **Schema.** `psql` applies `supabase/schema.sql` straight,
   as the postgres superuser, with `ON_ERROR_STOP=1`. Single
   source of truth - the same file the cloud deploy re-applies.
   There are deliberately no `supabase/migrations`; splitting
   the schema into a migrations tree would fork it.
4. **Seed login.** GoTrue admin API creates a confirmed user,
   which fires the `on_auth_user_created` trigger and
   materializes the `profiles` row the app expects.
5. **Config file.** Writes `nak-local-config.json`.
6. **Watch the schema.** A directory watch on `supabase/` re-runs
   the schema apply whenever `schema.sql` changes (see below).
7. **Run Vite, then tear down.** Spawns the dev server in the
   foreground and stops the stack when it exits.

### Live schema re-apply

While `dev-start` runs, editing `supabase/schema.sql` re-applies
it to the local stack automatically (debounced) - the local
counterpart of running `mise run sync` after a schema change, but
without sync's cloud-only steps (resolving which cloud project
to touch, and adding the GitHub Pages URL to the cloud auth
allowlist - neither has a local meaning). The
re-apply is additive-idempotent (a failed partial apply can be
retried safely), so a failure is non-fatal: the
dev session keeps running and the next save retries. The
destructive-change caveat carries over from the cloud sync model - a re-apply adds new objects but does not drop a column you removed
from the file; that needs a wipe (`supabase stop --no-backup`).
Frontend code is already live via Vite HMR; this brings the schema
layer to the same immediacy.

### Overrides

- `NAK_DEV_EMAIL` / `NAK_DEV_PASSWORD` - seeded login.
- `VENICE_API_KEY` - the AI provider's API key; setting it skips
  the interactive prompt (useful
  for non-interactive runs). It is seeded into the `app_config`
  table, never into the app's config file.

## Gotchas

- **mise does not forward signals.** `kill -TERM` on the mise
  wrapper of a running `dev-start` kills mise but never reaches
  `scripts/dev-local.mjs` - the tree orphans and only the orphan
  watch (above) saves it, ~5s later. The immediate, reliable stop
  is SIGTERM/SIGINT to the `node scripts/dev-local.mjs` process
  itself (or Ctrl-C in its terminal). To stop a session from
  another shell, `mise run dev-stop` is the one-command form: it
  kills the natives and stops the containers even while dev-start
  is still alive (the dying session's own teardown then finds its
  children already gone and exits). The orphan watch makes the
  wrapper kill safe, just not instant.
- **Bound any redirected dev-start log.** The QA/agent launch
  pattern `mise run dev-start > /tmp/nak-dev-start.log 2>&1`
  truncates at launch and then grows without limit for the life
  of the session - vite's logging plus the cron shim's tick
  output. One such log reached 140GB in four days and filled the
  disk (2026-09-15 incident; it was the primary cause, alongside
  the orphaned-stack zombies). Use `>>` into a rotated or
  scratch-purged location, kill the session when the QA pass
  ends, and never assume a tmp path cleans itself up -
  `/private/tmp` on macOS does not clear at boot.
- **Docker is the hard prerequisite.** The stack is a Docker
  Compose bundle. mise cannot provision a daemon, so this is
  local-CLI only - a cloud agent session (which runs without
  Docker) gets no
  benefit from this doc. `dev-start` fails fast with a fixable message when
  Docker is down.
- **The Venice key lives in `app_config`, not in the app.** The
  browser never holds a Venice key: chat and image generation go
  through the edge function, which reads the shared key from the
  `app_config` table server-side.
  Login works without a key; chat and image generation do not.
  Embeddings run locally via `Supabase.ai.Session('gte-small')`
  (pre-bundled in the edge-runtime image) and need no Venice key.
  Supply `VENICE_API_KEY` or answer the prompt; a blank answer
  writes a `REPLACE_WITH_VENICE_KEY` placeholder into
  `app_config` - fix it by re-running `dev-start` with the env
  var set, or by updating the row with psql.
- **schema.sql creates its extensions before first use.**
  `pgcrypto` and `vector` are created up top, ahead of the
  `vector(2048)` columns further down. This matters for a clean
  apply: hosted Supabase enables `vector` by default so a cloud
  re-apply never depended on the ordering, but a fresh local DB
  fails with `type "vector" does not exist` if the extension is
  not created first. Keep new extension dependencies declared
  before their first use for the same reason.
- **The script refuses any non-loopback target.** It reads its
  endpoints from `supabase status` and asserts both the DB and
  API hosts are loopback before applying the schema or seeding a
  user. A dev machine commonly has prod credentials in its
  environment (direnv injecting a Supabase access token), so the
  guard is on the endpoint itself, not on trusting the env to be
  clean. Note that `dev-start` does bake the ambient
  `VENICE_API_KEY` into the `app_config` table when set - that is
  the real key, read by the edge function at request time.
- **`nak-local-config.json` holds no secret.** It carries only the
  local Supabase URL + publishable key (the Venice key goes to
  `app_config`, not here), is plaintext, and is git-ignored. Same
  shape as the app's own
  config export.
- **`set local role` + a revoked definer function segfaults the
  DB.** In a superuser psql session against the local image,
  `begin; set local role anon; select public.<security-definer
  fn>(); rollback;` kills the backend with signal 11 and knocks
  the whole cluster into recovery for a few seconds (observed
  2026-06-11 against both `samskara_decay_sweep` and
  `nak_sweep_stale_streams`, so it is an image quirk, not a
  property of any one function; `set local role` followed by a
  plain `select 1` is fine). Do not verify EXECUTE boundaries by
  role-switching locally. Check the catalog instead:
  `select proname, proacl from pg_proc where proname = '<fn>'` - the correct shape for a cron/service function is
  `{postgres=X/postgres,service_role=X/postgres}`.
- **The cloud sync path is untouched.** `scripts/sync.mjs` and
  `mise run supabase-init` still target the linked project via
  the Management API. This stack is additive isolation, not a
  replacement.

## Edge functions in the local stack

The script wires the edge functions into the local stack:

- **`app_config` seeding.** `dev-start` writes the Venice key
  into the `app_config` table (the project-global key store), so
  the edge function - which reads that table at request time -
  works against the local stack.
  Guarded in SQL via `to_regclass`, so the seed is a no-op on a
  branch without the table.
- **`supabase functions serve`.** When `supabase/functions/*/`
  files exist, `dev-start` runs `supabase functions serve` as a
  second supervised child, torn down with everything else on
  exit. `serve` hot-reloads the Deno code on edit, so functions
  need no watcher of their own - unlike the schema, they are
  served, not applied. The serve child is a supporting service,
  not the lifecycle driver: if it dies on its own the session
  keeps running (the frontend is unaffected) and a warning
  prints. To get functions back, exit `dev-start` and run it
  again (the stack itself survives). Per-function
  `verify_jwt` and import maps come from `config.toml`;
  `dev-start` passes no overriding flags. See
  `supabase/functions/README.md` for the function-side layout.

## Interactions

- [Auth & session](./auth-session.md) - that doc covers the
  config import and the session lifecycle this stack sets up:
  the imported config is the plaintext local config, and the
  seeded GoTrue user is the login the session uses.
- [Build & deploy](./build-deploy.md) - the cloud counterpart:
  the sync-on-deploy workflow that applies the same
  `schema.sql` to the linked project.
- [Embeddings](./embeddings.md) - no longer uses the shared Venice
  key; embeddings run locally via `Supabase.ai.Session('gte-small')`
  (pre-bundled in the edge-runtime image). The `app_config` seed above
  is still needed for chat and image generation.
