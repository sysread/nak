/**
 * Back-burner data-layer contracts, against a stubbed query-builder
 * client (the `thread-search-and-pagination` pattern): the paged
 * listing's server-side state filter (default excludes, revealed
 * includes - the pagination-coherence mechanism itself), the direct
 * non-versioned back-burner update, the back-burner count query, and
 * the search findability drift guard - search must NEVER filter on
 * the back-burner flag, on either the ILIKE side or a future
 * client-side post-filter. See docs/dev/cookbook.md and the
 * cookbook-set-aside plan's binding constraints.
 */
import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  listRecipesPage,
  setRecipeBackBurner,
  countBackBurnerRecipes,
  searchRecipes,
} from '../src/lib/supabase/cookbook';
import type { Recipe } from '../src/lib/supabase';

function makeClient(opts: { data?: unknown[]; count?: number } = {}) {
  const calls: Record<string, unknown[][]> = {};
  const builder: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'ilike', 'or', 'order', 'range', 'limit', 'update']) {
    builder[m] = vi.fn((...args: unknown[]) => {
      (calls[m] ??= []).push(args);
      return builder;
    });
  }
  builder.then = (resolve: (v: unknown) => void) => {
    resolve({ data: opts.data ?? [], error: null, count: opts.count ?? null });
    return builder;
  };
  return {
    from: vi.fn(() => builder),
    rpc: vi.fn(async () => ({ data: [], error: null })),
    calls,
  } as unknown as SupabaseClient & { calls: Record<string, unknown[][]> };
}

function recipe(id: string, backBurner = false): Recipe {
  return {
    id,
    title: `Recipe ${id}`,
    source: null,
    source_url: null,
    cooklang: '',
    rating: null,
    upcoming: false,
    favorite: false,
    back_burner: backBurner,
    topics: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

describe('listRecipesPage back-burner filter', () => {
  it('the default view queries back_burner = false server-side', async () => {
    const client = makeClient();
    await listRecipesPage(client, {
      offset: 0,
      pageSize: 20,
      sort: 'updated',
    });
    expect(client.calls.eq).toContainEqual(['back_burner', false]);
  });

  it('the revealed view queries back_burner = true server-side', async () => {
    const client = makeClient();
    await listRecipesPage(client, {
      offset: 0,
      pageSize: 20,
      sort: 'updated',
      backBurnerOnly: true,
    });
    expect(client.calls.eq).toContainEqual(['back_burner', true]);
  });
});

describe('setRecipeBackBurner', () => {
  it('writes the flag with a direct update - no version row, no bump', async () => {
    const client = makeClient();
    await setRecipeBackBurner(client, 'r1', true);
    expect(client.calls.update).toContainEqual([{ back_burner: true }]);
    expect(client.calls.eq).toContainEqual(['id', 'r1']);
  });
});

describe('countBackBurnerRecipes', () => {
  it('runs a head count scoped to the flag', async () => {
    const client = makeClient({ count: 7 });
    const n = await countBackBurnerRecipes(client);
    expect(n).toBe(7);
    expect(client.calls.select).toContainEqual([
      'id',
      { count: 'exact', head: true },
    ]);
    expect(client.calls.eq).toContainEqual(['back_burner', true]);
  });
});

describe('searchRecipes findability drift guard', () => {
  it('the ILIKE side never filters on back_burner', async () => {
    const client = makeClient({ data: [] });
    await searchRecipes(client, {
      query: 'lasagna',
      queryEmbedding: null,
    });
    const eqCols = (client.calls.eq ?? []).map(([col]) => col);
    expect(eqCols).not.toContain('back_burner');
  });

  it('back-burner rows surface in hits - no client-side post-filter', async () => {
    const hidden = recipe('hidden-1', true);
    const visible = recipe('visible-1', false);
    const client = makeClient({ data: [visible, hidden] });
    const hits = await searchRecipes(client, {
      query: 'bread',
      queryEmbedding: null,
    });
    expect(hits.map((r) => r.id)).toContain('hidden-1');
    expect(hits.map((r) => r.id)).toContain('visible-1');
  });
});
