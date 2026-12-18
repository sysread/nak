/**
 * UI-behavior primitives for the inline rules-changelog panel.
 * Pure functions only - no runes, no Svelte imports, no DOM.
 * The companion `src/components/RulesChangelogPanel.svelte` composes
 * these with its own framework-native reactivity (the page-list rune,
 * the pagination, the `onRuleChange` subscription, the async fetch
 * orchestration, and the markup).
 *
 * Parallel to `src/lib/ui/memory-changelog-panel.ts`; the rules
 * changelog swaps the memory body for the statement as the measured
 * size, and adds the signal kinds (confirm / disconfirm are logged
 * here by design - D7).
 */
import type { RuleChangelogEntry } from '../supabase';

/**
 * Page size for the changelog fetch. Same "useful screenful" value
 * the memory changelog uses; the (user_id, created_at desc) index
 * makes the range scan cheap, but more rows per request means more
 * layout work the moment the panel mounts.
 */
export const PAGE_SIZE = 50;

/**
 * Display label for a changelog kind. Maps the database verbs to the
 * user-facing past tenses the chip carries. The signal kinds are the
 * delta vs the memory changelog's vocabulary: an explicit
 * confirm/disconfirm is the rule's evidence history (D7), so it
 * reads as its own action rather than churn.
 */
export function kindLabel(kind: RuleChangelogEntry['kind']): string {
  if (kind === 'create') return 'Added';
  if (kind === 'update') return 'Edited';
  if (kind === 'confirm') return 'Confirmed';
  if (kind === 'disconfirm') return 'Disconfirmed';
  return 'Deleted';
}

/**
 * Compact locale-aware timestamp. Matches the format the wiki and
 * memory changelogs use so the changelog-style surfaces read the
 * same. Falls back to the raw ISO string on parse failure rather
 * than rendering an "Invalid Date".
 */
export function formatChangelogStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Whether the row's label should render as a clickable link to the
 * underlying rule. False when the rule was deleted (`kind ===
 * 'delete'`) or when the FK was cleared by the on-delete-set-null
 * trigger. The delete-kind guard is belt-and-braces - the FK clear
 * should have fired - but the second check costs nothing and
 * prevents a link to a row that may already be gone in some race.
 */
export function canOpenRule(entry: RuleChangelogEntry): boolean {
  return entry.rule_id !== null && entry.kind !== 'delete';
}

/**
 * Below this many characters of change, the delta is noise - a reworded
 * clause, a fixed typo - and rendering it on every row would bury the
 * edits that actually moved a rule's size. Roughly a long sentence.
 * Mirrors the memory panel's noise floor.
 */
const SIZE_DELTA_FLOOR_CHARS = 120;

export interface RuleSizeDelta {
  /** Signed change, for the caller's up/down styling. */
  chars: number;
  /** Rendered chip text, e.g. "+412" / "-1,203". */
  label: string;
  /** True once the change is large enough to deserve visual emphasis. */
  significant: boolean;
}

/**
 * The size-delta chip for a changelog row, or null when there is
 * nothing worth showing. Parallel to `memorySizeDelta` in the memory
 * panel; same noise floor and significance threshold.
 *
 * Null in three distinct cases, all of which should render no chip:
 *   - either size is null (a row from before the columns existed, or
 *     a write that does not touch the statement - a signal, the
 *     enable toggle, a decline)
 *   - the delta is zero (which is what a promotion's both-sides stamp
 *     yields - promotion changes service status, not text)
 *   - the delta is under the noise floor
 *
 * The size measures the STATEMENT: it is the rule content replayed
 * verbatim into the priming fire block, so the chip answers "did that
 * edit grow the prompt payload every fire carries?" - see
 * docs/dev/rules.md.
 */
export function rulesSizeDelta(
  entry: Pick<RuleChangelogEntry, 'chars_before' | 'chars_after'>
): RuleSizeDelta | null {
  const { chars_before: before, chars_after: after } = entry;
  if (before === null || after === null) return null;
  const chars = after - before;
  if (Math.abs(chars) < SIZE_DELTA_FLOOR_CHARS) return null;
  const sign = chars > 0 ? '+' : '-';
  return {
    chars,
    label: `${sign}${Math.abs(chars).toLocaleString()}`,
    significant: Math.abs(chars) >= SIZE_DELTA_FLOOR_CHARS * 4,
  };
}

/**
 * Whether the most recent fetch returned fewer rows than asked for -
 * which means the cursor reached the tail and "Load more" has nothing
 * to ask for.
 */
export function isExhausted(
  rowsReturned: number,
  pageSize: number = PAGE_SIZE
): boolean {
  return rowsReturned < pageSize;
}
