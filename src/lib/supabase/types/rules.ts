/**
 * Rule-domain row types: rules, their changelog, and the
 * nearest-by-statement dedup hit. Re-exported through `../../supabase.ts`
 * so consumers keep importing from `$lib/supabase`.
 */

/**
 * A per-user rule for how Nak should behave: a one-line `statement`
 * ("lead with the diff when I ask for code") bound to a `situation`
 * (the semantic match surface - the text the fire path embeds) and a
 * `rationale` (what happened to earn it). The embedding column exists
 * on the table but is never shipped to the client (2048 floats).
 *
 * `confidence` is the confirm/disconfirm posterior (k=5 pseudo-counts,
 * prior 0.5 - see rules_adjust_confidence in supabase/schema.sql and
 * thatch's scoring-engine.ts, the model this table adapts). It moves
 * ONLY through the explicit confirm/disconfirm signals; there is no
 * decay. `enabled` is the user's per-row kill switch: false rows never
 * fire, render gray, and stay editable.
 *
 * `last_author` records who last wrote the CONTENT (panel = 'user',
 * chat tool = 'assistant'); signal ops and the enable toggle change
 * no content and deliberately leave it alone.
 *
 * `status` is the review state. 'active' rows fire and browse
 * normally (every pre-worker row plus chat/panel captures). 'pending'
 * rows were mined by the capture worker from settled conversations
 * and await the user's drawer approval; they never fire. 'declined'
 * is a permanent reject verdict: never fires, stays embedded so the
 * dedup keeps suppressing future twins (see docs/dev/rules.md and
 * docs/dev/plans/rules-capture-plan.md).
 */
export type RuleStatus = 'active' | 'pending' | 'declined';

export interface Rule {
  id: string;
  statement: string;
  situation: string;
  rationale: string | null;
  enabled: boolean;
  confidence: number;
  confirm_count: number;
  disconfirm_count: number;
  fire_count: number;
  last_fired_at: string | null;
  last_author: 'user' | 'assistant';
  status: RuleStatus;
  created_at: string;
  updated_at: string;
}

/**
 * One row of the rules changelog: a single mutation or explicit
 * signal, captured at the time of the change. Unlike the memory
 * changelog (which excludes confidence-only ops as nudge churn), the
 * rules changelog DELIBERATELY logs confirm/disconfirm - an explicit
 * signal is the rule's evidence history, the thing the history
 * surface exists to show. `rule_id` is null when the underlying rule
 * has since been hard-deleted (the FK uses ON DELETE SET NULL);
 * `statement_at_change` is the snapshot taken at write time so the
 * row still reads meaningfully without a join. Fires are NOT logged
 * here (they'd swamp the signal history); they live on the rule row's
 * fire_count / last_fired_at.
 */
export type RuleChangelogKind =
  | 'create'
  | 'update'
  | 'delete'
  | 'confirm'
  | 'disconfirm';

export interface RuleChangelogEntry {
  id: string;
  rule_id: string | null;
  kind: RuleChangelogKind;
  statement_at_change: string;
  message: string;
  created_at: string;
  /**
   * The statement's char length either side of the change (the
   * memory/wiki changelog twin). NULL means unknown - a row written
   * before the columns existed, or a write that does not touch the
   * statement (a signal, the enable toggle, a decline) - and is
   * distinct from 0, which means genuinely empty (nothing before a
   * create, nothing after a delete). See the column comments in
   * supabase/schema.sql.
   */
  chars_before: number | null;
  chars_after: number | null;
}

export function coerceRuleChangelogKind(
  raw: unknown
): RuleChangelogKind | null {
  return raw === 'create' ||
    raw === 'update' ||
    raw === 'delete' ||
    raw === 'confirm' ||
    raw === 'disconfirm'
    ? raw
    : null;
}

export function coerceRuleChangelogEntry(
  raw: Record<string, unknown>
): RuleChangelogEntry | null {
  const id = raw.id;
  const kind = coerceRuleChangelogKind(raw.kind);
  if (typeof id !== 'string' || !kind) return null;
  const ruleIdRaw = raw.rule_id;
  return {
    id,
    rule_id:
      typeof ruleIdRaw === 'string' && ruleIdRaw.length > 0
        ? ruleIdRaw
        : null,
    kind,
    statement_at_change:
      typeof raw.statement_at_change === 'string'
        ? raw.statement_at_change
        : '',
    message: typeof raw.message === 'string' ? raw.message : '',
    created_at: String(raw.created_at ?? ''),
    // Anything non-numeric coerces to null ("unknown size"), which is
    // what a pre-columns row carries. Coercing to 0 instead would make
    // an unrecorded size render as an empty body.
    chars_before: coerceRuleCharCount(raw.chars_before),
    chars_after: coerceRuleCharCount(raw.chars_after),
  };
}

function coerceRuleCharCount(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/**
 * Defensive coercer for the last_author column (the skills twin's
 * shape): unknown values read as 'user' so a drifted server payload
 * can't poison the panel's authorship display.
 */
export function coerceRuleLastAuthor(raw: unknown): 'user' | 'assistant' {
  return raw === 'assistant' ? 'assistant' : 'user';
}

/**
 * Defensive coercer for the status column: missing (a pre-migration
 * projection - the column post-dates the feature) or unknown (a
 * future value read by a stale client) reads as 'active', which is
 * what every pre-status row and a well-behaved default are. The twin
 * of coerceRuleLastAuthor.
 */
export function coerceRuleStatus(raw: unknown): RuleStatus {
  return raw === 'pending' || raw === 'declined' ? raw : 'active';
}

/**
 * One-row live health snapshot for the Rules diagnostics page (the Rules
 * drawer tab's default surface). Computed by the `rules_health_snapshot`
 * RPC; no stored history. The pending buckets are mutually exclusive and
 * sum to `pending` - see the RPC's comment in supabase/schema.sql for the
 * bucket order and the machine constants they mirror (48h age gate, the
 * 8-attempt budget/pin, the 30-day reap grace).
 */
export interface RulesHealthSnapshot {
  // Population: the three review states.
  active: number;
  pending: number;
  declined: number;
  // The pending drain. `claimable` is the claim RPC's full predicate -
  // the queue depth exactly as the judgment worker sees it.
  pendingClaimable: number;
  pendingInFlight: number;
  pendingWaitingAge: number;
  pendingWaitingEmbed: number;
  pendingPinned: number;
  /** Panel-edited exile: the machine never disposes a row the human
   *  last wrote (only the drawer can). */
  pendingHumanHold: number;
  // Judging ledger: evidence sums over the live corpus (deleted rows
  // take their counts with them; the transitions below are the
  // all-time record).
  judgedAttemptsSum: number;
  groundedSum: number;
  contradictedSum: number;
  /** Autonomous transitions to date, counted off the changelog rows the
   *  fold and the reaper wrote. */
  autoActivations: number;
  autoDeletions: number;
  reaped: number;
  // Fires. Rules keep no per-fire event rows, so `firedRecent` counts
  // rules whose most recent fire is inside the 7-day window.
  firesTotal: number;
  firedRecent: number;
  lastRuleFiredAt: string | null;
  /** Mean confidence over active rows; the posterior's prior is 0.5. */
  avgConfidence: number;
  // Worker health. A stuck claim means a tick died mid-batch (the TTL
  // self-heals it within the hour).
  judgmentClaimsStuck: number;
  captureClaimsInFlight: number;
  captureClaimsStuck: number;
  /** Pinned pending rows past the 30-day grace - the reaper's next
   *  take; should drain at the next tick. */
  reapDue: number;
  /** The venice function's rules-sweep stamp (app_config singleton):
   *  when the :21 cron last fired and what that tick did. Null until
   *  the first stamped sweep lands (the columns just shipped). */
  lastSweepTickAt: string | null;
  lastSweepSummary: {
    capture?: Record<string, number>;
    judgment?: Record<string, number>;
  } | null;
}
