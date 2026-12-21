// Process-group bookkeeping for the local dev stack, shared by
// scripts/dev-local.mjs (the writer/owner of the spawned children)
// and scripts/dev-stop.mjs (the crash-cleanup fallback that must kill
// what a dead dev-start left behind).
//
// The problem this solves: the dev session's port-holders are
// GRANDCHILDREN of the script (node -> pnpm -> vite; the supabase CLI
// additionally isolates helpers like `docker logs -f` in their own
// process groups). Signaling the direct launcher and hoping it
// forwards is not reliable - a launcher that dies without forwarding
// leaves the grandchild reparented to init, still holding its port.
// Each supervised child is therefore spawned detached (own process
// group, pgid == child pid) so the whole tree can be signaled at
// once, and the groups are recorded in a git-ignored pidfile so
// `mise run dev-stop` can finish the job after a dev-start that died
// without teardown (SIGKILL of the script bypasses every in-process
// watch).
//
// Safety: a pgid read from disk can name a DIFFERENT process after a
// reboot (pid reuse). Before signaling, the group's live members are
// checked against the recorded command identity; a group that matches
// nothing is reported stale and skipped, never killed blindly.
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { runCapture } from './shell.mjs';

export const PIDFILE_NAME = '.nak-dev-pids.json';

export function pidfilePath(repoRoot) {
  return resolve(repoRoot, PIDFILE_NAME);
}

// The pidfile's shape: one entry per supervised child process group.
// `match` tokens must ALL appear in a live member's command line for
// the group to be recognized as ours. Empty/missing match tokens are
// treated as unidentifiable (never killed) - a deliberately paranoid
// default, since the only thing worse than an orphan is killing a
// stranger's process.
export function emptyPidState() {
  return { version: 1, startedAt: new Date().toISOString(), children: [] };
}

export function readPidfile(repoRoot) {
  const path = pidfilePath(repoRoot);
  if (!existsSync(path)) return null;
  try {
    const state = JSON.parse(readFileSync(path, 'utf8'));
    if (!state || state.version !== 1 || !Array.isArray(state.children)) return null;
    return state;
  } catch {
    // A torn write (crash mid-write) leaves unparseable JSON; treat as
    // absent. dev-stop still stops the containers - it just can't
    // target natives it doesn't know about.
    return null;
  }
}

export function writePidState(repoRoot, state) {
  writeFileSync(pidfilePath(repoRoot), `${JSON.stringify(state, null, 2)}\n`);
}

// Record one spawned child (its process group) immediately after
// spawn. One read-modify-write per child keeps the crash window where
// a spawned-but-unrecorded child could exist down to a few
// milliseconds.
export function recordChildGroup(repoRoot, entry) {
  const state = readPidfile(repoRoot) || emptyPidState();
  state.children = state.children.filter((c) => c.pgid !== entry.pgid);
  state.children.push(entry);
  writePidState(repoRoot, state);
}

export function clearPidfile(repoRoot) {
  const path = pidfilePath(repoRoot);
  // Tolerant on purpose: dev-stop and a dying dev-start's own
  // teardown can race to remove the record, and the loser's ENOENT
  // is success here.
  try {
    unlinkSync(path);
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }
}

// ---------------------------------------------------------------------------
// Process-group liveness and kill escalation.
//
// A process group exists while ANY member is alive - kill(-pgid, 0)
// succeeds even after the group leader (the direct child we spawned)
// has been reaped, which is exactly the straggler case: the launcher
// died, its grandchild lived on. Signal 0 probes without killing.
// ---------------------------------------------------------------------------

export function groupAlive(pgid, signalFn = process.kill) {
  try {
    signalFn(-pgid, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'ESRCH') return false;
    if (err && err.code === 'EPERM') return true; // alive, owned by someone else
    throw err;
  }
}

// Parse `ps -ax -o pid=,pgid=,command=` output: leading whitespace,
// two numeric columns, then the command (which may contain spaces).
export function parsePsRows(stdout) {
  const rows = [];
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), pgid: Number(m[2]), command: m[3] });
  }
  return rows;
}

export function matchesTokens(command, tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) return false;
  return tokens.every((t) => typeof t === 'string' && command.includes(t));
}

// Verdict for one recorded group, from a ps snapshot:
// - 'absent': no live member in the group (already dead or never
//   spawned) - nothing to do.
// - 'kill': at least one member's command carries the recorded
//   identity, so the group is ours.
// - 'stale': the group has live members but none match - the pid was
//   reused by an unrelated process. Never signal it.
export function decideEntry(rows, entry) {
  const members = rows.filter((r) => r.pgid === entry.pgid);
  if (members.length === 0) return 'absent';
  return members.some((r) => matchesTokens(r.command, entry.match)) ? 'kill' : 'stale';
}

const TERM_GRACE_MS = 3000;
const KILL_GRACE_MS = 1500;
const POLL_MS = 100;

// nowFn is injectable so tests can advance the grace-period clock
// without waiting real time.
async function settle(pgid, graceMs, signalFn, delayFn, nowFn) {
  const deadline = nowFn() + graceMs;
  while (groupAlive(pgid, signalFn)) {
    if (nowFn() >= deadline) return !groupAlive(pgid, signalFn);
    await delayFn(POLL_MS);
  }
  return true;
}

// Signal one process group: SIGTERM first (graceful shutdown - vite
// flushes, the supabase CLI reaps its helpers), then SIGKILL for
// anything that ignored the term signal. Returns true when the group
// is gone.
export async function killGroup(pgid, {
  signalFn = process.kill,
  delayFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  nowFn = Date.now,
} = {}) {
  try {
    signalFn(-pgid, 'SIGTERM');
  } catch (err) {
    if (err && err.code === 'ESRCH') return true;
    throw err;
  }
  if (await settle(pgid, TERM_GRACE_MS, signalFn, delayFn, nowFn)) return true;
  try {
    signalFn(-pgid, 'SIGKILL');
  } catch (err) {
    if (err && err.code === 'ESRCH') return true;
    throw err;
  }
  return settle(pgid, KILL_GRACE_MS, signalFn, delayFn, nowFn);
}

// Work through the pidfile's recorded groups: one ps snapshot, verify
// each group's identity, kill ours with term-then-kill escalation.
// Never throws for per-entry problems - failures land in `warnings`
// so the caller can print them and still continue to `supabase stop`.
export async function killRecordedGroups(repoRoot, {
  runPs = () => runCapture('ps', ['-ax', '-o', 'pid=,pgid=,command=']),
  signalFn = process.kill,
  delayFn,
  nowFn = Date.now,
  warn = () => {},
} = {}) {
  const state = readPidfile(repoRoot);
  const result = { killed: [], absent: [], stale: [], survived: [], warnings: [] };
  if (!state || state.children.length === 0) return result;

  const ps = await runPs();
  if (ps.code !== 0) {
    result.warnings.push(`could not list processes (ps exited ${ps.code}) - skipping native cleanup`);
    warn(result.warnings[0]);
    return result;
  }
  const rows = parsePsRows(ps.stdout);

  for (const entry of state.children) {
    const verdict = decideEntry(rows, entry);
    if (verdict === 'absent') {
      result.absent.push(entry);
      continue;
    }
    if (verdict === 'stale') {
      result.stale.push(entry);
      result.warnings.push(
        `process group ${entry.pgid} (${entry.label}) no longer matches what dev-start spawned - ` +
        'pid likely reused by another process; leaving it alone.'
      );
      warn(result.warnings[result.warnings.length - 1]);
      continue;
    }
    const gone = await killGroup(entry.pgid, { signalFn, delayFn, nowFn });
    if (gone) {
      result.killed.push(entry);
    } else {
      result.survived.push(entry);
      result.warnings.push(
        `process group ${entry.pgid} (${entry.label}) survived SIGKILL - kill it by hand ` +
        '(ps -ax -o pid,pgid,command | grep ' + entry.pgid + ').'
      );
      warn(result.warnings[result.warnings.length - 1]);
    }
  }
  return result;
}
