#!/usr/bin/env node
// mise run dev-stop — stop the local dev stack COMPLETELY: the native
// processes a crashed dev-start left behind, then the Docker containers.
//
// Why this exists: dev-stop is the crash-cleanup fallback for a
// dev-start that exited without tearing down (SIGKILL of the script
// bypasses every in-process watch). Its old form ran bare
// `supabase stop`, which stops the containers but says nothing to the
// natively-spawned Vite, functions server, and backfill shim - they
// survived, holding their ports until killed by hand (observed live
// 2026-12-20 by a QA delegate). dev-start records each supervised
// child's process group in .nak-dev-pids.json as it spawns; this
// script verifies each recorded group's identity against the live
// process table, kills the ones that are ours (term, then kill for
// holdouts), and only then stops the containers. The pidfile is
// removed when the natives are settled.
//
// Safe to run any time: with no stack and no record it is a clean
// no-op (aside from supabase stop's own "not running" report), and a
// recorded group whose pids were reused by an unrelated process is
// detected and skipped rather than killed (scripts/lib/dev-pids.mjs).
// Anything left over is reported with the exact ps command to finish
// it by hand.
import { resolve } from 'node:path';
import { runInherit } from './lib/shell.mjs';
import { PIDFILE_NAME, readPidfile, clearPidfile, killRecordedGroups } from './lib/dev-pids.mjs';
import { banner, info, ok, warn, style } from './lib/ui.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

// Extra argv goes straight to `supabase stop` (e.g. --no-backup for a
// clean wipe), matching the task's old raw passthrough behavior.
const stopArgs = process.argv.slice(2);

banner('Nak - stop the local dev stack');

// 1) Native orphans first: while the functions server or the shim is
// up it can still be writing, so the natives are settled before the
// containers go down.
const state = readPidfile(REPO_ROOT);
if (!state || state.children.length === 0) {
  info(`no dev-start process record (${PIDFILE_NAME}) - nothing native to stop`);
} else {
  const result = await killRecordedGroups(REPO_ROOT, { warn });
  for (const entry of result.killed) ok(`stopped ${entry.label} (process group ${entry.pgid})`);
  for (const entry of result.absent) info(`${entry.label}: already stopped`);
  // Native processes all settled (killed, absent, or reported as
  // survivors): the record's job is done. Survivors stay reported
  // above; a pidfile pointing at dead groups is noise.
  clearPidfile(REPO_ROOT);
}

// 2) The containers. runInherit rejects on a non-zero exit - the
// "stack was not running" case exits nonzero, same as the old bare
// `supabase stop` did. Best-effort natives-first ordering means a
// failed stop still leaves the natives dead.
try {
  await runInherit('supabase', ['stop', ...stopArgs]);
  console.log(`  ${style.dim('Local stack stopped.')}`);
} catch (err) {
  warn(err.message);
  process.exit(1);
}
