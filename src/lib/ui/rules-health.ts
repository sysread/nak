/**
 * UI-behavior primitives for the Rules diagnostics page (the Rules
 * drawer tab's default surface,
 * src/components/RulesHealthPanel.svelte): the pending-drain bucket
 * rows, the judging-ledger rollups, the worker-health rows, the sweep
 * staleness bands, and the panel headline. Pure functions only - no
 * runes, no Svelte imports, no DOM.
 *
 * The severity classifier is shared with the samskara health panel
 * rather than duplicated (the rules panel imports relativeTime from
 * ./memories for the same reason): `severityFor` / `worstSeverity`
 * classify a count against a [warn, alarm] pair, and this module only
 * owns rules' own thresholds and row assembly.
 *
 * The panel's background refresh also lives here
 * (`startRulesHealthAutoRefresh`) - the timer + visibility wiring
 * takes its browser handles as parameters, so the module stays
 * runnable from tests without a DOM.
 *
 * The stats come from the `rules_health_snapshot` RPC (one row, live);
 * every constant here mirrors a machine constant - MIN_AGE_HOURS (48),
 * ATTEMPT_BUDGET (8), the reaper's 30-day grace, CLAIMS_PER_TICK (4) -
 * and the parity is pinned in tests/rules-health.test.ts.
 */
import { severityFor, worstSeverity, type Severity } from './samskara-health';
import { relativeTime } from './memories';
import type { RulesHealthSnapshot } from '$lib/supabase';

/**
 * Thresholds for the Rules diagnostics page. Each pair is [warn-at,
 * alarm-at] (see severityFor). The judgment worker drains 4 rules per
 * hourly tick (96/day) against a measured ~55/day mining rate, so a
 * claimable depth of 50 is about half a day of drain and 200 is two -
 * deeper than that and the queue is not keeping up. Stuck claims, by
 * contrast, self-heal within the claim TTL (an hour), so tiny bars.
 */
export const RULES_HEALTH_THRESHOLDS = {
  pendingClaimable: [50, 200],
  stuckClaims: [1, 3],
  /** Sweep-tick staleness, in hours: the :21 cron is hourly, so a
   *  2h-old tick is a missed run and a 24h-old one is a dead cron. */
  sweepStaleHours: [2, 24],
} as const satisfies Record<string, readonly [number, number]>;

/**
 * The diagnostics page's auto-refresh cadence: 30 seconds, the same
 * number the desk-liveness pill adopted (DESK_REFRESH_MS in
 * ./feedback). Pinned here rather than imported because the two
 * surfaces share a value, not a contract - either may change its
 * cadence without owing the other a test break.
 */
export const RULES_HEALTH_REFRESH_MS = 30_000;

/** The browser facilities the refresh loop needs, injectable so the
 *  loop is unit-testable without a DOM. */
export interface RulesHealthRefreshHandles {
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  /** Subscribe to document visibility transitions; the callback
   *  fires on every one, the loop filters to visible. Returns the
   *  unsubscribe. */
  onVisibilityChange: (listener: () => void) => () => void;
  isVisible: () => boolean;
}

/**
 * The health panel's background refresh: one interval tick and one
 * refetch on every visibilitychange-back-to-visible, until the
 * returned stop function runs. It does NOT fetch immediately - the
 * caller's mount fetch is the first paint. The visibility refetch
 * exists because a tab returning from the background should not
 * wait out the remaining interval to learn the pipeline drained;
 * a drawer-tab switch away unmounts the panel entirely, so the
 * stop + remount fetch covers that path.
 */
export function startRulesHealthAutoRefresh(
  refresh: () => void,
  handles: RulesHealthRefreshHandles,
): () => void {
  const timer = handles.setInterval(refresh, RULES_HEALTH_REFRESH_MS);
  const onVisibility = (): void => {
    if (handles.isVisible()) refresh();
  };
  const unlisten = handles.onVisibilityChange(onVisibility);
  return () => {
    handles.clearInterval(timer);
    unlisten();
  };
}

/** One labelled row in a health card. `sev` lights the row's dot;
 *  informational rows carry no severity and render no dot. */
export interface RulesHealthRow {
  label: string;
  value: string;
  sev?: Severity;
}

/**
 * Classify the sweep-tick stamp's staleness. A never-recorded tick
 * (the stamp columns just shipped, or a fresh install) is 'ok' and
 * renders "never recorded" - there is no fault to point at yet.
 */
export function sweepStaleness(tickAt: string | null, now: number): Severity {
  if (!tickAt) return 'ok';
  const then = new Date(tickAt).getTime();
  if (Number.isNaN(then)) return 'ok';
  const hours = (now - then) / 3_600_000;
  return severityFor(hours, RULES_HEALTH_THRESHOLDS.sweepStaleHours);
}

/**
 * The pending drain as display rows, in the claim RPC's evaluation
 * order. The buckets are mutually exclusive and sum to `pending`
 * (tests pin that on the fixtures); each label names the machine
 * state in plain terms, with the claimable bucket carrying the
 * queue-depth severity.
 */
export function drainRows(snap: RulesHealthSnapshot): RulesHealthRow[] {
  return [
    {
      label: 'Claimable now (queue depth)',
      value: String(snap.pendingClaimable),
      sev: severityFor(snap.pendingClaimable, RULES_HEALTH_THRESHOLDS.pendingClaimable),
    },
    { label: 'Being judged (claim in flight)', value: String(snap.pendingInFlight) },
    { label: 'Waiting: under the 48h first-crack age', value: String(snap.pendingWaitingAge) },
    { label: 'Waiting: embedding lag', value: String(snap.pendingWaitingEmbed) },
    { label: 'Pinned (judgment budget spent)', value: String(snap.pendingPinned) },
    { label: 'Held for human review (last edited by you)', value: String(snap.pendingHumanHold) },
  ];
}

/**
 * The judging ledger as display rows: evidence sums over the live
 * corpus plus the all-time autonomous transitions the changelog
 * recorded.
 */
export function ledgerRows(snap: RulesHealthSnapshot): RulesHealthRow[] {
  return [
    { label: 'Judged exchanges', value: String(snap.judgedAttemptsSum) },
    {
      label: 'Grounded / contradicted',
      value: `${snap.groundedSum} / ${snap.contradictedSum}`,
    },
    { label: 'Auto-promotions', value: String(snap.autoActivations) },
    { label: 'Auto-deletions', value: String(snap.autoDeletions) },
    { label: 'Reaped (never evidenced)', value: String(snap.reaped) },
  ];
}

/** "4 rules/hr" - the judgment worker's measured drain pace. */
export function judgmentPace(): string {
  return '4 rules/hr (~96/day)';
}

/**
 * The last tick's take, from the app_config summary stamp: a short
 * "mined N candidates; judged N rules (N promoted, N deleted, N
 * pinned, N reaped)" line built from whichever work unit the summary
 * carries. Null when there is no stamp yet (or neither unit reported).
 */
export function sweepTickTake(
  summary: RulesHealthSnapshot['lastSweepSummary'],
): string | null {
  if (!summary) return null;
  const parts: string[] = [];
  const capture = summary.capture;
  if (capture && typeof capture.candidates === 'number') {
    parts.push(`mined ${capture.candidates} candidate(s)`);
  }
  const judgment = summary.judgment;
  if (judgment && typeof judgment.judged === 'number') {
    const details = [
      typeof judgment.activated === 'number' ? `${judgment.activated} promoted` : null,
      typeof judgment.deleted === 'number' ? `${judgment.deleted} deleted` : null,
      typeof judgment.pinned === 'number' ? `${judgment.pinned} pinned` : null,
      typeof judgment.reaped === 'number' ? `${judgment.reaped} reaped` : null,
    ].filter((d): d is string => d !== null);
    parts.push(
      details.length > 0
        ? `judged ${judgment.judged} exchange(s) - ${details.join(', ')}`
        : `judged ${judgment.judged} exchange(s)`,
    );
  }
  return parts.length > 0 ? parts.join('; ') : null;
}

/** Worker-health rows: sweep stamp, stuck claims, the reaper's take. */
export function workerRows(snap: RulesHealthSnapshot, now: number): RulesHealthRow[] {
  const take = sweepTickTake(snap.lastSweepSummary);
  const rows: RulesHealthRow[] = [
    {
      label: 'Last sweep tick (:21 cron)',
      value: snap.lastSweepTickAt ? relativeTime(snap.lastSweepTickAt, now) : 'never recorded',
      sev: sweepStaleness(snap.lastSweepTickAt, now),
    },
    {
      label: 'Judgment claims stuck (past TTL)',
      value: String(snap.judgmentClaimsStuck),
      sev: severityFor(snap.judgmentClaimsStuck, RULES_HEALTH_THRESHOLDS.stuckClaims),
    },
    { label: 'Capture claims in flight', value: String(snap.captureClaimsInFlight) },
    {
      label: 'Capture claims stuck (past TTL)',
      value: String(snap.captureClaimsStuck),
      sev: severityFor(snap.captureClaimsStuck, RULES_HEALTH_THRESHOLDS.stuckClaims),
    },
    {
      label: "Reaper's next take (pinned past 30d grace)",
      value: String(snap.reapDue),
    },
  ];
  if (take) {
    rows.splice(1, 0, { label: "Last tick's take", value: take });
  }
  return rows;
}

/** Fire rows: the fire record is fire_count / last_fired_at per row. */
export function fireRows(snap: RulesHealthSnapshot, now: number): RulesHealthRow[] {
  return [
    { label: 'Fires (all time)', value: String(snap.firesTotal) },
    { label: 'Rules fired (last 7d)', value: String(snap.firedRecent) },
    {
      label: 'Last fired',
      value: snap.lastRuleFiredAt ? relativeTime(snap.lastRuleFiredAt, now) : 'never',
    },
    {
      label: 'Mean confidence (active)',
      value: `${snap.avgConfidence.toFixed(2)} (prior 0.50)`,
    },
  ];
}

/** Population rows: the three review states. */
export function populationRows(snap: RulesHealthSnapshot): RulesHealthRow[] {
  return [
    { label: 'Active', value: String(snap.active) },
    { label: 'Pending candidates', value: String(snap.pending) },
    { label: 'Declined (permanent veto)', value: String(snap.declined) },
  ];
}

/**
 * Worst severity across the page's actionable signals - the panel
 * headline dot: queue depth, stuck claims (both workers), sweep
 * staleness.
 */
export function rulesOverallSeverity(snap: RulesHealthSnapshot, now: number): Severity {
  return worstSeverity([
    severityFor(snap.pendingClaimable, RULES_HEALTH_THRESHOLDS.pendingClaimable),
    severityFor(snap.judgmentClaimsStuck, RULES_HEALTH_THRESHOLDS.stuckClaims),
    severityFor(snap.captureClaimsStuck, RULES_HEALTH_THRESHOLDS.stuckClaims),
    sweepStaleness(snap.lastSweepTickAt, now),
  ]);
}

/**
 * Headline copy for the panel's overall severity dot. One phrase per
 * severity tier; the dot itself carries the color.
 */
export function rulesHealthHeadline(overall: Severity): string {
  if (overall === 'ok') return 'Pipeline healthy';
  if (overall === 'warn') return 'Needs a look';
  return 'Something is stuck';
}

/** "N rule" / "N rules" - the population caption. */
export function ruleCountPhrase(count: number): string {
  return `${count} rule${count === 1 ? '' : 's'}`;
}
