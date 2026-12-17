// Shared NAK_TARGET handling for the backup/restore scripts
// (backup.mjs, backup-push.mjs, restore.mjs).
//
// Every target-aware run must, before any work starts:
//   1. resolve NAK_TARGET (local | linked, default local) and print
//      which one it got - an operator staring at a failure needs to
//      know WHICH project the run thought it was talking to;
//   2. prove the target is actually reachable. A dump against a dead
//      local stack otherwise surfaces as a raw pg_dump "connection
//      refused" deep in the pipeline, with no hint that the stack is
//      the problem or that NAK_TARGET=linked exists;
//   3. reject unknown NAK_TARGET values loudly. An unrecognized value
//      must not survive to the archive-suffix filter, where it
//      silently matches nothing.
//
// `backup --auth` is target-agnostic and skips all of this.
//
// Everything here returns results instead of bailing; the CLI scripts
// own the bail (keeps the module unit-testable).
import { connect } from 'node:net';
import { readAccessToken } from './supabase.mjs';
import { loadState } from './state-file.mjs';

/**
 * Parse the NAK_TARGET env var. Returns
 * { ok: true, target, defaulted } or { ok: false, message, recovery }.
 * Unset/blank means the documented default (local).
 */
export function parseNakTarget(env = process.env) {
  const raw = (env.NAK_TARGET ?? '').trim();
  if (raw === '') return { ok: true, target: 'local', defaulted: true };
  if (raw !== 'local' && raw !== 'linked') {
    return {
      ok: false,
      message: `NAK_TARGET must be "local" or "linked", got "${raw}"`,
      recovery:
        'Unset NAK_TARGET for the default (local), or set it to linked for the cloud project.',
    };
  }
  return { ok: true, target: raw, defaulted: false };
}

/**
 * The status line every target-aware run prints before any work.
 */
export function targetStatusLine(target, defaulted) {
  if (defaulted) return 'target: local (default; NAK_TARGET=linked selects the cloud project)';
  if (target === 'linked') return 'target: linked (NAK_TARGET=linked; the linked cloud project)';
  return 'target: local (NAK_TARGET=local; the local dev stack)';
}

/**
 * Cheap viability probe for the local stack: a TCP connect to the
 * Postgres port. This never starts the stack (mise run dev-start does
 * that) - it only answers "is anything listening". Resolves true/false;
 * never throws.
 */
export function probeLocalStack({ host = '127.0.0.1', port = 54322, timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = connect({ host, port });
    const settle = (up) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
  });
}

/**
 * Prove the resolved target can accept work. Returns { ok: true } or
 * { ok: false, message, recovery } naming exactly what is missing.
 *
 * `command` is the mise command in the linked-target recovery hint,
 * e.g. "backup --push" or "restore".
 *
 * Linked needs nak's own linkage record: a project ref (env first,
 * then .nak/state.json - the same resolution the Management API calls
 * use) plus a usable access token (SUPABASE_ACCESS_TOKEN or the token
 * `supabase login` stored). Token presence is the check; validating it
 * against the API would burn a network round trip per run.
 */
export async function checkTargetViability({
  target,
  command = 'backup',
  env = process.env,
  probe = probeLocalStack,
  stateLoader = loadState,
  readToken = readAccessToken,
} = {}) {
  if (target === 'local') {
    if (await probe()) return { ok: true };
    return {
      ok: false,
      message:
        'The local Supabase stack is not running (nothing is listening on 127.0.0.1:54322)',
      recovery: `Start it (mise run dev-start) or target the cloud project instead: NAK_TARGET=linked mise run ${command}`,
    };
  }
  const ref =
    env.SUPABASE_PROJECT_REF?.trim() || (await stateLoader())?.supabase?.projectRef;
  if (!ref) {
    return {
      ok: false,
      message:
        'No linked project ref found (SUPABASE_PROJECT_REF is unset and .nak/state.json has no supabase.projectRef)',
      recovery: 'Link the project (mise run supabase-init) or set SUPABASE_PROJECT_REF, then re-run.',
    };
  }
  const token = await readToken();
  if (!token) {
    return {
      ok: false,
      message:
        'No Supabase access token (SUPABASE_ACCESS_TOKEN is unset and the supabase CLI has no stored token)',
      recovery: 'Run `supabase login` once (or set SUPABASE_ACCESS_TOKEN), then re-run.',
    };
  }
  return { ok: true };
}
