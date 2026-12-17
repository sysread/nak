/**
 * UI-behavior primitives for the inline rules-changelog panel.
 * Pure functions only - no runes, no Svelte imports, no DOM.
 * The companion `src/components/RulesChangelogPanel.svelte` composes
 * these with its own framework-native reactivity (the page-list rune,
 * the pagination, the `onRuleChange` subscription, the async fetch
 * orchestration, and the markup).
 *
 * Parallel to `src/lib/ui/memory-changelog-panel.ts`; the rules
 * changelog swaps the memory-specific size-delta chip for the
 * signal kinds (confirm / disconfirm are logged here by design -
 * D7), and carries no size columns.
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
