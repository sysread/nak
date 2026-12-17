import { describe, it, expect, vi } from 'vitest';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { parseAboutJson, parseLsjson, verifyRemoteAccess, isRemoteConfigured, redactRcloneSecrets } from '../scripts/lib/rclone.mjs';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { recipientFromKeyFileText, encryptFile, decryptFile } from '../scripts/lib/age.mjs';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { archiveMatchesTarget, filterArchivesForTarget, listLocalArchives, pickRestoreSource, normalizeRemoteArchiveName, displayArchiveName, verifyUploadedSize, pickNewestNewArchive } from '../scripts/lib/pcloud-backup.mjs';

// A fake runner: records every command and replays canned results in
// order (the shape runCapture resolves with).
function fakeRunner(results: Array<{ code: number; stdout?: string; stderr?: string }>) {
  const calls: Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }> = [];
  const run = vi.fn(async (cmd: string, args: string[], opts: Record<string, unknown> = {}) => {
    calls.push({ cmd, args, opts });
    const next = results[calls.length - 1] ?? { code: 0, stdout: '', stderr: '' };
    return { code: next.code, stdout: next.stdout ?? '', stderr: next.stderr ?? '' };
  });
  return { run, calls };
}

describe('parseAboutJson (rclone about --json)', () => {
  it('parses the REAL lowercase shape rclone 1.76.1 emits on pCloud', () => {
    // Verbatim from `rclone about pcloud: --json` on 2026-12-17 -
    // the PascalCase-only parser read this healthy response as a
    // failure and --auth bailed (the --auth bug of the same day).
    const parsed = parseAboutJson(`{
\t"total": 2199023255552,
\t"used": 415087048885,
\t"free": 1783936206667
}`);
    expect(parsed).toEqual({
      totalBytes: 2199023255552,
      usedBytes: 415087048885,
      freeBytes: 1783936206667,
      trashedBytes: null,
    });
  });

  it('parses the PascalCase quota shape too (docs surface it that way)', () => {
    const parsed = parseAboutJson(
      '{"Total":2199023255552,"Used":1048576,"Free":2199022206976,"Trashed":512,"Other":0}'
    );
    expect(parsed).toEqual({
      totalBytes: 2199023255552,
      usedBytes: 1048576,
      freeBytes: 2199022206976,
      trashedBytes: 512,
    });
  });

  it('nulls missing fields but keeps the parse when Total is known', () => {
    // Some backends omit Free; the --auth space check must read as
    // "unknown", not crash.
    expect(parseAboutJson('{"Total":1000,"Used":10}')).toEqual({
      totalBytes: 1000,
      usedBytes: 10,
      freeBytes: null,
      trashedBytes: null,
    });
  });

  it('returns null on unusable shapes (no quota fields at all)', () => {
    expect(parseAboutJson('{"Precision":1}')).toBeNull();
    expect(parseAboutJson('not json')).toBeNull();
    expect(parseAboutJson('["array"]')).toBeNull();
  });
});

describe('redactRcloneSecrets (config create echoes the token)', () => {
  const dumped = '[pcloud]\ntype = pcloud\nhostname = api.pcloud.com\ntoken = {"access_token":"SECRETBEARER","token_type":"bearer","expiry":"0001-01-01T00:00:00Z"}';

  it('masks the token JSON on the config-dump line', () => {
    expect(redactRcloneSecrets(dumped)).not.toContain('SECRETBEARER');
    expect(redactRcloneSecrets(dumped)).toContain('[REDACTED]');
  });

  it('masks a bare access_token field', () => {
    expect(redactRcloneSecrets('{"access_token":"SECRETBEARER"}')).toBe('{"access_token":"[REDACTED]"}');
  });

  it('leaves innocent output untouched', () => {
    const clean = 'NOTICE: Waiting for code...\n2026/12/17 NOTICE: Got code';
    expect(redactRcloneSecrets(clean)).toBe(clean);
  });
});

describe('parseLsjson (rclone lsjson)', () => {
  it('parses the real rclone entry shape', () => {
    const parsed = parseLsjson(
      '[{"Path":"2026-12-17-11-00-00-local.tar.gz.age","Name":"2026-12-17-11-00-00-local.tar.gz.age","Size":123,"isDir":false},{"Path":"sub","Name":"sub","Size":0,"isDir":true}]'
    );
    expect(parsed).toEqual([
      { path: '2026-12-17-11-00-00-local.tar.gz.age', name: '2026-12-17-11-00-00-local.tar.gz.age', size: 123, isDir: false },
      { path: 'sub', name: 'sub', size: 0, isDir: true },
    ]);
  });

  it('parses to [] on malformed output (callers see an empty listing, not a crash)', () => {
    expect(parseLsjson('oops')).toEqual([]);
    expect(parseLsjson('{"not":"an array"}')).toEqual([]);
  });
});

describe('archiveMatchesTarget (the suffix safety rule)', () => {
  it('accepts the matching target, with or without .age', () => {
    expect(archiveMatchesTarget('2026-12-17-11-00-00-local.tar.gz', 'local')).toBe(true);
    expect(archiveMatchesTarget('2026-12-17-11-00-00-local.tar.gz.age', 'local')).toBe(true);
    expect(archiveMatchesTarget('2026-12-17-11-00-00-linked.tar.gz.age', 'linked')).toBe(true);
  });

  it('rejects the other target (a linked archive never restores to local)', () => {
    expect(archiveMatchesTarget('2026-12-17-11-00-00-linked.tar.gz', 'local')).toBe(false);
    expect(archiveMatchesTarget('2026-12-17-11-00-00-linked.tar.gz.age', 'local')).toBe(false);
    expect(archiveMatchesTarget('2026-12-17-11-00-00-local.tar.gz.age', 'linked')).toBe(false);
  });

  it('shows old-named archives (no target suffix) for any target', () => {
    expect(archiveMatchesTarget('2026-08-21-09-57-20.tar.gz', 'local')).toBe(true);
    expect(archiveMatchesTarget('2026-08-21-09-57-20.tar.gz', 'linked')).toBe(true);
  });
});

describe('filterArchivesForTarget', () => {
  it('keeps only archives (plain or encrypted), newest first', () => {
    const names = [
      '2026-12-10-00-00-00-local.tar.gz',
      '2026-12-17-00-00-00-local.tar.gz',
      '2026-12-16-00-00-00-linked.tar.gz',
      '2026-12-15-00-00-00-local.tar.gz.age',
      'manifest.json',
      '2026-12-01-00-00-00.tar.gz',
    ];
    expect(filterArchivesForTarget(names, 'local')).toEqual([
      '2026-12-17-00-00-00-local.tar.gz',
      '2026-12-15-00-00-00-local.tar.gz.age',
      '2026-12-10-00-00-00-local.tar.gz',
      '2026-12-01-00-00-00.tar.gz',
    ]);
  });
});

describe('listLocalArchives', () => {
  it('lists, filters, and sorts the backups/ directory (injected readdir)', () => {
    const readdir = vi.fn(() => [
      '2026-12-17-00-00-00-local.tar.gz',
      '2026-12-18-00-00-00-linked.tar.gz',
      'junk.txt',
    ]);
    expect(listLocalArchives('/fake/backups', 'local', readdir as never)).toEqual([
      '2026-12-17-00-00-00-local.tar.gz',
    ]);
  });

  it('never offers an .age leftover as a local pick (it is not decryptable here)', () => {
    const readdir = vi.fn(() => [
      '2026-12-17-00-00-00-local.tar.gz.age',
      '2026-12-16-00-00-00-local.tar.gz',
    ]);
    expect(listLocalArchives('/fake/backups', 'local', readdir as never)).toEqual([
      '2026-12-16-00-00-00-local.tar.gz',
    ]);
  });

  it('returns [] when the directory is unreadable', () => {
    const readdir = vi.fn(() => {
      throw new Error('missing dir');
    });
    expect(listLocalArchives('/fake/backups', 'local', readdir as never)).toEqual([]);
  });
});

describe('pickRestoreSource', () => {
  const base = { hasLocal: true, hasRemote: true, isTTY: true };

  it('validates NAK_BACKUP_SOURCE and honors it', () => {
    expect(pickRestoreSource({ ...base, envSource: 'pcloud' })).toEqual({ source: 'pcloud' });
    expect(pickRestoreSource({ ...base, envSource: 'LOCAL' })).toEqual({ source: 'local' });
    expect(pickRestoreSource({ ...base, envSource: 'usb' }).error).toMatch(/must be/);
  });

  it('an env-picked source with nothing to offer is an error, not a fallback', () => {
    expect(pickRestoreSource({ ...base, hasRemote: false, envSource: 'pcloud' }).error).toMatch(/pcloud/);
    expect(pickRestoreSource({ ...base, hasLocal: false, envSource: 'local' }).error).toMatch(/local/);
  });

  it('a single live source is used without asking', () => {
    expect(pickRestoreSource({ ...base, hasRemote: false })).toEqual({ source: 'local' });
    expect(pickRestoreSource({ ...base, hasLocal: false })).toEqual({ source: 'pcloud' });
  });

  it('two live sources in a non-interactive session need NAK_BACKUP_SOURCE', () => {
    expect(pickRestoreSource({ hasLocal: true, hasRemote: true, isTTY: false }).error).toMatch(/NAK_BACKUP_SOURCE/);
  });

  it('two live sources interactively defer to the picker', () => {
    expect(pickRestoreSource({ hasLocal: true, hasRemote: true, isTTY: true })).toEqual({ source: 'ask' });
  });

  it('nothing available anywhere is an error', () => {
    expect(pickRestoreSource({ hasLocal: false, hasRemote: false, isTTY: true }).error).toMatch(/No archives/);
  });
});

describe('remote archive naming', () => {
  it('normalizeRemoteArchiveName tolerates bare, .tar.gz, .age, and remote-prefixed forms', () => {
    expect(normalizeRemoteArchiveName('2026-12-17-11-00-00-local')).toBe('2026-12-17-11-00-00-local.tar.gz.age');
    expect(normalizeRemoteArchiveName('2026-12-17-11-00-00-local.tar.gz')).toBe('2026-12-17-11-00-00-local.tar.gz.age');
    expect(normalizeRemoteArchiveName('2026-12-17-11-00-00-local.tar.gz.age')).toBe('2026-12-17-11-00-00-local.tar.gz.age');
    expect(normalizeRemoteArchiveName('pcloud:nak-backups/2026-12-17-11-00-00-local.tar.gz')).toBe(
      '2026-12-17-11-00-00-local.tar.gz.age'
    );
  });

  it('displayArchiveName strips the .age suffix and only that', () => {
    expect(displayArchiveName('2026-12-17-11-00-00-local.tar.gz.age')).toBe('2026-12-17-11-00-00-local.tar.gz');
    expect(displayArchiveName('2026-12-17-11-00-00-local.tar.gz')).toBe('2026-12-17-11-00-00-local.tar.gz');
  });
});

describe('verifyUploadedSize (the post-upload belt)', () => {
  const entries = [
    { path: 'other.tar.gz.age', name: 'other.tar.gz.age', size: 99, isDir: false },
    { path: 'mine.tar.gz.age', name: 'mine.tar.gz.age', size: 1234, isDir: false },
  ];

  it('passes when the remote size matches the local byte count', () => {
    expect(verifyUploadedSize(1234, entries, 'mine.tar.gz.age')).toEqual({ ok: true });
  });

  it('fails loudly on a missing remote file or a size mismatch', () => {
    expect(verifyUploadedSize(1234, entries, 'missing.tar.gz.age').ok).toBe(false);
    expect(verifyUploadedSize(999, entries, 'mine.tar.gz.age').ok).toBe(false);
  });
});

describe('pickNewestNewArchive (what did the backup just produce?)', () => {
  it('returns the newest archive that was not there before the run', () => {
    const before = ['2026-12-10-00-00-00-local.tar.gz'];
    const after = [
      '2026-12-10-00-00-00-local.tar.gz',
      '2026-12-17-11-00-00-local.tar.gz',
      '2026-12-16-00-00-00-linked.tar.gz',
    ];
    expect(pickNewestNewArchive(before, after)).toBe('2026-12-17-11-00-00-local.tar.gz');
  });

  it('returns null when the run produced nothing new', () => {
    const names = ['2026-12-10-00-00-00-local.tar.gz'];
    expect(pickNewestNewArchive(names, names)).toBeNull();
  });
});

describe('recipientFromKeyFileText (age key file shape)', () => {
  it('reads the # public key: comment line age-keygen writes', () => {
    const keyFile =
      '# created: 2026-12-17T00:00:00Z\n# public key: age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq\nAGE-SECRET-KEY-1FAKE\n';
    expect(recipientFromKeyFileText(keyFile)).toBe(
      'age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq'
    );
  });

  it('returns null when the comment line is missing or bare', () => {
    expect(recipientFromKeyFileText('AGE-SECRET-KEY-1FAKE\n')).toBeNull();
    expect(recipientFromKeyFileText('# public key:\n')).toBeNull();
  });
});

describe('age CLI wrappers (argv contract, mocked runner)', () => {
  it('encrypt uses --recipient and never reads the private key', async () => {
    const { run, calls } = fakeRunner([]);
    await encryptFile('age1rec', '/src.tar.gz', '/dst.tar.gz.age', run as never);
    expect(calls[0].args).toEqual([
      '--encrypt', '--recipient', 'age1rec', '--output', '/dst.tar.gz.age', '/src.tar.gz',
    ]);
  });

  it('decrypt points --identity at the private key file', async () => {
    const { run, calls } = fakeRunner([]);
    await decryptFile('/key.txt', '/src.age', '/dst.tar.gz', run as never);
    expect(calls[0].args).toEqual([
      '--decrypt', '--identity', '/key.txt', '--output', '/dst.tar.gz', '/src.age',
    ]);
  });
});

describe('verifyRemoteAccess (the --auth verification logic)', () => {
  const aboutOk = { code: 0, stdout: '{"Total":2199023255552,"Used":1048576,"Free":2199022206976}' };

  it('runs about, then the write/delete smoke test, and passes', async () => {
    const { run, calls } = fakeRunner([aboutOk, { code: 0 }, { code: 0 }]);
    const result = await verifyRemoteAccess(run as never);
    expect(result.ok).toBe(true);
    expect(result.about.freeBytes).toBe(2199022206976);
    // Command contract: about --json, rcat, deletefile.
    expect(calls.map((c) => c.args[0])).toEqual(['about', 'rcat', 'deletefile']);
  });

  it('fails without a smoke test when the quota read fails (token dead)', async () => {
    const { run, calls } = fakeRunner([{ code: 1, stderr: 'oauth token expired' }]);
    const result = await verifyRemoteAccess(run as never);
    expect(result.ok).toBe(false);
    expect(result.aboutError).toMatch(/oauth token expired/);
    expect(calls.map((c) => c.args[0])).toEqual(['about']);
  });

  it('reports the smoke test stage on a write failure', async () => {
    const { run } = fakeRunner([aboutOk, { code: 1, stderr: 'access denied' }]);
    const result = await verifyRemoteAccess(run as never);
    expect(result.ok).toBe(false);
    expect(result.smoke).toEqual({ ok: false, stage: 'write', detail: 'access denied' });
  });

  it('reports the delete stage when the marker cannot be removed', async () => {
    const { run } = fakeRunner([aboutOk, { code: 0 }, { code: 1, stderr: 'boom' }]);
    const result = await verifyRemoteAccess(run as never);
    expect(result.ok).toBe(false);
    expect(result.smoke).toEqual({ ok: false, stage: 'delete', detail: 'boom' });
  });
});

describe('isRemoteConfigured', () => {
  it('matches the configured remote name from listremotes', async () => {
    const { run } = fakeRunner([{ code: 0, stdout: 'gdrive:\npcloud:\n' }]);
    expect(await isRemoteConfigured('pcloud', run as never)).toEqual({ ok: true, configured: true, stderr: '' });
  });

  it('reports rclone failure distinctly from "not configured"', async () => {
    const { run } = fakeRunner([{ code: 1, stderr: 'rclone broken' }]);
    expect(await isRemoteConfigured('pcloud', run as never)).toEqual({ ok: false, configured: null, stderr: 'rclone broken' });
  });
});
