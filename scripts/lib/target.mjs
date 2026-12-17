// Shared target resolution for the backup/restore scripts
// (backup.mjs, backup-push.mjs, restore.mjs).
//
// The target comes from --local / --prod flags when given, else the
// NAK_TARGET env var (local | linked), else the default (local). The
// env stays for launchd/scripts/tests; the flags are the operator
// shortcut. (--linked was renamed to --prod; the target VALUE and
// the env vocabulary stay "linked".) Every target-aware run must,
// before any work starts:
//   1. resolve that precedence and print WHICH target it got AND
//      where it came from - an operator staring at a failure needs to
//      know which project the run thought it was talking to, and a
//      flag silently overriding the env (or vice versa) is exactly
//      the kind of surprise the echo exists to prevent;
//   2. prove the target is actually reachable. A dump against a dead
//      local stack otherwise surfaces as a raw pg_dump "connection
//      refused" deep in the pipeline, with no hint that the stack is
//      the problem or that the target can be switched;
//   3. reject unknown NAK_TARGET values loudly. An unrecognized value
//      must not survive to the archive-suffix filter, where it
//      silently matches nothing.
//
// `backup --auth` is target-agnostic and skips all of this; the
// dispatcher rejects target flags on it loudly.
//
// Everything here returns results instead of bailing; the CLI scripts
// own the bail (keeps the module unit-testable).
import { connect } from 'node:net';
import { readAccessToken } from './supabase.mjs';
import { loadState } from './state-file.mjs';

/**
 * Resolve the run's target from CLI flags and the NAK_TARGET env var.
 * Precedence: an explicit --local/--prod flag wins over NAK_TARGET,
 * which wins over the default (local). A flag contradicting the env
 * is not an error - the echo (targetStatusLine) names the override
 * instead, so the resolution is never silent. The flag is named
 * --prod but the target VALUE stays "linked" (NAK_TARGET=linked and
 * the <ts>-linked archive suffix keep their vocabulary).
 * Returns { ok: true, target, source, envValue } or
 * { ok: false, message, recovery }.
 *   source: 'flag' | 'env' | 'default' - where the target came from.
 *   envValue: NAK_TARGET as trimmed ('' when unset), so the echo can
 *     name an overridden or invalid env value.
 */
// Flag name -> target value. --prod targets the linked project; the
// value keeps the "linked" name for NAK_TARGET and archive suffixes.
const FLAG_TARGETS = { '--local': 'local', '--prod': 'linked' };

export function resolveTarget({ argv = [], env = process.env } = {}) {
  const flags = argv.filter((a) => a in FLAG_TARGETS);
  if (flags.length > 1) {
    return {
      ok: false,
      message: `Conflicting target flags: ${flags.join(' ')}`,
      recovery: 'Pass at most one of --local or --prod (an explicit flag overrides NAK_TARGET).',
    };
  }
  const envValue = (env.NAK_TARGET ?? '').trim();
  const flag = flags[0] ? FLAG_TARGETS[flags[0]] : undefined;
  if (flag) return { ok: true, target: flag, source: 'flag', envValue };
  const parsedEnv = parseNakTarget(env);
  if (!parsedEnv.ok) return parsedEnv;
  return {
    ok: true,
    target: parsedEnv.target,
    source: parsedEnv.defaulted ? 'default' : 'env',
    envValue,
  };
}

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
 * Takes the ok-half of resolveTarget's result: the target, the source
 * it resolved from, and the raw env value.
 */
export function targetStatusLine({ target, source, envValue }) {
  if (source === 'flag') {
    // Anti-silence: a flag overriding the env (or beating an invalid
    // env value) must say so on the echo, not just win quietly. The
    // flag is named --prod even though the target value is "linked".
    const overridden =
      envValue !== '' && envValue !== target ? `; overriding NAK_TARGET=${envValue}` : '';
    const flagName = target === 'linked' ? '--prod' : `--${target}`;
    return `target: ${target} (from ${flagName} flag${overridden})`;
  }
  if (source === 'env') {
    const where = target === 'linked' ? 'the linked cloud project' : 'the local dev stack';
    return `target: ${target} (from NAK_TARGET env; ${where})`;
  }
  return 'target: local (default; --prod or NAK_TARGET=linked selects the cloud project)';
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
