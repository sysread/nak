// Unit coverage for the dev-stack process-group lib
// (scripts/lib/dev-pids.mjs): the ps parsing, the pid-identity
// verdicts, the term-then-kill escalation, and the pidfile
// round-trip. All IO is injected - no real processes are signaled.
// The end-to-end kill behavior (real spawns, real groups) is the
// local-stack-lifecycle QA use case's job.
//
// The lib is plain .mjs (allowJs is off): everything imported from it
// is `any`, so the fakes and the lambdas handed to it carry explicit
// annotations to keep the strict gate honest.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { parsePsRows, matchesTokens, decideEntry, groupAlive, killGroup, killRecordedGroups, readPidfile, writePidState, recordChildGroup, clearPidfile, emptyPidState, PIDFILE_NAME } from '../scripts/lib/dev-pids.mjs';

type PsRow = { pid: number; pgid: number; command: string };
type SignalFn = (pid: number, sig: number | string) => void;

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'nak-dev-pids-'));
}

// A signal to a dead group throws ESRCH, matching kill(2).
function esrch(): never {
  throw Object.assign(new Error('gone'), { code: 'ESRCH' });
}

describe('parsePsRows', () => {
  it('parses pid, pgid and command, tolerating leading whitespace', () => {
    const rows: PsRow[] = parsePsRows('  123   99  node scripts/dev-local.mjs\n456 99 sh -c vite\n');
    expect(rows).toEqual([
      { pid: 123, pgid: 99, command: 'node scripts/dev-local.mjs' },
      { pid: 456, pgid: 99, command: 'sh -c vite' },
    ]);
  });

  it('keeps commands that contain numbers and skips junk lines', () => {
    const rows: PsRow[] = parsePsRows('1 2 node 5173 --port 54321\nnot a row\n\n');
    expect(rows).toEqual([{ pid: 1, pgid: 2, command: 'node 5173 --port 54321' }]);
  });
});

describe('matchesTokens', () => {
  it('requires every token to appear in the command', () => {
    expect(matchesTokens('supabase functions serve --dev', ['supabase', 'functions', 'serve'])).toBe(true);
    expect(matchesTokens('supabase functions serve', ['supabase', 'functions', 'deploy'])).toBe(false);
  });

  it('never matches without identity tokens (the paranoia default)', () => {
    expect(matchesTokens('anything at all', [])).toBe(false);
    expect(matchesTokens('anything at all', undefined)).toBe(false);
    expect(matchesTokens('anything at all', ['ok', 42])).toBe(false);
  });
});

describe('decideEntry', () => {
  const entry = { pgid: 99, label: 'vite', match: ['vite'] };

  it('absent when no live member is in the group', () => {
    expect(decideEntry([{ pid: 1, pgid: 2, command: 'vite' }], entry)).toBe('absent');
  });

  it('kill when a member carries the recorded identity', () => {
    const rows: PsRow[] = [
      { pid: 1, pgid: 99, command: 'pnpm dev' },
      { pid: 2, pgid: 99, command: 'node /repo/node_modules/vite.js' },
    ];
    expect(decideEntry(rows, entry)).toBe('kill');
  });

  it('stale when the group is alive but matches nothing (pid reuse)', () => {
    const rows: PsRow[] = [{ pid: 3, pgid: 99, command: 'darkforest-server --world 7' }];
    expect(decideEntry(rows, entry)).toBe('stale');
  });
});

describe('groupAlive', () => {
  it('reports alive when the probe succeeds', () => {
    expect(groupAlive(99, (() => {}) as SignalFn)).toBe(true);
  });

  it('reports dead on ESRCH and alive on EPERM', () => {
    const esrchFn: SignalFn = () => esrch();
    const epermFn: SignalFn = () => {
      throw Object.assign(new Error('foreign'), { code: 'EPERM' });
    };
    expect(groupAlive(99, esrchFn)).toBe(false);
    expect(groupAlive(99, epermFn)).toBe(true);
  });
});

describe('killGroup escalation', () => {
  // A controllable fake group: `dieOn` names the signal that empties
  // it; `initiallyDead` models pid reuse / an already-reaped group.
  // The same fn doubles as the liveness probe (signal 0), and a
  // signal to a dead group throws ESRCH before recording, matching
  // real kill(2).
  function fakeGroup(opts: { dieOn: string; initiallyDead?: boolean }) {
    const signals: string[] = [];
    let now = 1_000_000;
    const dead = (): boolean => opts.initiallyDead || signals.includes(opts.dieOn);
    const signalFn: SignalFn = (_pgid, sig) => {
      if (sig === 0) {
        if (dead()) esrch();
        return;
      }
      if (dead()) esrch();
      signals.push(String(sig));
    };
    return {
      signals,
      signalFn,
      nowFn: (): number => now,
      tick: (ms: number): void => { now += ms; },
    };
  }

  it('TERM alone suffices when the group obeys', async () => {
    const fake = fakeGroup({ dieOn: 'SIGTERM' });
    const ok = await killGroup(99, { signalFn: fake.signalFn, delayFn: async (ms: number) => fake.tick(ms), nowFn: fake.nowFn });
    expect(ok).toBe(true);
    expect(fake.signals).toEqual(['SIGTERM']);
  });

  it('escalates to KILL when the group ignores TERM', async () => {
    const fake = fakeGroup({ dieOn: 'SIGKILL' });
    const ok = await killGroup(99, { signalFn: fake.signalFn, delayFn: async (ms: number) => fake.tick(ms), nowFn: fake.nowFn });
    expect(ok).toBe(true);
    expect(fake.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('reports failure (and stops) when the group survives KILL', async () => {
    const fake = fakeGroup({ dieOn: 'never' });
    const ok = await killGroup(99, { signalFn: fake.signalFn, delayFn: async (ms: number) => fake.tick(ms), nowFn: fake.nowFn });
    expect(ok).toBe(false);
    expect(fake.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('does not signal an already-dead group (ESRCH from the first signal)', async () => {
    const fake = fakeGroup({ dieOn: 'never', initiallyDead: true });
    const ok = await killGroup(99, { signalFn: fake.signalFn, delayFn: async (ms: number) => fake.tick(ms), nowFn: fake.nowFn });
    expect(ok).toBe(true);
    expect(fake.signals).toEqual([]);
  });
});

describe('pidfile round-trip', () => {
  it('writes, reads, dedups by pgid, and clears', () => {
    const root = tmpRoot();
    try {
      expect(readPidfile(root)).toBe(null);
      recordChildGroup(root, { pgid: 11, label: 'vite', match: ['pnpm', 'dev'] });
      recordChildGroup(root, { pgid: 22, label: 'functions serve', match: ['supabase', 'functions', 'serve'] });
      recordChildGroup(root, { pgid: 11, label: 'vite', match: ['pnpm', 'dev'] });
      const state = readPidfile(root);
      expect(state.version).toBe(1);
      expect(state.children.map((c: { pgid: number }) => c.pgid)).toEqual([22, 11]);
      clearPidfile(root);
      expect(readPidfile(root)).toBe(null);
      // clearing twice is fine
      clearPidfile(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('treats a corrupt or foreign pidfile as absent', () => {
    const root = tmpRoot();
    try {
      writePidState(root, { version: 7, children: 'garbage' });
      expect(readPidfile(root)).toBe(null);
      rmSync(join(root, PIDFILE_NAME));
      writePidState(root, emptyPidState());
      // valid state reads back
      expect(readPidfile(root).version).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('killRecordedGroups', () => {
  // Shared fake liveness for a run: the first SIGTERM/SIGKILL signal
  // recorded for any group empties every group (they die instantly on
  // TERM - the common case). Probes (signal 0) fail with ESRCH once
  // any real signal has flown.
  function harness() {
    const signals: string[] = [];
    const warnings: string[] = [];
    const signalFn: SignalFn = (pgid, sig) => {
      if (sig === 0) {
        if (signals.length === 0) return;
        esrch();
      }
      signals.push(`${pgid}:${sig}`);
    };
    return {
      signals,
      warnings,
      runPs: async (): Promise<{ code: number; stdout: string; stderr: string }> => ({ code: 0, stdout: '', stderr: '' }),
      delayFn: async (_ms: number): Promise<void> => {},
      nowFn: (): number => Date.now() + 60_000, // past every grace period
      warn: (msg: string): void => { warnings.push(msg); },
      signalFn,
    };
  }

  it('kills only the verified groups and reports the rest', async () => {
    const h = harness();
    const ps = [
      '10  99 pnpm dev',
      '11  99 node /repo/vite.js',
      '12  55 supabase functions serve',
      '13  77 darkforest-server',
    ].join('\n');
    h.runPs = async (): Promise<{ code: number; stdout: string; stderr: string }> => ({ code: 0, stdout: ps, stderr: '' });
    const root = tmpRoot();
    try {
      writePidState(root, {
        version: 1,
        startedAt: 'x',
        children: [
          { pgid: 99, label: 'vite', match: ['vite'] },
          { pgid: 55, label: 'functions serve', match: ['supabase', 'functions', 'serve'] },
          { pgid: 77, label: 'unknown', match: ['nothing-matches-this'] },
          { pgid: 88, label: 'gone', match: ['vite'] },
        ],
      });
      const result = await killRecordedGroups(root, h);
      expect(result.killed.map((e: { pgid: number }) => e.pgid)).toEqual([99, 55]);
      expect(result.stale.map((e: { pgid: number }) => e.pgid)).toEqual([77]);
      expect(result.absent.map((e: { pgid: number }) => e.pgid)).toEqual([88]);
      expect(result.survived).toEqual([]);
      expect(h.signals).toEqual(['-99:SIGTERM', '-55:SIGTERM']);
      expect(h.warnings.some((w: string) => w.includes('77'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does nothing when the pidfile is missing or empty', async () => {
    const h = harness();
    const result = await killRecordedGroups('/nonexistent-root', h);
    expect(result.killed).toEqual([]);
    expect(h.signals).toEqual([]);
  });

  it('reports a ps failure as a warning without signaling anyone', async () => {
    const h = harness();
    const root = tmpRoot();
    try {
      writePidState(root, { version: 1, startedAt: 'x', children: [{ pgid: 99, label: 'vite', match: ['vite'] }] });
      const result = await killRecordedGroups(root, {
        ...h,
        runPs: async (): Promise<{ code: number; stdout: string; stderr: string }> => ({ code: 1, stdout: '', stderr: 'ps exploded' }),
      });
      expect(result.killed).toEqual([]);
      expect(result.warnings.length).toBe(1);
      expect(h.signals).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
