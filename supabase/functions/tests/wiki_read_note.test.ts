// Source-note guards for the wiki combination tool's read ops.
//
// The model reads wiki rows and misattributes them - it treats the
// articles as text the user pasted in, when the store is actually
// co-maintained by the model itself and the background wiki workers.
// Every read op (search / list / get) therefore attaches a note naming
// who maintains the store. These tests pin that the note rides on each
// read op's result; the containment discipline for untrusted content
// (untrusted-content.ts) is a separate concern and carries its own
// pins.
//
// Pure: the search op never reaches the DB offline (the ONNX embedding
// session is edge-runtime-only, so localEmbed rejects and the empty
// path runs); get + list use a stubbed admin client.

import { assertEquals, assertStringIncludes } from '@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ToolContext } from '../venice/performToolCall.ts';
import { wiki } from '../venice/tools/wiki.ts';

const NOTE_FRAGMENT = 'co-write: it grows from';

function fakeCtx(rows: unknown[]): ToolContext {
  const adminClient = {
    from: (_table: string) => {
      const c: Record<string, unknown> = {};
      for (const m of ['eq', 'order', 'limit', 'select']) c[m] = () => c;
      c.maybeSingle = () => Promise.resolve({ data: rows[0] ?? null, error: null });
      // listOp awaits the builder itself (no terminal method).
      c.then = (
        res: (v: unknown) => unknown,
        rej?: (e: unknown) => unknown,
      ) => Promise.resolve({ data: rows, error: null }).then(res, rej);
      return c;
    },
  } as unknown as SupabaseClient;

  return {
    adminClient,
    userId: 'u-1',
    threadId: 't-1',
    signal: new AbortController().signal,
    depth: 0,
  } as ToolContext;
}

Deno.test('wiki get attaches the co-maintainer note alongside the article', async () => {
  const row = {
    id: 'a-1',
    title: 'Test',
    content: 'body',
    favorite: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
  const out = (await wiki.execute({ op: 'get', id: 'a-1' }, fakeCtx([row]))) as Record<string, unknown>;
  assertEquals(out.found, true);
  assertStringIncludes(out.note as string, NOTE_FRAGMENT);
  assertEquals((out.article as Record<string, unknown>).id, 'a-1');
});

Deno.test('wiki list attaches the co-maintainer note alongside the rows', async () => {
  const out = (await wiki.execute({ op: 'list' }, fakeCtx([
    { id: 'a-1', title: 'Test', content: 'body', favorite: false },
  ]))) as Record<string, unknown>;
  assertStringIncludes(out.note as string, NOTE_FRAGMENT);
  assertEquals((out.articles as unknown[]).length, 1);
});

Deno.test('wiki search carries the note even on the offline empty path', async () => {
  // localEmbed rejects under plain Deno (no edge-runtime global), so
  // this exercises the wrapped-empty return - the shape the model sees
  // when search comes up dry must still frame the store's authorship.
  const out = (await wiki.execute({ op: 'search', query: 'x' }, fakeCtx([]))) as Record<string, unknown>;
  assertStringIncludes(out.note as string, NOTE_FRAGMENT);
  assertEquals(out.articles, []);
});
