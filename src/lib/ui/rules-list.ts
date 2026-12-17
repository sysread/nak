/**
 * UI-behavior primitives for the sidebar rules listing. Pure
 * functions only - no runes, no Svelte imports, no DOM. The
 * companion `src/components/RulesList.svelte` composes these with
 * its own framework-native reactivity (the debounced `$effect` that
 * re-runs `runRulesSearch`, the infinite-scroll sentinel, the
 * markup).
 */

/**
 * Debounce window between the user's last keystroke and the
 * semantic-search round trip. Each feature module declares its own
 * copy of this constant - that is the established convention
 * (recipe / memory / wiki / skill listings all carry one), not an
 * accident to deduplicate. Same value everywhere so typing-burst
 * latency feels uniform across the drawer tabs.
 */
export const SEARCH_DEBOUNCE_MS = 200;

/**
 * Row snippet ceiling. The row shows the statement - the rule
 * itself - collapsed to one line. Statements are one-liners by
 * intent but the column does not enforce it (400 chars), so the
 * cut keeps two rows scannable. Same ceiling the skills listing
 * uses for the same reason.
 */
export const ROW_SNIPPET_CHARS = 90;

/**
 * One-line snippet of a rule statement for the sidebar row.
 * Statements may contain newlines despite the one-line intent; runs
 * of whitespace collapse to single spaces before the length cut.
 * Truncation uses three plain dots to stay ASCII-honest with the
 * rest of the row.
 */
export function rowSnippet(statement: string): string {
  const collapsed = statement.trim().replace(/\s+/g, ' ');
  if (collapsed.length <= ROW_SNIPPET_CHARS) return collapsed;
  return `${collapsed.slice(0, ROW_SNIPPET_CHARS - 3)}...`;
}

/**
 * Message to render when the results list is empty. Two reasons
 * share the same rendering but communicate different things to
 * the user:
 *
 *   - active query, no hits - the search excluded everything;
 *     the right message is "No matches."
 *   - empty query, empty store - cold account; the message points
 *     at where rules come from (Nak captures them from chat, and
 *     the panel's New rule button creates one by hand).
 */
export function emptyMessage(query: string): string {
  return query.trim().length > 0
    ? 'No matches.'
    : 'No rules yet. Nak captures them as you chat, or create one with the New rule button.';
}
