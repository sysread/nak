import { describe, it, expect, vi } from 'vitest';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { parseNakTarget, resolveTarget, targetStatusLine, probeLocalStack, checkTargetViability } from '../scripts/lib/target.mjs';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { childTargetFlag } from '../scripts/lib/pcloud-backup.mjs';

const REPO_ROOT = join(__dirname, '..');

describe('parseNakTarget', () => {
  it('defaults to local when unset or blank', () => {
    expect(parseNakTarget({})).toEqual({ ok: true, target: 'local', defaulted: true });
    expect(parseNakTarget({ NAK_TARGET: '' })).toEqual({ ok: true, target: 'local', defaulted: true });
    expect(parseNakTarget({ NAK_TARGET: '  ' })).toEqual({ ok: true, target: 'local', defaulted: true });
  });

  it('accepts local and linked (trimmed), marking explicit choice', () => {
    expect(parseNakTarget({ NAK_TARGET: 'linked' })).toEqual({ ok: true, target: 'linked', defaulted: false });
    expect(parseNakTarget({ NAK_TARGET: ' local ' })).toEqual({ ok: true, target: 'local', defaulted: false });
  });

  it('rejects unknown values loudly instead of matching no archives', () => {
    const parsed = parseNakTarget({ NAK_TARGET: 'prod' });
    expect(parsed.ok).toBe(false);
    expect(parsed.message).toMatch(/must be "local" or "linked", got "prod"/);
    expect(parsed.recovery).toMatch(/NAK_TARGET/);
  });
});

describe('resolveTarget (precedence: flag > env > default)', () => {
  it('env beats the default (explicit choice)', () => {
    expect(resolveTarget({ argv: [], env: {} })).toEqual({
      ok: true, target: 'local', source: 'default', envValue: '',
    });
    expect(resolveTarget({ argv: [], env: { NAK_TARGET: 'linked' } })).toEqual({
      ok: true, target: 'linked', source: 'env', envValue: 'linked',
    });
  });

  it('a flag beats the env, without error', () => {
    expect(resolveTarget({ argv: ['--prod'], env: { NAK_TARGET: 'local' } })).toEqual({
      ok: true, target: 'linked', source: 'flag', envValue: 'local',
    });
    expect(resolveTarget({ argv: ['--local'], env: { NAK_TARGET: 'linked' } })).toEqual({
      ok: true, target: 'local', source: 'flag', envValue: 'linked',
    });
  });

  it('a flag even beats an invalid env (the echo names it instead of an error)', () => {
    expect(resolveTarget({ argv: ['--prod'], env: { NAK_TARGET: 'prod' } })).toEqual({
      ok: true, target: 'linked', source: 'flag', envValue: 'prod',
    });
  });

  it('an invalid env with no flag still rejects loudly', () => {
    const parsed = resolveTarget({ argv: [], env: { NAK_TARGET: 'prod' } });
    expect(parsed.ok).toBe(false);
    expect(parsed.message).toMatch(/must be "local" or "linked", got "prod"/);
  });

  it('conflicting flags reject loudly in either order', () => {
    for (const argv of [['--local', '--prod'], ['--prod', '--local']]) {
      const parsed = resolveTarget({ argv, env: {} });
      expect(parsed.ok).toBe(false);
      expect(parsed.message).toMatch(/^Conflicting target flags: --(local|prod) --(local|prod)$/);
    }
  });

  it('ignores non-target argv (the dispatcher owns --auth/--push)', () => {
    expect(resolveTarget({ argv: ['--push', '--prod'], env: {} })).toEqual({
      ok: true, target: 'linked', source: 'flag', envValue: '',
    });
  });

  it('trims the env value so the echo quotes what was meant', () => {
    expect(resolveTarget({ argv: [], env: { NAK_TARGET: ' linked ' } })).toEqual({
      ok: true, target: 'linked', source: 'env', envValue: 'linked',
    });
  });
});

describe('targetStatusLine (the early echo names the SOURCE)', () => {
  it('default', () => {
    expect(targetStatusLine({ target: 'local', source: 'default', envValue: '' })).toBe(
      'target: local (default; --prod or NAK_TARGET=linked selects the cloud project)',
    );
  });

  it('env', () => {
    expect(targetStatusLine({ target: 'linked', source: 'env', envValue: 'linked' })).toBe(
      'target: linked (from NAK_TARGET env; the linked cloud project)',
    );
    expect(targetStatusLine({ target: 'local', source: 'env', envValue: 'local' })).toBe(
      'target: local (from NAK_TARGET env; the local dev stack)',
    );
  });

  it('flag', () => {
    expect(targetStatusLine({ target: 'linked', source: 'flag', envValue: '' })).toBe(
      'target: linked (from --prod flag)',
    );
  });

  it('a flag overriding the env says so (the anti-silence rule)', () => {
    expect(targetStatusLine({ target: 'linked', source: 'flag', envValue: 'local' })).toBe(
      'target: linked (from --prod flag; overriding NAK_TARGET=local)',
    );
  });

  it('a flag with an agreeing env does not cry override', () => {
    expect(targetStatusLine({ target: 'linked', source: 'flag', envValue: 'linked' })).toBe(
      'target: linked (from --prod flag)',
    );
  });
});

describe('the CLI surface (spawned; only pre-work bails, no stack or network)', () => {
  it('restore reads the target flags: a conflicting pair bails before any work', () => {
    const run = spawnSync(process.execPath, ['scripts/restore.mjs', '--local', '--prod'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/Conflicting target flags: --local --prod/);
  });

  it('the dispatcher rejects a target flag on --auth loudly', () => {
    const run = spawnSync(process.execPath, ['scripts/backup-cli.mjs', '--auth', '--prod'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/Target flags do not apply to --auth/);
  });

  it('the dispatcher rejects the retired --linked with the rename message', () => {
    const run = spawnSync(process.execPath, ['scripts/backup-cli.mjs', '--linked'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/--linked was renamed to --prod/);
    expect(run.stdout).toMatch(/NAK_TARGET=linked is unchanged/);
  });

  it('restore rejects the retired --linked with the rename message', () => {
    const run = spawnSync(process.execPath, ['scripts/restore.mjs', '--linked'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/--linked was renamed to --prod/);
  });

  it('--help exits 0 and prints the usage, naming all four flags', () => {
    const run = spawnSync(process.execPath, ['scripts/backup-cli.mjs', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/Usage: mise run backup/);
    for (const flag of ['--auth', '--push', '--local', '--prod']) {
      expect(run.stdout).toContain(flag);
    }
  });

  it('-h is an alias: same help, exit 0', () => {
    const run = spawnSync(process.execPath, ['scripts/backup-cli.mjs', '-h'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/Usage: mise run backup/);
  });

  it('--help wins over --push: help prints and no backup starts', () => {
    // Short timeout on purpose: if the dispatcher ever fails to exit
    // before dispatching, this must die fast, not run a real backup.
    const run = spawnSync(process.execPath, ['scripts/backup-cli.mjs', '--help', '--push'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/Usage: mise run backup/);
    expect(run.stdout).not.toMatch(/\[Step 1\]/);
  });

  it('conflicting target flags reach resolveTarget\'s accurate message', () => {
    const run = spawnSync(process.execPath, ['scripts/backup-cli.mjs', '--local', '--prod'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/Conflicting target flags: --local --prod/);
  });

  it('restore --help exits 0 and prints the usage', () => {
    const run = spawnSync(process.execPath, ['scripts/restore.mjs', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/Usage: mise run restore/);
    for (const marker of ['LOCAL', 'PCLOUD', '--local', '--prod', 'NAK_BACKUP']) {
      expect(run.stdout).toContain(marker);
    }
    expect(run.stdout).toMatch(/DANGEROUS/);
  });

  it('restore --help wins over --local: help prints, picker never starts', () => {
    // Short timeout on purpose: if the dispatcher ever fails to exit
    // before the flow, this must die fast, not start the picker.
    const run = spawnSync(process.execPath, ['scripts/restore.mjs', '--help', '--local'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/Usage: mise run restore/);
    expect(run.stdout).not.toMatch(/Choose a backup source/);
  });

  it('restore resolves the target from usage_* env vars (mise plumbing)', () => {
    // usage_prod=true must resolve the target to linked WITHOUT any
    // argv: with no project ref on record, the linked viability check
    // bails naming the ref. That exact bail proves the env flag won -
    // a broken plumbing would resolve local instead (and on a live
    // stack walk straight into the picker).
    //
    // NAK_STATE_PATH empties the linkage record for the child: the
    // real .nak/state.json is module-anchored (a cwd change cannot
    // hide it), and without the override this test's verdict depends
    // on whether the machine running it has linked the project. The
    // path is never written - loadState sees no file and returns
    // null.
    const run = spawnSync(process.execPath, ['scripts/restore.mjs'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        NAK_TARGET: '',
        SUPABASE_PROJECT_REF: '',
        NAK_STATE_PATH: join(tmpdir(), `nak-restore-hermetic-${process.pid}.json`),
        usage_prod: 'true',
      },
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/No linked project ref found/);
  });
});

describe('probeLocalStack (real TCP, no stack started)', () => {
  it('sees a live listener', async () => {
    const server = createServer(() => {});
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
    const port = (server.address() as { port: number }).port;
    try {
      expect(await probeLocalStack({ port, timeoutMs: 500 })).toBe(true);
    } finally {
      await new Promise<void>((res) => server.close(() => res()));
    }
  });

  it('reports a dead port as down', async () => {
    // Port 1 on localhost: nothing listens without root; connect
    // refuses immediately (well under the timeout).
    expect(await probeLocalStack({ port: 1, timeoutMs: 250 })).toBe(false);
  });
});

describe('checkTargetViability', () => {
  it('local up is viable', async () => {
    const probe = vi.fn(async () => true);
    expect(await checkTargetViability({ target: 'local', probe })).toEqual({ ok: true });
  });

  it('local down names both fixes (start the stack, or go linked)', async () => {
    const verdict = await checkTargetViability({
      target: 'local',
      command: 'backup --push',
      probe: vi.fn(async () => false),
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toMatch(/local Supabase stack is not running/);
    expect(verdict.message).toMatch(/127\.0\.0\.1:54322/);
    expect(verdict.recovery).toMatch(/mise run dev-start/);
    expect(verdict.recovery).toMatch(/NAK_TARGET=linked mise run backup --push/);
  });

  it('the linked recovery hint carries the calling command through', async () => {
    const verdict = await checkTargetViability({
      target: 'local',
      command: 'restore',
      probe: vi.fn(async () => false),
    });
    expect(verdict.recovery).toMatch(/NAK_TARGET=linked mise run restore/);
  });

  it('linked is viable with an env ref (state never read) and a token', async () => {
    const stateLoader = vi.fn(async () => {
      throw new Error('should not be read when env has the ref');
    });
    const verdict = await checkTargetViability({
      target: 'linked',
      env: { SUPABASE_PROJECT_REF: 'ref123' },
      stateLoader,
      readToken: vi.fn(async () => 'tok'),
    });
    expect(verdict).toEqual({ ok: true });
  });

  it('linked is viable with a state.json ref and no env ref', async () => {
    const verdict = await checkTargetViability({
      target: 'linked',
      env: {},
      stateLoader: vi.fn(async () => ({ supabase: { projectRef: 'ref123' } })),
      readToken: vi.fn(async () => 'tok'),
    });
    expect(verdict).toEqual({ ok: true });
  });

  it('linked without a ref bails naming what is missing', async () => {
    const verdict = await checkTargetViability({
      target: 'linked',
      env: {},
      stateLoader: vi.fn(async () => null),
      readToken: vi.fn(async () => 'tok'),
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toMatch(/SUPABASE_PROJECT_REF/);
    expect(verdict.message).toMatch(/\.nak\/state\.json/);
  });

  it('linked without a token bails naming the token, not the ref', async () => {
    const verdict = await checkTargetViability({
      target: 'linked',
      env: { SUPABASE_PROJECT_REF: 'ref123' },
      stateLoader: vi.fn(async () => null),
      readToken: vi.fn(async () => null),
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toMatch(/access token/);
    expect(verdict.recovery).toMatch(/supabase login/);
  });
});

describe('childTargetFlag (the push -> backup.mjs forward)', () => {
  it('derives the CURRENT flag spelling from the target value', () => {
    // The naive `--${target}` reconstruction resurrected the retired
    // --linked spelling, which the child's resolver ignores - the
    // child fell back to local and Jeff's --push --prod backed up
    // nothing (2026-12-17).
    expect(childTargetFlag('linked')).toBe('--prod');
    expect(childTargetFlag('local')).toBe('--local');
    expect(childTargetFlag('linked')).not.toBe('--linked');
  });
});
