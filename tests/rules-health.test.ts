/**
 * Rules diagnostics page tests: the pure primitives
 * (src/lib/ui/rules-health.ts), the data-layer wrapper
 * (rulesHealthSnapshot), and the parity pins between the
 * rules_health_snapshot RPC and the machinery's constants.
 *
 * The wrapper test hand-rolls the supabase-js stub (the rules-slice
 * shape) and pins the camelCase coercion + the drifted-payload
 * defaults. The parity pins read supabase/schema.sql the way
 * tests/rules-judgment-schema.test.ts does: the snapshot's bucket
 * literals (48 hours, the 8-attempt budget, the 30-day grace) and the
 * changelog message prefixes MUST stay in lockstep with the claim RPC,
 * the fold, and the reaper, or the page reports a queue the worker
 * does not actually drain. Pure vitest, no DOM.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  RULES_HEALTH_REFRESH_MS,
  RULES_HEALTH_THRESHOLDS,
  drainRows,
  fireRows,
  judgmentPace,
  ledgerRows,
  populationRows,
  rulesHealthHeadline,
  rulesOverallSeverity,
  ruleCountPhrase,
  startRulesHealthAutoRefresh,
  sweepStaleness,
  sweepTickTake,
  workerRows,
} from '../src/lib/ui/rules-health';
import { rulesHealthSnapshot } from '../src/lib/supabase/rules';
import type { RulesHealthSnapshot } from '../src/lib/supabase/types';

// --- fixtures -------------------------------------------------------------

/** A fully-populated snapshot. Buckets sum to pending (the RPC's
 *  mutual-exclusion contract). */
function snapshot(over: Partial<RulesHealthSnapshot> = {}): RulesHealthSnapshot {
  return {
    active: 12,
    pending: 30,
    declined: 4,
    pendingClaimable: 20,
    pendingInFlight: 2,
    pendingWaitingAge: 5,
    pendingWaitingEmbed: 1,
    pendingPinned: 2,
    pendingHumanHold: 0,
    judgedAttemptsSum: 96,
    groundedSum: 14,
    contradictedSum: 3,
    autoActivations: 5,
    autoDeletions: 2,
    reaped: 1,
    firesTotal: 240,
    firedRecent: 7,
    lastRuleFiredAt: '2026-12-20T10:00:00Z',
    avgConfidence: 0.583,
    judgmentClaimsStuck: 0,
    captureClaimsInFlight: 0,
    captureClaimsStuck: 0,
    reapDue: 0,
    lastSweepTickAt: '2026-12-21T09:21:00Z',
    lastSweepSummary: {
      capture: { claimed: 1, candidates: 2 },
      judgment: { judged: 6, activated: 1, deleted: 0, pinned: 1, reaped: 0 },
    },
    ...over,
  };
}

const NOW = Date.parse('2026-12-21T10:00:00Z'); // 39 min after the fixture tick

// --- pending drain ----------------------------------------------------------

describe('drainRows', () => {
  it('names all six buckets and sums to pending', () => {
    const snap = snapshot();
    const rows = drainRows(snap);
    expect(rows).toHaveLength(6);
    const sum = snap.pendingClaimable + snap.pendingInFlight + snap.pendingWaitingAge +
      snap.pendingWaitingEmbed + snap.pendingPinned + snap.pendingHumanHold;
    expect(sum).toBe(snap.pending);
    // Every bucket's value renders its count.
    expect(rows.map((r) => Number(r.value))).toEqual([
      snap.pendingClaimable,
      snap.pendingInFlight,
      snap.pendingWaitingAge,
      snap.pendingWaitingEmbed,
      snap.pendingPinned,
      snap.pendingHumanHold,
    ]);
  });

  it('dots the claimable row at the queue-depth thresholds, others informational', () => {
    expect(drainRows(snapshot({ pendingClaimable: 49 }))[0].sev).toBe('ok');
    expect(drainRows(snapshot({ pendingClaimable: 50 }))[0].sev).toBe('warn');
    expect(drainRows(snapshot({ pendingClaimable: 200 }))[0].sev).toBe('alarm');
    // No other row carries a severity - they describe the machinery
    // working, not a fault.
    for (const row of drainRows(snapshot()).slice(1)) {
      expect(row.sev).toBeUndefined();
    }
  });
});

// --- sweep staleness ---------------------------------------------------------

describe('sweepStaleness', () => {
  const tick = '2026-12-21T09:21:00Z';
  it('a never-recorded tick is ok ("never recorded" is the value row)', () => {
    expect(sweepStaleness(null, NOW)).toBe('ok');
    expect(sweepStaleness('not a date', NOW)).toBe('ok');
  });
  it('the hourly cron: fresh ok, 2h warn, 24h alarm', () => {
    expect(sweepStaleness(tick, NOW)).toBe('ok');
    expect(sweepStaleness(tick, NOW + 0.5 * 3_600_000)).toBe('ok');
    expect(sweepStaleness(tick, NOW + 2 * 3_600_000)).toBe('warn');
    expect(sweepStaleness(tick, NOW + 24 * 3_600_000)).toBe('alarm');
  });
});

// --- worker rows -------------------------------------------------------------

describe('workerRows', () => {
  it('stamps the tick age and dots stuck claims at [1, 3]', () => {
    const rows = workerRows(snapshot(), NOW);
    const tickRow = rows.find((r) => r.label.startsWith('Last sweep tick'))!;
    expect(tickRow.value).toBe('39 min ago');
    expect(tickRow.sev).toBe('ok');
    expect(workerRows(snapshot({ judgmentClaimsStuck: 1 }), NOW).find(
      (r) => r.label === 'Judgment claims stuck (past TTL)',
    )!.sev).toBe('warn');
    expect(workerRows(snapshot({ judgmentClaimsStuck: 3 }), NOW).find(
      (r) => r.label === 'Judgment claims stuck (past TTL)',
    )!.sev).toBe('alarm');
  });

  it('reports the last tick take between the tick age and the stuck rows', () => {
    const rows = workerRows(snapshot(), NOW);
    expect(rows[0].label).toContain('Last sweep tick');
    expect(rows[1].label).toBe("Last tick's take");
    expect(rows[1].value).toBe(
      'mined 2 candidate(s); judged 6 exchange(s) - 1 promoted, 0 deleted, 1 pinned, 0 reaped',
    );
  });

  it('omits the take row when the stamp is missing or empty', () => {
    expect(workerRows(snapshot({ lastSweepSummary: null }), NOW).some(
      (r) => r.label === "Last tick's take",
    )).toBe(false);
    expect(workerRows(snapshot({ lastSweepSummary: {} }), NOW).some(
      (r) => r.label === "Last tick's take",
    )).toBe(false);
  });

  it('renders a judged-only take without capture work', () => {
    const take = sweepTickTake({ judgment: { judged: 0, activated: 0, deleted: 0, pinned: 0, reaped: 0 } });
    expect(take).toBe('judged 0 exchange(s) - 0 promoted, 0 deleted, 0 pinned, 0 reaped');
  });
});

// --- ledger / fires / population / headline ------------------------------------

describe('ledger, fires, population, headline', () => {
  it('rolls up the ledger with the slash-pair and transition counts', () => {
    const rows = ledgerRows(snapshot());
    expect(rows.map((r) => r.value)).toEqual([
      '96', '14 / 3', '5', '2', '1',
    ]);
  });

  it('formats the fire rows and the confidence-vs-prior pair', () => {
    const rows = fireRows(snapshot(), NOW);
    expect(rows.map((r) => r.value)).toEqual([
      '240', '7', '1 day ago', '0.58 (prior 0.50)',
    ]);
    expect(fireRows(snapshot({ lastRuleFiredAt: null }), NOW)[2].value).toBe('never');
  });

  it('lists the three review states and the count phrase', () => {
    expect(populationRows(snapshot()).map((r) => r.value)).toEqual(['12', '30', '4']);
    expect(ruleCountPhrase(1)).toBe('1 rule');
    expect(ruleCountPhrase(5)).toBe('5 rules');
    expect(judgmentPace()).toContain('96/day');
  });

  it('headline copy follows the worst actionable severity', () => {
    expect(rulesHealthHeadline(rulesOverallSeverity(snapshot(), NOW))).toBe('Pipeline healthy');
    expect(rulesHealthHeadline(rulesOverallSeverity(snapshot({ lastSweepTickAt: '2026-12-21T07:00:00Z' }), NOW))).toBe('Needs a look');
    expect(rulesHealthHeadline(rulesOverallSeverity(snapshot({ pendingClaimable: 200 }), NOW))).toBe('Something is stuck');
  });

  it('threshold constants are the documented pairs', () => {
    expect(RULES_HEALTH_THRESHOLDS.pendingClaimable).toEqual([50, 200]);
    expect(RULES_HEALTH_THRESHOLDS.stuckClaims).toEqual([1, 3]);
    expect(RULES_HEALTH_THRESHOLDS.sweepStaleHours).toEqual([2, 24]);
  });
});

// --- data-layer wrapper --------------------------------------------------------

function makeClient(rpcData: unknown, rpcError: string | null = null): SupabaseClient {
  return {
    rpc: vi.fn(async () => ({ data: rpcData, error: rpcError })),
  } as unknown as SupabaseClient;
}

describe('rulesHealthSnapshot wrapper', () => {
  it('coerces the snake_case row to camelCase and structures the summary', async () => {
    const raw = {
      active: 3,
      pending: 7,
      declined: 1,
      pending_claimable: 4,
      pending_in_flight: 0,
      pending_waiting_age: 2,
      pending_waiting_embed: 1,
      pending_pinned: 0,
      pending_human_hold: 0,
      judged_attempts_sum: 22,
      grounded_sum: 5,
      contradicted_sum: 1,
      auto_activations: 2,
      auto_deletions: 0,
      reaped: 0,
      fires_total: 31,
      fired_recent: 2,
      last_rule_fired_at: '2026-12-21T08:00:00Z',
      avg_confidence: 0.61,
      judgment_claims_stuck: 0,
      capture_claims_in_flight: 1,
      capture_claims_stuck: 0,
      reap_due: 0,
      last_sweep_tick_at: '2026-12-21T09:21:00Z',
      last_sweep_summary: { capture: { candidates: 1 }, judgment: { judged: 3 } },
    };
    const snap = await rulesHealthSnapshot(makeClient([raw]));
    expect(snap.pendingClaimable).toBe(4);
    expect(snap.lastRuleFiredAt).toBe('2026-12-21T08:00:00Z');
    expect(snap.lastSweepSummary).toEqual({
      capture: { candidates: 1 },
      judgment: { judged: 3 },
    });
  });

  it('degrades drifted fields to 0 / null rather than NaN-poisoning the panel', async () => {
    const snap = await rulesHealthSnapshot(
      makeClient([{ pending_claimable: 'oops', last_sweep_tick_at: 42, last_sweep_summary: 'nope' }]),
    );
    expect(snap.pendingClaimable).toBe(0);
    expect(snap.lastSweepTickAt).toBeNull();
    expect(snap.lastSweepSummary).toBeNull();
  });

  it('throws the SupabaseError on an rpc error', async () => {
    const client = {
      rpc: vi.fn(async () => ({ data: null, error: { message: 'permission denied' } })),
    } as unknown as SupabaseClient;
    await expect(rulesHealthSnapshot(client)).rejects.toThrow('permission denied');
  });
});

// --- auto-refresh loop -----------------------------------------------------------

/** Hand-rolled handle collection for the refresh loop: the test
 *  drives the interval callback and the visibility listeners
 *  directly, so the cadence assertions need no fake timers. */
function refreshHarness(visible: () => boolean = () => true) {
  const tick: Array<() => void> = [];
  const listeners: Array<() => void> = [];
  let cleared = 0;
  return {
    refresh: vi.fn(),
    fireTick: () => tick.forEach((fn) => fn()),
    fireVisibility: () => listeners.forEach((fn) => fn()),
    get listenerCount() {
      return listeners.length;
    },
    get tickCount() {
      return tick.length;
    },
    get clearedCount() {
      return cleared;
    },
    handles: {
      setInterval: (fn: () => void) => {
        tick.push(fn);
        return tick.length - 1;
      },
      clearInterval: (handle: unknown) => {
        delete tick[handle as number];
        cleared += 1;
      },
      onVisibilityChange: (fn: () => void) => {
        listeners.push(fn);
        return () => {
          listeners.splice(listeners.indexOf(fn), 1);
        };
      },
      isVisible: visible,
    },
  };
}

describe('startRulesHealthAutoRefresh', () => {
  it('pins the desk-pill cadence: one interval at 30s, no immediate fetch', () => {
    // The mount fetch is the panel's first paint; the loop only
    // schedules. 30s mirrors DESK_REFRESH_MS in ui/feedback (shared
    // number, not a shared contract).
    const h = refreshHarness();
    startRulesHealthAutoRefresh(h.refresh, h.handles);
    expect(RULES_HEALTH_REFRESH_MS).toBe(30_000);
    expect(h.tickCount).toBe(1);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('each interval tick refetches', () => {
    const h = refreshHarness();
    startRulesHealthAutoRefresh(h.refresh, h.handles);
    h.fireTick();
    h.fireTick();
    expect(h.refresh).toHaveBeenCalledTimes(2);
  });

  it('a visibility transition refetches only on becoming visible', () => {
    let visible = false;
    const h = refreshHarness(() => visible);
    startRulesHealthAutoRefresh(h.refresh, h.handles);
    h.fireVisibility();
    expect(h.refresh).not.toHaveBeenCalled();
    visible = true;
    h.fireVisibility();
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it('stop tears down the interval and the visibility listener', () => {
    const h = refreshHarness();
    const stop = startRulesHealthAutoRefresh(h.refresh, h.handles);
    expect(h.listenerCount).toBe(1);
    stop();
    expect(h.clearedCount).toBe(1);
    h.fireTick();
    h.fireVisibility();
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.listenerCount).toBe(0);
  });
});

// --- schema parity pins ----------------------------------------------------------

const schema = readFileSync(join(process.cwd(), 'supabase', 'schema.sql'), 'utf8');
const worker = readFileSync(
  join(process.cwd(), 'supabase', 'functions', 'venice', 'agents', 'rules_judgment.ts'),
  'utf8',
);

function fnBody(fn: string): string {
  const start = schema.indexOf(`create or replace function public.${fn}(`);
  expect(start, `function public.${fn} not found in schema.sql`).toBeGreaterThan(0);
  const end = schema.indexOf('$$;', start);
  return schema.slice(start, end);
}

describe('rules_health_snapshot parity', () => {
  it("the snapshot's drain + reap literals match the machinery's constants", () => {
    const body = fnBody('rules_health_snapshot');
    // MIN_AGE_HOURS = 48, in the claim RPC and the snapshot alike.
    expect(body).toContain("interval '48 hours'");
    expect(worker).toContain('MIN_AGE_HOURS = 48');
    // ATTEMPT_BUDGET = 8, the pin floor.
    expect(body).toContain('judged_attempts < 8');
    expect(worker).toContain('ATTEMPT_BUDGET = 8');
    // The reaper's 30-day grace, in the reap-due bucket and the reaper.
    expect(body).toContain("interval '30 days'");
    expect(fnBody('rules_reap_never_evidenced')).toContain("v_grace_days constant int := 30");
  });

  it("the snapshot's changelog prefixes match the fold's and reaper's messages", () => {
    const body = fnBody('rules_health_snapshot');
    const fold = fnBody('rules_apply_judgment');
    const reaper = fnBody('rules_reap_never_evidenced');
    expect(body).toContain("like 'Auto-promoted:%'");
    expect(fold).toContain("'Auto-promoted: grounded in");
    expect(body).toContain("like 'Auto-deleted:%'");
    expect(fold).toContain("'Auto-deleted: contradicted in");
    expect(body).toContain("like 'Never evidenced:%'");
    expect(reaper).toContain("'Never evidenced: reaped after 30 days pending'");
  });

  it('the snapshot is a security invoker (the browser reads it under RLS)', () => {
    const start = schema.indexOf('create or replace function public.rules_health_snapshot(');
    const body = schema.slice(start, schema.indexOf('$$;', start));
    expect(body).toContain('security invoker');
    // No service-role grant: the invoker's own RLS is the boundary.
    expect(schema.slice(start, start + 4000)).not.toContain('grant execute');
  });

  it('the app_config stamp columns exist', () => {
    expect(schema).toContain('rules_last_sweep_tick_at timestamptz');
    expect(schema).toContain('rules_last_sweep_summary jsonb');
  });
});
