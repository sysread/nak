#!/usr/bin/env node
// mise run backup — dump the database (schema + data) and download all
// storage objects into a timestamped tar.gz under backups/.
//
// Target selection (--local/--prod flag, else NAK_TARGET, else
// local; see scripts/lib/target.mjs for the precedence):
//   local  (default) - the local Supabase stack from mise run
//   dev-start. The stack must be running.
//   linked - the linked cloud project. Requires `supabase
//   link` to have been run (or SUPABASE_PROJECT_REF in the environment).
//
// What gets backed up:
//   schema.sql  — pg_dump --schema-only (public tables, functions,
//   triggers, policies, indexes, sequences)
//   data.sql    — pg_dump --data-only (all schemas: public data, auth
//   users, storage bucket defs + object metadata, cron jobs)
//   storage.sql — a copy of supabase/schema.sql from the repo, included
//   because pg_dump excludes the storage schema and its RLS policies.
//   schema.sql is idempotent and recreates storage policies + bucket
//   defs on restore without conflicting with the data dump.
//   storage/    — one subdirectory per bucket, downloaded via
//   `supabase storage cp -r`. Bucket names are discovered at backup
//   time by listing the running instance.
//   auth-config.json — the project's auth configuration (email
//   templates, provider settings, redirect URLs, SMTP host/user) via
//   the Management API. pg_dump does not capture any of it, and
//   without this file a restored project cannot rebuild its auth.
//   Linked projects only: the local stack has no Management API
//   representation (its auth settings come from supabase/config.toml
//   in the repo). Write-only secret fields (SMTP password, provider
//   secrets) are redacted before writing; see redactAuthConfig.
//   manifest.json — metadata for verification (timestamp, target, sizes,
//   bucket list).
//
// What is NOT backed up (redeploy from the repo instead):
//   - Edge functions (mise run functions-deploy)
//   - Vault secrets (project_url, service_role_key — the pg_cron fleet
//   re-seeds these on restore; see scripts/restore.mjs step 9)
import { mkdirSync, writeFileSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runCapture, which } from './lib/shell.mjs';
import { banner, step, info, ok, warn, bail, style } from './lib/ui.mjs';
import { getAuthConfig } from './lib/supabase.mjs';
import { loadState } from './lib/state-file.mjs';
import { resolveTarget, targetStatusLine, checkTargetViability } from './lib/target.mjs';
import { redactAuthConfig } from './lib/auth-config.mjs';
import { parseBucketList } from './lib/storage-buckets.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const BACKUPS_DIR = join(REPO_ROOT, 'backups');
const SCHEMA_SOURCE = join(REPO_ROOT, 'supabase', 'schema.sql');

// Buckets are discovered at backup time by listing the running
// instance, not hardcoded. This prevents silent data loss if a new
// bucket is added to schema.sql without updating this script.
async function listBuckets(targetArgs) {
  const { stdout, code, stderr } = await runCapture('supabase', [
    'storage', 'ls', 'ss:///', ...targetArgs, '--experimental',
  ]);
  if (code !== 0) {
    bail(
      'Failed to list storage buckets',
      (stderr || stdout).trim().slice(0, 300) || 'Is the Supabase stack running?',
    );
  }
  // Output shape is parsed by parseBucketList (scripts/lib/
  // storage-buckets.mjs): one bucket name per line on some CLI
  // versions, a JSON blob on others.
  return parseBucketList(stdout);
}

const parsedTarget = resolveTarget({ argv: process.argv.slice(2), env: process.env });
if (!parsedTarget.ok) bail(parsedTarget.message, parsedTarget.recovery);
const target = parsedTarget.target;
const targetLabel = target === 'linked' ? 'linked cloud project' : 'local stack';

// Target args for the supabase CLI. LINKED passes --project-ref
// explicitly: --linked reads the gitignored supabase/.temp link
// state, which worktrees and launchd runs do not have (observed
// live 2026-12-17: LegacyProjectNotLinkedError from a worktree).
// LOCAL keeps --local.
let targetArgs;
if (target === 'linked') {
  const ref = process.env.SUPABASE_PROJECT_REF?.trim() || (await loadState())?.supabase?.projectRef;
  if (!ref) {
    bail(
      'No linked project ref found',
      'Set SUPABASE_PROJECT_REF (or run from a checkout with .nak/state.json), then re-run.',
    );
  }
  targetArgs = ['--project-ref', ref];
} else {
  targetArgs = ['--local'];
}

// Resolve the linked project's ref the same way the wizard does: env
// first, then .nak/state.json. Used for the auth-config export.
async function resolveLinkedRef() {
  const envRef = process.env.SUPABASE_PROJECT_REF?.trim();
  if (envRef) return envRef;
  const state = await loadState();
  return state?.supabase?.projectRef ?? null;
}

banner(`Nak — backup (${targetLabel})`);

// State the resolved target, then prove it is reachable - a dump
// against a dead local stack otherwise surfaces as a raw pg_dump
// "connection refused" with no hint the stack is the problem.
info(targetStatusLine(parsedTarget));
const viability = await checkTargetViability({ target, command: 'backup' });
if (!viability.ok) bail(viability.message, viability.recovery);

// Preflight: supabase CLI must be available.
if (!(await which('supabase'))) {
  bail('supabase CLI not found', 'Run through mise (mise run backup) or install the CLI.');
}

// Timestamp: yyyy-mm-dd-HH-MM-SS in local time (the developer's wall
// clock, not UTC — backups are a human activity and the timestamp is
// for the human to read).
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const ts =
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
  `-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;

// Archive name includes the target so local and linked backups
// are distinguishable at a glance and restore can filter by target.
const workDir = join(BACKUPS_DIR, `${ts}-${target}`);
const archivePath = `${workDir}.tar.gz`;

if (existsSync(archivePath)) {
  bail(`Backup already exists: ${archivePath}`);
}

mkdirSync(workDir, { recursive: true });
mkdirSync(join(workDir, 'storage'), { recursive: true });

// --- Step 1: DB schema dump ---
step(1, 'Dumping database schema');
{
  const schemaPath = join(workDir, 'schema.sql');
  info(`supabase db dump ${targetArgs.join(' ')} -> schema.sql`);
  const { code, stderr, stdout } = await runCapture('supabase', [
    'db', 'dump', ...targetArgs, '-f', schemaPath,
  ]);
  if (code !== 0) {
    // The CLI writes its error JSON to STDOUT, not stderr - surface
    // whichever stream has content (observed live: a failed linked
    // dump printed nothing because the bail only showed stderr).
    bail(`Schema dump failed (exit ${code})`, (stderr || stdout).slice(0, 500));
  }
  ok(`Schema dumped`);
}

// --- Step 2: DB data dump ---
step(2, 'Dumping database data (all schemas including auth + storage metadata)');
{
  const dataPath = join(workDir, 'data.sql');
  info(`supabase db dump ${targetArgs.join(' ')} --data-only -> data.sql`);
  const { code, stderr, stdout } = await runCapture('supabase', [
    'db', 'dump', ...targetArgs, '--data-only', '-f', dataPath,
  ]);
  if (code !== 0) {
    bail(`Data dump failed (exit ${code})`, (stderr || stdout).slice(0, 500));
  }
  ok(`Data dumped`);
}

// --- Step 3: Copy schema.sql (for storage policies) ---
step(3, 'Including repo schema.sql (storage policies + idempotent schema)');
{
  if (!existsSync(SCHEMA_SOURCE)) {
    warn('supabase/schema.sql not found — storage policies will not be in the backup');
  } else {
    copyFileSync(SCHEMA_SOURCE, join(workDir, 'storage.sql'));
    ok('Copied schema.sql -> storage.sql');
  }
}

// --- Step 4: Download storage objects ---
step(4, 'Downloading storage objects');
const buckets = await listBuckets(targetArgs);
info(`Discovered ${buckets.length} bucket${buckets.length === 1 ? '' : 's'}: ${buckets.join(', ')}`);
{
  for (const bucket of buckets) {
    // The CLI creates the bucket name as a subdirectory under the
    // destination, so we pass the storage/ parent, not a per-bucket
    // directory. Source URL needs a trailing slash for recursion.
    info(`Bucket: ${bucket}`);

    const { code, stderr, stdout } = await runCapture('supabase', [
      'storage', 'cp', '-r', `ss:///${bucket}/`, join(workDir, 'storage'),
      ...targetArgs, '--experimental', '-j', '4',
    ]);

    if (code !== 0) {
      // An empty bucket makes the CLI exit non-zero with
      // "Object not found: /<bucket>/" on stderr. That is not an
      // error - there is simply nothing to copy. Distinguish it
      // from a genuine failure so an empty bucket does not read as
      // a data-loss warning.
      const clean = (stderr || stdout)
        .replace(/^WARN:.*$/gm, '')
        .trim();
      if (/Object not found/i.test(clean)) {
        info(`Bucket "${bucket}" is empty`);
      } else {
        warn(`Bucket "${bucket}" skipped: ${clean.slice(0, 300) || 'no objects or error'}`);
      }
    } else {
      // Count downloaded files on disk (CLI prints progress to stderr,
      // not stdout, so counting stdout lines is unreliable).
      const bucketDir = join(workDir, 'storage', bucket);
      const { readdirSync, statSync } = await import('node:fs');
      let fileCount = 0;
      function countFiles(dir) {
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry);
          if (statSync(full).isDirectory()) countFiles(full);
          else fileCount++;
        }
      }
      try { countFiles(bucketDir); } catch { fileCount = 0; }
      if (fileCount > 0) {
        ok(`Downloaded ${fileCount} object${fileCount === 1 ? '' : 's'}`);
      } else {
        info(`Bucket "${bucket}" is empty`);
      }
    }
  }
}

// --- Step 5: Export auth config (linked only) ---
let authConfigInfo = null;
if (target === 'local') {
  step(5, 'Auth config export (linked projects only)');
  info('Local stack: auth settings live in supabase/config.toml in the repo, nothing to export');
} else {
  step(5, 'Exporting auth config');
  const ref = await resolveLinkedRef();
  if (!ref) {
    warn('No project ref found (SUPABASE_PROJECT_REF or .nak/state.json) - auth config not exported');
  } else {
    try {
      const config = await getAuthConfig(ref);
      const { clean, dropped } = redactAuthConfig(config);
      writeFileSync(join(workDir, 'auth-config.json'), JSON.stringify(clean, null, 2));
      authConfigInfo = { file: 'auth-config.json', redacted: dropped };
      ok(`Auth config exported${dropped.length ? ` (${dropped.length} secret field${dropped.length === 1 ? '' : 's'} redacted by name)` : ''}`);
    } catch (err) {
      // Non-fatal: a backup without auth config is still worth having.
      warn(`Auth config export failed (non-fatal): ${String(err.message).slice(0, 200)}`);
    }
  }
}

// --- Step 6: Write manifest ---
step(6, 'Writing manifest');
{
  const manifest = {
    timestamp: ts,
    target,
    created: now.toISOString(),
    buckets,
    files: {
      schema: 'schema.sql',
      data: 'data.sql',
      storageSchema: existsSync(join(workDir, 'storage.sql')) ? 'storage.sql' : null,
      authConfig: authConfigInfo,
    },
  };
  writeFileSync(join(workDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  ok('Manifest written');
}

// --- Step 7: Archive ---
step(7, 'Creating tar.gz archive');
{
  info(`tar -czf ${ts}-${target}.tar.gz`);
  const { code, stderr } = await runCapture('tar', [
    '-czf', archivePath,
    '-C', BACKUPS_DIR,
    // The directory on disk is <ts>-<target> (see workDir above); tar
    // must archive the suffixed name.
    `${ts}-${target}`,
  ]);
  if (code !== 0) {
    bail(`tar failed (exit ${code})`, stderr.slice(0, 500));
  }

  // Clean up the unzipped directory — only the archive remains.
  rmSync(workDir, { recursive: true, force: true });
  ok(`Archive: ${archivePath}`);
}

console.log(`\n${style.green('Done.')}${style.dim(' To restore: mise run restore')}`);
