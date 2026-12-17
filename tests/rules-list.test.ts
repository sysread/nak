/**
 * Unit coverage for the rules-list UI primitives. Pure functions -
 * no runes, no DOM - tested via plain vitest.
 *
 * The companion `src/components/RulesList.svelte` is the only caller
 * that wires these into Svelte reactivity (the debounced `$effect`
 * that re-runs `runRulesSearch`, the infinite-scroll sentinel, the
 * markup).
 */
import { describe, it, expect } from 'vitest';
import {
  ROW_SNIPPET_CHARS,
  SEARCH_DEBOUNCE_MS,
  emptyMessage,
  rowSnippet,
} from '../src/lib/ui/rules-list';

describe('SEARCH_DEBOUNCE_MS', () => {
  it('matches the cross-drawer 200ms convention', () => {
    // Pinned so a fork that changes one of the drawer-tab
    // debounces surfaces here - typing-burst latency should
    // read uniformly across the drawer tabs.
    expect(SEARCH_DEBOUNCE_MS).toBe(200);
  });
});

describe('rowSnippet', () => {
  it('returns a short statement untouched', () => {
    expect(rowSnippet('lead with the diff')).toBe('lead with the diff');
  });

  it('collapses whitespace runs (statements may wrap)', () => {
    expect(rowSnippet('  when   I ask\nfor code  ')).toBe(
      'when I ask for code'
    );
  });

  it('cuts long statements to the ceiling with three plain dots', () => {
    const long = 'z'.repeat(ROW_SNIPPET_CHARS + 10);
    const out = rowSnippet(long);
    expect(out).toHaveLength(ROW_SNIPPET_CHARS);
    expect(out.endsWith('...')).toBe(true);
  });
});

describe('emptyMessage', () => {
  it('says "no matches" when a search returned nothing', () => {
    expect(emptyMessage('dishwasher')).toBe('No matches.');
  });

  it('points at where rules come from when the query is empty', () => {
    expect(emptyMessage('')).toBe(
      'No rules yet. Nak captures them as you chat, or create one with the New rule button.'
    );
  });

  it('treats whitespace-only queries as the empty case', () => {
    // A stray space from a previous search should not flip the
    // empty-state to "No matches." - the search predicate's trim
    // means there's no actual filter active.
    expect(emptyMessage('   ')).toBe(
      'No rules yet. Nak captures them as you chat, or create one with the New rule button.'
    );
  });
});
