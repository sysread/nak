// rclone CLI helpers for the pCloud backup destination. Every function
// that touches the network takes its runner as an argument (defaulting
// to runCapture) so tests can inject a fake without a live pCloud
// account; binary selection reads NAK_RCLONE_BIN so a test can point
// the scripts at scripts/test-support/fake-rclone.mjs.
import { runCapture } from './shell.mjs';

const defaultRun = (cmd, args, opts) => runCapture(cmd, args, opts);

export function rcloneBin() {
  return process.env.NAK_RCLONE_BIN || 'rclone';
}

// rclone about <remote>: --json prints quota numbers. The key CASE
// differs by surface: the CLI's human table shows PascalCase
// (Total, Used, Free, Trashed) but the --json payload emits
// LOWERCASE keys (verified against rclone 1.76.1 on pCloud - the
// PascalCase-only parser read every real response as a parse
// failure and --auth bailed on a perfectly healthy token). Accept
// both. Backends omit fields they cannot know, so every value is
// nullable; the shape is unusable only when neither Total nor Free
// came back.
export function parseAboutJson(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const val = (k) => num(obj[k] ?? obj[k.toLowerCase()]);
  const parsed = {
    totalBytes: val('Total'),
    usedBytes: val('Used'),
    freeBytes: val('Free'),
    trashedBytes: val('Trashed'),
  };
  if (parsed.totalBytes === null && parsed.freeBytes === null) return null;
  return parsed;
}

// rclone ends a successful `config create` by printing the resulting
// remote config to stdout - INCLUDING the OAuth access token for
// OAuth backends. Anywhere this script prints captured rclone
// output, it must pass it through here first (observed live:
// `config create pcloud pcloud` echoed the full token JSON to the
// terminal; --log-level ERROR does not suppress the dump).
export function redactRcloneSecrets(text) {
  if (!text) return text;
  return text
    .replace(/"access_token"\s*:\s*"[^"]*"/g, '"access_token":"[REDACTED]"')
    .replace(/"token"\s*:\s*"[^"]*"/g, '"token":"[REDACTED]"')
    .replace(/(token\s*=\s*)\S+/g, '$1[REDACTED]');
}

// rclone lsjson prints a JSON array of entries with Path, Name, Size
// and a lowercase `isDir`. Malformed output parses to [] so callers
// see "empty listing" rather than a crash; they distinguish a real
// empty listing from a broken one by the exit code.
export function parseLsjson(text) {
  let rows;
  try {
    rows = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      path: typeof r.Path === 'string' ? r.Path : '',
      name: typeof r.Name === 'string' ? r.Name : '',
      size: typeof r.Size === 'number' ? r.Size : null,
      isDir: r.isDir === true,
    }));
}

// The remote name nak uses (`pcloud` by default). Overridable so
// tests and alternative backends can swap it without editing code.
export function remoteName() {
  return process.env.NAK_RCLONE_REMOTE || 'pcloud';
}

// The remote path all nak archives live under, as a full remote spec.
export function remoteBase() {
  return `${remoteName()}:nak-backups`;
}

export async function listRemotes(run = defaultRun) {
  const res = await run(rcloneBin(), ['listremotes']);
  if (res.code !== 0) return { code: res.code, stderr: res.stderr, remotes: null };
  const remotes = res.stdout
    .split('\n')
    .map((l) => l.trim().replace(/:$/, ''))
    .filter(Boolean);
  return { code: 0, stderr: '', remotes };
}

export async function isRemoteConfigured(name, run = defaultRun) {
  const res = await listRemotes(run);
  if (res.remotes === null) return { ok: false, configured: null, stderr: res.stderr };
  return { ok: true, configured: res.remotes.includes(name), stderr: '' };
}

// `rclone about` is the cheapest authenticated call: a token that no
// longer refreshes fails here, which is how --auth tells a broken
// OAuth state from a healthy one.
export async function aboutRemote(run = defaultRun) {
  const res = await run(rcloneBin(), ['about', remoteBase(), '--json']);
  return {
    code: res.code,
    stderr: res.stderr,
    about: res.code === 0 ? parseAboutJson(res.stdout) : null,
  };
}

export async function listRemoteDir(path, run = defaultRun) {
  const res = await run(rcloneBin(), ['lsjson', path]);
  return {
    code: res.code,
    stderr: res.stderr,
    entries: res.code === 0 ? parseLsjson(res.stdout) : null,
  };
}

// Write + read-back + delete of a marker file inside the backup
// folder. Proves the OAuth token can write (not just read) and that
// the target folder works. deletefile exits non-zero when the file
// does not exist, so a successful pair proves the write landed.
export async function writeDeleteSmokeTest(run = defaultRun, marker = '.nak-write-test') {
  const file = `${remoteBase()}/${marker}`;
  const content = `nak backup write test - ${new Date().toISOString()}\n`;
  const up = await run(rcloneBin(), ['rcat', file], { input: content });
  if (up.code !== 0) {
    return { ok: false, stage: 'write', detail: up.stderr.trim().slice(0, 300) };
  }
  const down = await run(rcloneBin(), ['deletefile', file]);
  if (down.code !== 0) {
    return { ok: false, stage: 'delete', detail: down.stderr.trim().slice(0, 300) };
  }
  return { ok: true };
}

// Full verification used by `backup --auth`: quota readable, then the
// write/delete smoke test. Returns the collected evidence so the
// caller prints it once.
export async function verifyRemoteAccess(run = defaultRun) {
  const result = { ok: false, about: null, smoke: null };
  const about = await aboutRemote(run);
  if (about.code !== 0 || !about.about) {
    result.aboutError = about.stderr.trim().slice(0, 300) || 'quota read failed';
    return result;
  }
  result.about = about.about;
  result.smoke = await writeDeleteSmokeTest(run);
  result.ok = result.smoke.ok;
  return result;
}
