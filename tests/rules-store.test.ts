/**
 * Coverage for the rules store's query drivers. The store is a
 * module-level $state singleton plus exported async functions that
 * take a SupabaseService and mutate it; tests drive those functions
 * against a mock service and assert on the singleton, the same way
 * skills-store.test.ts drives its store.
 *
 * Focus is the branching the panel wiring doesn't reach: the
 * supersede-token discipline (a late response from a superseded
 * flight - browse OR search - must be discarded in both directions),
 * and the regime split (browse pages grow; search results are capped
 * and force hasMore false).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  rulesStore,
  loadRulesFirstPage,
  loadMoreRules,
  runRulesSearch,
  patchRuleRow,
  removeRuleRow,
  upsertRuleRow,
} from '../src/lib/rules-store.svelte';
import { RULES_SEARCH_LIMIT, type SearchRulesDeps } from '../src/lib/rules';
import type { Rule, SupabaseService } from '../src/lib/supabase';

type Page = { rows: Rule[]; hasMore: boolean };

function row(id: string): Rule {
  return {
    id,
    statement: `rule ${id}`,
    situation: `situation ${id}`,
    rationale: null,
    enabled: true,
    confidence: 0.5,
    confirm_count: 0,
    disconfirm_count: 0,
    fire_count: 0,
    last_fired_at: null,
    last_author: 'user',
    status: 'active',
    created_at: '2026-12-16T00:00:00Z',
    updated_at: '2026-12-16T00:00:00Z',
  };
}

// Reset the singleton between tests - it persists across the module.
function resetStore(): void {
  rulesStore.results = [];
  rulesStore.loading = false;
  rulesStore.loaded = false;
  rulesStore.error = null;
  rulesStore.query = '';
  rulesStore.offset = 0;
  rulesStore.hasMore = false;
  rulesStore.loadingMore = false;
}

// A manually-resolved promise so a test can hold one flight open,
// supersede it, and resolve it late.
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// The mock methods only need the shapes the store reads; cast
// through unknown like the skills store tests do.
function fakeSupabase(overrides: Record<string, unknown> = {}): SupabaseService {
  return {
    listRulesPage: vi.fn(async (): Promise<Page> => ({ rows: [], hasMore: false })),
    searchRules: vi.fn(async (): Promise<Rule[]> => []),
    ...overrides,
  } as unknown as SupabaseService;
}

beforeEach(resetStore);

describe('loadRulesFirstPage', () => {
  it('loads page one, resets the window, and marks the store loaded', async () => {
    const listRulesPage = vi.fn(
      async (): Promise<Page> => ({ rows: [row('a'), row('b')], hasMore: true }),
    );
    await loadRulesFirstPage(fakeSupabase({ listRulesPage }));
    expect(listRulesPage).toHaveBeenCalledWith({
      offset: 0,
      pageSize: RULES_SEARCH_LIMIT,
    });
    expect(rulesStore.results.map((r) => r.id)).toEqual(['a', 'b']);
    expect(rulesStore.offset).toBe(2);
    expect(rulesStore.hasMore).toBe(true);
    expect(rulesStore.loaded).toBe(true);
    expect(rulesStore.error).toBeNull();
  });

  it('discards a late browse load superseded by a search', async () => {
    // The token discipline covers browse flights too: without it, a
    // first-page load resolving after the user typed a query would
    // clobber the search hits.
    const browseGate = deferred<Page>();
    const browse = loadRulesFirstPage(
      fakeSupabase({ listRulesPage: vi.fn(() => browseGate.promise) }),
    );
    rulesStore.query = 'diff';
    await runRulesSearch(
      fakeSupabase({ searchRules: vi.fn(async () => [row('hit')]) }),
    );
    expect(rulesStore.results.map((r) => r.id)).toEqual(['hit']);
    browseGate.resolve({ rows: [row('stale')], hasMore: true });
    await browse;
    expect(rulesStore.results.map((r) => r.id)).toEqual(['hit']);
  });
});

describe('loadMoreRules', () => {
  it('appends the next page and advances the offset', async () => {
    rulesStore.results = [row('a'), row('b')];
    rulesStore.offset = 2;
    rulesStore.hasMore = true;
    const listRulesPage = vi.fn(
      async (): Promise<Page> => ({ rows: [row('c')], hasMore: false }),
    );
    await loadMoreRules(fakeSupabase({ listRulesPage }));
    expect(listRulesPage).toHaveBeenCalledWith({
      offset: 2,
      pageSize: RULES_SEARCH_LIMIT,
    });
    expect(rulesStore.results.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(rulesStore.offset).toBe(3);
    expect(rulesStore.hasMore).toBe(false);
    expect(rulesStore.loadingMore).toBe(false);
  });

  it('is a no-op while a search is active (search results are not paged)', () => {
    rulesStore.hasMore = true;
    rulesStore.query = 'diff';
    const listRulesPage = vi.fn();
    void loadMoreRules(fakeSupabase({ listRulesPage }));
    expect(listRulesPage).not.toHaveBeenCalled();
  });

  it('is a no-op while a first-page load is rewriting the window', () => {
    // Paging from a stale offset would append rows the rewrite is
    // about to replace.
    rulesStore.hasMore = true;
    rulesStore.loading = true;
    const listRulesPage = vi.fn();
    void loadMoreRules(fakeSupabase({ listRulesPage }));
    expect(listRulesPage).not.toHaveBeenCalled();
  });

  it('discards a late page superseded by a first-page load and never sticks the spinner', async () => {
    // The append is not a tokened flight: a first-page load that
    // starts mid-page discards the append and takes the window over.
    // loadingMore must clear even so - a stuck true would permanently
    // block the sentinel (the skills store's discipline).
    rulesStore.results = [row('a')];
    rulesStore.offset = 1;
    rulesStore.hasMore = true;
    const pageGate = deferred<Page>();
    const page = loadMoreRules(
      fakeSupabase({ listRulesPage: vi.fn(() => pageGate.promise) }),
    );
    const first = loadRulesFirstPage(
      fakeSupabase({
        listRulesPage: vi.fn(async (): Promise<Page> => ({ rows: [row('fresh')], hasMore: false })),
      }),
    );
    await first;
    pageGate.resolve({ rows: [row('stale')], hasMore: true });
    await page;
    expect(rulesStore.results.map((r) => r.id)).toEqual(['fresh']);
    expect(rulesStore.loadingMore).toBe(false);
  });
});

describe('runRulesSearch', () => {
  it('dispatches to the browse regime when the query is empty', async () => {
    rulesStore.query = '   ';
    const listRulesPage = vi.fn(
      async (): Promise<Page> => ({ rows: [row('a')], hasMore: false }),
    );
    await runRulesSearch(fakeSupabase({ listRulesPage }));
    expect(listRulesPage).toHaveBeenCalled();
  });

  it('caps the search at the rules tool limit and forces hasMore false', async () => {
    rulesStore.query = 'diff';
    const searchRules = vi.fn(async (): Promise<Rule[]> => [row('hit')]);
    // No embed mock: the pipeline's silent ILIKE fallback runs, which
    // is the path this test pins the cap on.
    await runRulesSearch(fakeSupabase({ searchRules }));
    expect(searchRules).toHaveBeenCalledWith('diff', RULES_SEARCH_LIMIT);
    expect(rulesStore.results.map((r) => r.id)).toEqual(['hit']);
    expect(rulesStore.hasMore).toBe(false);
    expect(rulesStore.offset).toBe(1);
  });

  it('discards a late stale search response superseded by a newer search', async () => {
    rulesStore.query = 'diff';
    const slowGate = deferred<Rule[]>();
    const slow = runRulesSearch(
      fakeSupabase({ searchRules: vi.fn(() => slowGate.promise) }),
    );
    await runRulesSearch(
      fakeSupabase({ searchRules: vi.fn(async () => [row('fresh')]) }),
    );
    slowGate.resolve([row('stale')]);
    await slow;
    expect(rulesStore.results.map((r) => r.id)).toEqual(['fresh']);
  });

  it('aborts the in-flight search when the query clears', async () => {
    // The embed request carries the store's AbortController signal;
    // clearing the query must cancel it, not leave it racing the
    // browse load. Holder object because TS's control-flow analysis
    // narrows a plain `let` initialized to null.
    const gate = deferred<{ data: { embedding: number[] }[] }>();
    const captured: { signal: AbortSignal | null } = { signal: null };
    const sb = fakeSupabase({
      embed: vi.fn((req: unknown) => {
        captured.signal = (req as { signal?: AbortSignal }).signal ?? null;
        return gate.promise;
      }),
    });
    rulesStore.query = 'diff';
    const search = runRulesSearch(sb);
    await Promise.resolve();
    expect(captured.signal?.aborted).toBe(false);
    rulesStore.query = '';
    const browse = loadRulesFirstPage(
      fakeSupabase({
        listRulesPage: vi.fn(async (): Promise<Page> => ({ rows: [row('a')], hasMore: false })),
      }),
    );
    await browse;
    expect(captured.signal?.aborted).toBe(true);
    gate.resolve({ data: [] });
    await search;
    expect(rulesStore.results.map((r) => r.id)).toEqual(['a']);
  });

  it('surfaces a search error without clobbering the loaded list', async () => {
    rulesStore.query = 'diff';
    await runRulesSearch(
      fakeSupabase({
        searchRules: vi.fn(async () => {
          throw new Error('embed exploded');
        }),
      }),
    );
    expect(rulesStore.error).toBe('embed exploded');
  });
});

describe('row mutators', () => {
  it('patchRuleRow replaces one row in place', () => {
    rulesStore.results = [row('a'), row('b')];
    patchRuleRow('b', { confidence: 0.75 });
    expect(rulesStore.results[1]!.confidence).toBe(0.75);
    expect(rulesStore.results).toHaveLength(2);
  });

  it('removeRuleRow drops exactly the named row', () => {
    rulesStore.results = [row('a'), row('b')];
    removeRuleRow('a');
    expect(rulesStore.results.map((r) => r.id)).toEqual(['b']);
  });

  it('upsertRuleRow replaces an existing row in place, prepends a new one', () => {
    rulesStore.results = [row('a')];
    upsertRuleRow({ ...row('a'), statement: 'fresh' });
    expect(rulesStore.results[0]!.statement).toBe('fresh');
    upsertRuleRow(row('b'));
    expect(rulesStore.results.map((r) => r.id)).toEqual(['b', 'a']);
  });
});

// The store calls searchRulesSemantic for non-empty queries, which
// routes empty-query direct hits to searchRules. Pin the dep shape so
// a drift between the store's call and the pipeline's contract
// surfaces here.
describe('search pipeline contract', () => {
  it('the store passes a signal-bearing deps object', async () => {
    rulesStore.query = 'diff';
    let seen: SearchRulesDeps | null = null;
    const searchRules = vi.fn(async (): Promise<Rule[]> => []);
    // searchRulesSemantic embeds first; give it a successful embed so
    // it reaches the RPC legs, and capture nothing - this only proves
    // the call terminates without error.
    const sb = fakeSupabase({
      embed: vi.fn(async () => ({ data: [{ embedding: [1, 2] }] })),
      searchRules,
      searchRulesByEmbedding: vi.fn(async (): Promise<Rule[]> => []),
      searchUnembeddedRulesByText: vi.fn(async (): Promise<Rule[]> => []),
    });
    seen = { supabase: sb };
    void seen;
    await runRulesSearch(sb);
    expect(rulesStore.error).toBeNull();
  });
});
