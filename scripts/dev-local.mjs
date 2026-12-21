#!/usr/bin/env node
// mise run dev-start — an isolated, ephemeral local dev environment for nak.
// Brings up a local Supabase stack, provisions it, runs the Vite dev server
// in the foreground, and tears the stack down when the server exits.
//
// Why this exists: nak's only backend is one Supabase project, and the app
// reads its endpoint from runtime config (encrypted localStorage), not a
// build-time env var. There is no built-in isolation - point the app at
// your cloud project and every schema experiment mutates it. dev-start
// makes the isolated thing the easy thing: one command yields a working,
// throwaway Postgres+Auth+Realtime(+Storage) on localhost with the schema
// applied, a login seeded, and an importable credentials file written.
// Pointing at the real project is still possible, but only as a deliberate
// manual act (enter the prod keys in the app's settings UI). The cloud sync
// path (scripts/sync.mjs, mise run supabase-init) is untouched and still
// targets the linked project via the Management API.
//
// Lifecycle: dev-start owns the stack for the session. On exit - Ctrl-C, a
// Vite crash, a kill signal, the supervisor (mise / shell) dying, or the
// local stack vanishing under a running session - it runs `supabase stop`,
// so the setup does not outlive the command. If a stack is already running
// (e.g. a previous dev-start crashed without cleaning up) it is reused, then
// stopped on this run's exit. `supabase stop` preserves the database between
// sessions, so dev data survives a restart; only the containers go down.
// `mise run dev-stop` is the manual cleanup for a crash that skipped teardown:
// it kills the native processes this script recorded in .nak-dev-pids.json
// (scripts/lib/dev-pids.mjs) before stopping the containers.
//
// Single source of truth: the schema is applied straight from
// supabase/schema.sql via psql, exactly as the cloud path applies the same
// file. There are deliberately no supabase/migrations - splitting the schema
// into a migrations tree would fork it from the file the deploy workflow
// re-applies. Provisioning is idempotent, so reuse and restart are safe.
import { spawn } from 'node:child_process';
import { writeFileSync, watch, existsSync, unlinkSync } from 'node:fs';
import { resolve, dirname, basename } from 'node:path';
import { runInherit, runCapture, which } from './lib/shell.mjs';
import { PIDFILE_NAME, recordChildGroup, clearPidfile, killGroup } from './lib/dev-pids.mjs';
import { banner, step, info, ok, warn, hint, bail, ask, style } from './lib/ui.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SCHEMA_PATH = resolve(REPO_ROOT, 'supabase/schema.sql');
const CONFIG_OUT = resolve(REPO_ROOT, 'nak-local-config.json');
// DEV-only convenience: Vite reads .env.local at startup, so writing the
// local Supabase URL/key + dev creds here lets the DEV build auto-seed
// config and auto-login (src/lib/dev-bootstrap.ts) - a fresh browser or a
// headless QA agent skips Setup + sign-in entirely. We only write it when
// the developer has no .env.local of their own (never clobber), and only
// remove it on teardown if we were the ones who wrote it.
const ENV_LOCAL = resolve(REPO_ROOT, '.env.local');
let wroteEnvLocal = false;

// Seeded login. Overridable so a project owner can mirror their real
// email locally, but the defaults are fine for a throwaway stack.
const DEV_EMAIL = process.env.NAK_DEV_EMAIL || 'dev@nak.local';
const DEV_PASSWORD = process.env.NAK_DEV_PASSWORD || 'devpass123';

// ---------------------------------------------------------------------------
// Preflight: the local stack is a Docker Compose bundle. mise provisions the
// supabase CLI, but nothing can provision the Docker daemon - so check it
// explicitly and fail with a fixable message rather than a Compose stack trace.
// ---------------------------------------------------------------------------
async function preflight() {
  step(1, 'Preflight');
  if (!(await which('supabase'))) {
    bail('supabase CLI not on PATH.', 'Run `mise install` (it is pinned in .mise.toml), or see https://supabase.com/docs/guides/cli.');
  }
  ok('supabase CLI present');

  const docker = await runCapture('docker', ['info']);
  if (docker.code !== 0) {
    bail(
      'Docker is not running.',
      'The local Supabase stack runs in Docker. Start Docker Desktop (or colima/OrbStack) and re-run.'
    );
  }
  ok('Docker daemon reachable');
}

// ---------------------------------------------------------------------------
// Bring the stack up. Probe first: when a stack is already running we reuse
// it (a previous dev-start that crashed without cleanup, typically) rather
// than erroring or double-starting. The returned `startedByUs` is not used
// to decide teardown - exit always stops the stack - but it keeps the
// console message honest about whether this run booted the containers.
// ---------------------------------------------------------------------------
async function ensureStack() {
  step(2, 'Local Supabase stack');
  let status = await getStatus();
  if (status) {
    assertLoopback('DB_URL', status.dbUrl);
    assertLoopback('API_URL', status.apiUrl);
    info('reusing the stack already running (it will be stopped on exit)');
    return { ...status, startedByUs: false };
  }
  info('starting stack (first run pulls several GB of images - this is slow once)');
  await runInherit('supabase', ['start']);
  status = await getStatus();
  if (!status) {
    // supabase start can return 0 but leave containers in an exited state,
    // particularly the DB - "already running" means the container exists,
    // not that it's healthy. A full stop+restart recovers every container
    // to a clean boot. The stop might fail if the prior start's teardown
    // already cleaned some containers; ignore the error and start anyway.
    warn('stack did not start cleanly, trying a full restart');
    await runCapture('supabase', ['stop']);
    await runInherit('supabase', ['start']);
    status = await getStatus();
  }
  if (!status) bail('Could not read `supabase status`.', 'Is the stack up?');
  assertLoopback('DB_URL', status.dbUrl);
  assertLoopback('API_URL', status.apiUrl);
  ok('stack started');
  return { ...status, startedByUs: true };
}

// Parse `supabase status -o json` into the endpoints we need. Returns the
// status object on success, null on any failure: a non-zero exit, malformed
// JSON, a missing API_URL / DB_URL, or a missing client / secret key. This is
// the canonical status reader; ensureStack uses it to decide whether to reuse
// or start fresh, and on a fresh start uses it as the health check (with a
// full stop+restart recovery if the first start leaves containers in an
// exited state).
async function getStatus() {
  const res = await runCapture('supabase', ['status', '-o', 'json']);
  if (res.code !== 0) return null;
  let s;
  try {
    s = JSON.parse(res.stdout);
  } catch {
    return null;
  }
  if (!s.API_URL || !s.DB_URL) return null;
  // The app's client key is deliberately the LEGACY anon JWT (ANON_KEY), not
  // the modern publishable key (PUBLISHABLE_KEY, the sb_publishable_ value).
  // This is the one place local intentionally diverges from the prod key shape,
  // and the divergence is forced by an upstream bug, not a preference.
  //
  // Why: the local CLI realtime container (image realtime:v2.86.3, shipped by
  // the pinned CLI) authenticates the WebSocket by verifying the apikey as a
  // JWT signed with the local JWT secret. The opaque sb_publishable_ key is not
  // a JWT, so realtime rejects it with `MalformedJWT` and the browser logs
  // `WebSocket connection to .../realtime/v1/websocket?apikey=sb_publishable_...
  // failed`. REST (PostgREST) and GoTrue auth both accept the publishable key
  // locally - only realtime breaks - so the failure mode is subtle: the app
  // loads and reads data fine, but live message/thread updates never arrive.
  // This is upstream bug https://github.com/supabase/cli/issues/4219; the local
  // single-tenant stack has no resolver for opaque keys the way hosted Supabase
  // does, and it is NOT fixable by bumping the CLI (2.101.0 is the newest and
  // still ships v2.86.3 - see the pin comment in .mise.toml). The anon JWT
  // carries the same `anon` role and is accepted by REST, auth, AND realtime,
  // so it is the only key that makes the entire local stack work. When #4219 is
  // fixed in a future CLI, flip the preference back to PUBLISHABLE_KEY and
  // re-test that realtime connects.
  //
  // Fall back to PUBLISHABLE_KEY only if a future CLI drops ANON_KEY entirely -
  // at which point realtime would break again and this choice needs revisiting,
  // so the fallback is a loud last resort, not a path exercised today.
  const appClientKey = s.ANON_KEY || s.PUBLISHABLE_KEY;
  // The secret key seeds the dev user via the GoTrue admin API. The modern
  // sb_secret_ key works there (verified the local GoTrue accepts it), so
  // prefer it and fall back to the legacy service_role JWT for an older CLI.
  const secretKey = s.SECRET_KEY || s.SERVICE_ROLE_KEY;
  if (!appClientKey || !secretKey) return null;
  return { apiUrl: s.API_URL, dbUrl: s.DB_URL, appClientKey, secretKey };
}

// A connection target is safe only when its host is a loopback literal.
// localhost is accepted alongside the IPv4/IPv6 loopback addresses the
// Supabase CLI emits.
function assertLoopback(label, url) {
  let host;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch {
    bail(`Could not parse ${label} as a URL.`, 'Refusing to proceed against an unverifiable target.');
  }
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (!loopback) {
    bail(
      `${label} points at ${host}, which is not loopback.`,
      'This task only ever touches a local stack. Refusing to run against a remote host.'
    );
  }
}

// ---------------------------------------------------------------------------
// Apply the schema. Straight psql against the local DB as the postgres
// superuser - the auth schema and the supabase_realtime publication that
// schema.sql references already exist post-start, and the file creates its
// own extensions (pgcrypto, vector) before first use. ON_ERROR_STOP makes a
// bad statement abort loudly (same stance as the deploy workflow: a failed
// schema apply should be impossible to miss). client-min-messages=warning
// silences the NOTICE flood from the "if not exists" idempotency guards.
// ---------------------------------------------------------------------------
async function applySchema(dbUrl) {
  step(3, 'Apply schema');
  if (!(await which('psql'))) {
    bail('psql not on PATH.', 'Install libpq/postgres client tools (brew install libpq, then link psql).');
  }
  info(`psql -f ${style.dim('supabase/schema.sql')}`);
  await runSchemaSql(dbUrl);
  ok('schema applied');
}

// The bare psql apply, shared by the startup step and the live watcher. This
// is the local equivalent of what `mise run sync` does to the cloud project -
// re-apply supabase/schema.sql - minus sync's cloud-only steps (project
// resolution and the Pages-URL auth-allowlist merge), which have no local
// meaning. ON_ERROR_STOP aborts on the first bad statement so a syntax error
// surfaces loudly; client-min-messages=warning hides the idempotency NOTICEs.
function runSchemaSql(dbUrl) {
  return runInherit('psql', [dbUrl, '-v', 'ON_ERROR_STOP=1', '-f', SCHEMA_PATH], {
    env: { ...process.env, PGOPTIONS: '--client-min-messages=warning' },
  });
}

// ---------------------------------------------------------------------------
// Live schema re-apply. Watching the file makes a schema.sql edit land in the
// running local stack without a restart - the local counterpart of running
// `mise run sync` after a schema change. Re-apply is additive-idempotent
// (the same contract as the cloud sync), so a failure here is non-fatal: the
// dev session keeps running and the next save retries. The destructive-change
// caveat carries over too - a re-apply adds new objects but does not drop a
// column you removed from the file; that still needs `supabase stop
// --no-backup`. The directory watch (rather than watching the file inode)
// survives editors that save by atomic rename.
// ---------------------------------------------------------------------------
function watchSchema(dbUrl) {
  let timer = null;
  let applying = false;
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(reapply, 400);
  };
  const reapply = async () => {
    if (applying) {
      fire(); // a save landed mid-apply; retry once the current run finishes
      return;
    }
    applying = true;
    info('schema.sql changed - re-applying to the local stack...');
    try {
      await runSchemaSql(dbUrl);
      ok('schema re-applied');
    } catch (err) {
      warn(`schema re-apply failed: ${err.message}`);
      hint('Fix the SQL and save again; the dev session keeps running.');
    } finally {
      applying = false;
    }
  };
  const base = basename(SCHEMA_PATH);
  watch(dirname(SCHEMA_PATH), (_event, filename) => {
    if (filename === base) fire();
  });
  info(`watching ${style.dim('supabase/schema.sql')} - edits re-apply to the local stack live`);
}

// ---------------------------------------------------------------------------
// Seed a confirmed user via the GoTrue admin API (email confirmations are
// off in config.toml, but email_confirm:true keeps this correct if that
// flips). Creating the user fires the on_auth_user_created trigger, which
// materializes the profiles row the app expects. A repeat run gets a 422
// "already registered" - that is success for our purposes, not an error.
// ---------------------------------------------------------------------------
async function seedUser(apiUrl, secretKey) {
  step(4, 'Seed login');
  const res = await fetch(`${apiUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      apikey: secretKey,
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email: DEV_EMAIL, password: DEV_PASSWORD, email_confirm: true }),
  });
  if (res.ok) {
    ok(`created ${style.bold(DEV_EMAIL)}`);
    return;
  }
  const body = await res.text();
  if (res.status === 422 || /already.*registered|already.*exists/i.test(body)) {
    ok(`login ${style.bold(DEV_EMAIL)} already exists`);
    return;
  }
  bail(`Failed to seed user (${res.status}).`, body.slice(0, 300));
}

// ---------------------------------------------------------------------------
// Collect the Venice key. The local stack does not proxy Venice - the app
// calls it directly with whatever key the config carries - so without a key
// chat and embeddings will fail even though login works. Prefer the env var
// for non-interactive runs; otherwise prompt (blank is allowed, leaving a
// replaceable placeholder so the import still validates).
// ---------------------------------------------------------------------------
const VENICE_PLACEHOLDER = 'REPLACE_WITH_VENICE_KEY';

async function collectVeniceKey() {
  if (process.env.VENICE_API_KEY) return process.env.VENICE_API_KEY.trim();
  if (process.stdout.isTTY) {
    const key = await ask('Venice API key (blank to fill in later)', { secret: true });
    if (key) return key;
  }
  warn(`No Venice key given - writing placeholder "${VENICE_PLACEHOLDER}".`);
  hint('Edit nak-local-config.json before importing, or set it later in Settings.');
  return VENICE_PLACEHOLDER;
}

// ---------------------------------------------------------------------------
// Opportunistic: the Venice edge-functions work moves the key into a
// project-global app_config table. When that table exists (i.e. this is the
// rebased edge branch), mirror the key into it so the shared-key path is
// exercised locally too. Guarded entirely in SQL so an unseeded branch (no
// table) or a future shape change degrades to a notice, never an abort - the
// app's local-key fallback keeps working regardless.
// ---------------------------------------------------------------------------
async function seedAppConfig(dbUrl, veniceKey) {
  if (veniceKey === VENICE_PLACEHOLDER) return;
  const sql = `do $$
begin
  if to_regclass('public.app_config') is not null then
    insert into public.app_config (id, venice_api_key) values (true, ${pgLiteral(veniceKey)})
      on conflict (id) do update set venice_api_key = excluded.venice_api_key;
    raise notice 'app_config seeded';
  end if;
exception when others then
  raise notice 'app_config present but seed skipped: %', sqlerrm;
end $$;`;
  const res = await runCapture('psql', [dbUrl, '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    env: { ...process.env, PGOPTIONS: '--client-min-messages=notice' },
  });
  if (/app_config seeded/.test(res.stderr)) ok('mirrored key into app_config (shared-key path)');
}

// Single-quote escape for a SQL string literal. Control over the value is
// ours (env/prompt), so this is belt-and-suspenders against an apostrophe in
// a key, not untrusted input.
function pgLiteral(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

// ---------------------------------------------------------------------------
// Write the importable config. This is the exact shape Setup -> Import from
// JSON accepts (parseExportedConfig in src/lib/config.ts): kind/version plus
// the Supabase URL and publishable key. Neither is a secret (the publishable
// key ships in the client bundle), so the file is plaintext by the same
// design as the app's own export.
// ---------------------------------------------------------------------------
function writeConfig(apiUrl, appClientKey) {
  step(5, 'Write importable config');
  // The field is named `supabasePublishableKey` to match the app's config
  // contract (src/lib/config.ts), but the app treats it as an opaque Supabase
  // client key and never inspects the format. Locally that value is the anon
  // JWT, not an sb_publishable_ key - see getStatus() for why (local realtime
  // can't authenticate the publishable key; supabase/cli#4219).
  //
  // The Venice API key intentionally does NOT appear here - the
  // streaming-root migration retired the per-user key; the edge
  // function reads the shared key from app_config server-side. The
  // key is still seeded into app_config above so the function can
  // read it; the client just doesn't ship it.
  const config = {
    kind: 'nak-config',
    version: 2,
    supabaseUrl: apiUrl,
    supabasePublishableKey: appClientKey,
  };
  writeFileSync(CONFIG_OUT, `${JSON.stringify(config, null, 2)}\n`);
  ok(`wrote ${style.bold('nak-local-config.json')}`);

  // The DEV auto-config/auto-login seam. Skip if the developer keeps their
  // own .env.local - theirs wins, and we must not delete it on teardown.
  if (existsSync(ENV_LOCAL)) {
    hint('.env.local already exists - leaving it; dev auto-login seam not installed.');
    return;
  }
  const env =
    '# Written by `mise run dev-start`; removed on teardown. Gitignored.\n' +
    '# Read only under import.meta.env.DEV (src/lib/dev-bootstrap.ts) to\n' +
    '# auto-seed local Supabase config and auto-login the dev user, so a\n' +
    '# fresh browser or a headless QA agent skips Setup + sign-in.\n' +
    `VITE_NAK_DEV_SUPABASE_URL=${apiUrl}\n` +
    `VITE_NAK_DEV_SUPABASE_KEY=${appClientKey}\n` +
    `VITE_NAK_DEV_EMAIL=${DEV_EMAIL}\n` +
    `VITE_NAK_DEV_PASSWORD=${DEV_PASSWORD}\n`;
  writeFileSync(ENV_LOCAL, env);
  wroteEnvLocal = true;
  ok(`wrote ${style.bold('.env.local')} (dev auto-login seam)`);
}

// Edge functions are a Deno island. When any exist (i.e. once the
// venice-edge-functions work lands), run `supabase functions serve` as a
// second supervised child so they are live alongside Vite - serve hot-reloads
// the Deno code on edit, so functions need no watcher of their own (unlike the
// schema, they are served, not applied). Gated on a function being present, so
// this is a no-op on a branch without any. Per-function verify_jwt and import
// maps come from config.toml; we pass no overriding flags.
async function serveFunctions() {
  const ls = await runCapture('bash', ['-c', 'ls supabase/functions/*/index.ts 2>/dev/null']);
  if (!(ls.code === 0 && ls.stdout.trim())) return;
  info('serving edge functions (supabase functions serve, hot-reload)');
  funcsChild = spawn('supabase', ['functions', 'serve'], { stdio: 'inherit', detached: true });
  recordChildGroup(REPO_ROOT, {
    pgid: funcsChild.pid,
    label: 'functions serve',
    match: ['supabase', 'functions', 'serve'],
  });
  funcsChild.on('error', (err) => warn(`could not start functions serve: ${err.message}`));
  // serve is a supporting service, not the lifecycle driver - Vite is. If it
  // dies on its own, warn but keep the session up (the frontend is unaffected);
  // restart dev-start to bring functions back. During teardown the exit is
  // expected, so stay quiet.
  funcsChild.on('close', (code) => {
    if (!shuttingDown) {
      warn(`functions serve exited (code ${code}); functions are no longer served - restart dev-start to resume them.`);
    }
  });
}

// Local stand-in for the hosted pg_cron jobs (embedding backfill +
// autonomous wiki sweep). The local stack has no pg_cron/pg_net, so the
// schedules in schema.sql no-op here, and with the browser workers deleted
// nothing else drains either queue in local dev. So dev-start runs the shim
// as a third supervised child (same lifecycle as Vite / functions-serve),
// POSTing /backfill, /wiki-sweep, and /wiki-librarian-sweep on an interval.
// On by default; set
// NAK_DEV_BACKFILL=0 to disable. The cost is bounded: an idle tick is free (a
// local claim query, no Venice call), and a tick only spends Venice when there
// is actually eligible work - the same work hosted cron would do. Honours
// NAK_BACKFILL_INTERVAL via the inherited env. See scripts/dev-backfill-cron.mjs.
function serveBackfillShim() {
  const v = process.env.NAK_DEV_BACKFILL;
  if (v !== undefined && ['0', 'false', 'off', 'no'].includes(v.toLowerCase())) return;
  info('cron shim on (set NAK_DEV_BACKFILL=0 to disable) - ticking backfill + wiki sweeps on an interval');
  backfillChild = spawn('node', [resolve(REPO_ROOT, 'scripts/dev-backfill-cron.mjs')], {
    stdio: 'inherit',
    detached: true,
  });
  recordChildGroup(REPO_ROOT, {
    pgid: backfillChild.pid,
    label: 'backfill shim',
    match: ['dev-backfill-cron.mjs'],
  });
  backfillChild.on('error', (err) => warn(`could not start backfill shim: ${err.message}`));
  backfillChild.on('close', (code) => {
    if (!shuttingDown) {
      warn(`backfill shim exited (code ${code}); embeddings will not drain until restart.`);
    }
  });
}

// Printed once, before the Vite server takes over the terminal, so the
// first-run import steps stay visible above the dev-server log. The import
// is a one-time act per browser - the local client key and the config file
// are stable across sessions - so on later runs this is just a reminder.
function printGettingStarted() {
  console.log('');
  console.log(`  ${style.bold('First time:')} in the app, ${style.bold('Setup -> Import from JSON')} -> pick ${style.cyan('nak-local-config.json')},`);
  console.log(`  click Save and continue, then log in: ${style.bold(DEV_EMAIL)} / ${style.bold(DEV_PASSWORD)}`);
  console.log(`  Studio: ${style.cyan('http://127.0.0.1:54323')}   Stop everything: ${style.bold('Ctrl-C')}`);
  console.log('');
}

// ---------------------------------------------------------------------------
// Foreground lifecycle. The supervised children (Vite always; edge-function
// serve + the backfill shim when functions exist) run with inherited stdio,
// each in its OWN process group (spawn detached, pgid == child pid).
// Teardown (`supabase stop` + the group kills) must run on every exit path -
// a clean Ctrl-C, a child crash, or a kill signal - so the stack never
// outlives the command. The signal handlers are installed before the first
// child spawns: once any child exists, a signal has to tear the session
// down, not strand it.
// ---------------------------------------------------------------------------
let viteChild = null;
let funcsChild = null;
let backfillChild = null;
let shuttingDown = false;

// Stop a supervised child's whole process group and wait for it to
// actually die. The port-holders are grandchildren via their
// launchers (node -> pnpm -> vite; the supabase CLI keeps helpers
// like `docker logs -f`), so signaling the launcher and hoping it
// forwards is what leaked processes historically: a launcher that
// dies without forwarding leaves the grandchild reparented to init,
// still holding its port. The detached spawn makes each child a
// process-group leader, so the group signal reaches every
// descendant; SIGKILL follows if anything ignored the term signal.
// This works even after the direct child has already exited (its
// group lives while any member does), which is the straggler case
// the old child-only kill missed.
async function killChild(child) {
  if (!child || child.pid === undefined) return true;
  return killGroup(child.pid);
}

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  const kills = await Promise.all([killChild(viteChild), killChild(funcsChild), killChild(backfillChild)]);
  // The pidfile exists so `mise run dev-stop` can finish a teardown
  // this process failed to complete. All groups dead: the record has
  // served its purpose. Any survivor: keep it - dev-stop verifies the
  // recorded identity before killing, so a stale file is harmless.
  if (kills.every(Boolean)) {
    clearPidfile(REPO_ROOT);
  } else {
    warn(`some dev processes survived teardown - leaving ${PIDFILE_NAME} for \`mise run dev-stop\` to finish the job.`);
  }
  // Remove the auto-login seam we installed so it can't leak into a later
  // `dev-frontend` (cloud-pointed) session. Only touch a file we wrote.
  if (wroteEnvLocal) {
    try {
      unlinkSync(ENV_LOCAL);
    } catch {
      // Already gone (developer deleted it, or a racing teardown). Nothing
      // to clean up - the next dev-start rewrites it from scratch.
    }
  }
  console.log(`\n  ${style.dim('Stopping the local stack...')}`);
  // Best-effort: even if `supabase stop` fails (already down, daemon gone),
  // we still exit. `mise run dev-stop` is the manual fallback.
  await runInherit('supabase', ['stop']).catch(() => {});
  process.exit(code);
}

// Orphan watch. Ctrl-C and SIGTERM reach the handlers below, but a SIGKILL to
// the mise wrapper bypasses them: mise does not forward signals, so the killed
// wrapper orphans this whole tree and it serves forever with no teardown
// (verified live - a kill round left vite up and `supabase stop` never ran).
// Raw mise tasks run the script as a direct child of mise, and Node keeps
// process.ppid current when the parent dies, so poll it: a changed ppid means
// the supervisor is gone and the teardown contract has to fire itself.
// unref'd so it never holds the event loop open on its own.
const SUPERVISOR_PID = process.ppid;
function watchForOrphaning() {
  let fired = false;
  const timer = setInterval(() => {
    if (process.ppid === SUPERVISOR_PID || fired) return;
    fired = true; // the interval keeps ticking until exit completes; warn once
    warn('Parent process (mise / shell) is gone - running teardown so the stack does not outlive the command.');
    void shutdown(0);
  }, 5000);
  timer.unref();
}

// Backend liveness. The stack can vanish underneath a running session: a
// Docker Desktop quit+restart wipes the containers if `docker container
// prune` runs, and then vite keeps serving a frontend against a dead API
// while every shim tick logs "fetch failed" - one such zombie sat unnoticed
// for four days. Poll the GoTrue health route; three consecutive misses
// (a 30s tolerance that rides out Docker restart blips) means the stack is
// conclusively gone and the whole dev session tears down. unref'd for the
// same reason as the orphan watch.
const HEALTH_INTERVAL_MS = 10_000;
const HEALTH_MAX_STRIKES = 3;
function watchBackendHealth(apiUrl) {
  let strikes = 0;
  const timer = setInterval(async () => {
    // Teardown is already running (user-initiated, orphan watch, or a
    // previous strike): stay quiet and let it finish without
    // interleaved strike warnings.
    if (shuttingDown) return;
    let healthy = false;
    try {
      const res = await fetch(`${apiUrl}/auth/v1/health`, { signal: AbortSignal.timeout(5000) });
      healthy = res.ok;
    } catch {
      // Transport failure (connection refused, timeout) - counts as a strike.
      // Deliberately silent: the strike messages below do the talking.
    }
    if (healthy) {
      if (strikes >= HEALTH_MAX_STRIKES) info('local stack reachable again');
      strikes = 0;
      return;
    }
    strikes += 1;
    if (strikes === 1) {
      warn('Local Supabase API unreachable - retrying (blips recover; three misses stop the session).');
    } else if (strikes >= HEALTH_MAX_STRIKES) {
      warn(
        `Local Supabase API still unreachable after ${HEALTH_MAX_STRIKES} checks - ` +
          'the containers may be gone (docker restart / container prune). Stopping the dev session.'
      );
      hint('Run `mise run dev-start` again to bring the stack back up.');
      void shutdown(1);
    }
  }, HEALTH_INTERVAL_MS);
  timer.unref();
}

function runVite() {
  console.log(`  ${style.green('Starting Vite.')} The dev server log follows; ${style.bold('Ctrl-C')} stops the server and the stack.\n`);
  viteChild = spawn('pnpm', ['dev'], { stdio: 'inherit', detached: true });
  recordChildGroup(REPO_ROOT, { pgid: viteChild.pid, label: 'vite (pnpm dev)', match: ['pnpm', 'dev'] });
  // A failed vite spawn used to bail out of the process with the other
  // supervised children already running - exactly the leak this file
  // exists to prevent. Teardown instead: kill the survivors, stop the
  // stack, exit nonzero.
  viteChild.on('error', (err) => {
    warn(`Failed to start Vite: ${err.message}`);
    void shutdown(1);
  });
  // Vite exiting on its own (crash, or the user quit it) tears the stack down
  // too, preserving the "setup does not outlive the command" contract.
  viteChild.on('close', (code) => void shutdown(code ?? 0));
}

async function main() {
  // Signal handlers come before the first child spawn: once
  // functions-serve or the shim exists, a signal must tear the
  // session down instead of stranding the detached children. (They
  // used to be installed in runVite - too late, since two children
  // had already spawned by then.)
  process.on('SIGINT', () => void shutdown(0));
  process.on('SIGTERM', () => void shutdown(0));
  watchForOrphaning();
  banner('Nak - isolated local dev');
  await preflight();
  const { apiUrl, dbUrl, appClientKey, secretKey } = await ensureStack();
  await applySchema(dbUrl);
  await seedUser(apiUrl, secretKey);
  const veniceKey = await collectVeniceKey();
  await seedAppConfig(dbUrl, veniceKey);
  writeConfig(apiUrl, appClientKey);
  await serveFunctions();
  serveBackfillShim();
  watchSchema(dbUrl);
  watchBackendHealth(apiUrl);
  printGettingStarted();
  runVite();
}

main().catch((err) => {
  bail(err.message || String(err));
});
