import { describe, it, expect, vi } from 'vitest';
import { createServer } from 'node:net';
// @ts-expect-error - .mjs has no declarations, test behavior only
import { parseNakTarget, targetStatusLine, probeLocalStack, checkTargetViability } from '../scripts/lib/target.mjs';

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

describe('targetStatusLine (the early echo)', () => {
  it('states the default and names the linked alternative', () => {
    expect(targetStatusLine('local', true)).toBe(
      'target: local (default; NAK_TARGET=linked selects the cloud project)'
    );
  });

  it('states an explicit target and where it came from', () => {
    expect(targetStatusLine('local', false)).toMatch(/^target: local .+NAK_TARGET=local/);
    expect(targetStatusLine('linked', false)).toBe(
      'target: linked (NAK_TARGET=linked; the linked cloud project)'
    );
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
