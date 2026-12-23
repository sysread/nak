// Return-shape guards for the edit form of venice/tools/recipe_save.ts.
//
// The regression these exist for: a scalar edit (title / cooklang /
// source / rating) inherits the recipe's photo links onto the new
// version, but the tool answered with a hardcoded `photos: []` and
// echoed the `topics` column that the re-tag trigger had just emptied.
// The model read both as data loss and told the user its edit had
// dropped three photos and every topic tag. Nothing had been dropped.

import { assertEquals, assertRejects } from '@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ToolContext } from '../venice/performToolCall.ts';
import { recipes } from '../venice/tools/recipes.ts';
import { parseCooklang } from '../_shared/cooklang-parse.ts';
import { recipeToMarkdown } from '../_shared/cooklang-render.ts';

// Dispatch seam: the pre-merge verb tool became the recipes combination
// tool - every test drives execute() with op:'save' so per-op assertions
// survive envelope changes unchanged.
const recipeSave = {
  execute: (args: Record<string, unknown>, ctx: ToolContext) =>
    recipes.execute({ op: 'save', ...args }, ctx),
};

interface PhotoLink {
  position: number;
  image_id: string;
  label: string | null;
}

interface Scenario {
  /** Row the RPC echoes back, read AFTER the re-tag trigger fires. */
  rpcRow?: Record<string, unknown>;
  /** Links hanging off the recipe's newest version row. */
  links?: PhotoLink[] | null;
  /** No version row at all - the defensive branch. */
  noVersionRow?: boolean;
}

/**
 * Thenable PostgREST-builder stub over the one read recipe_update makes
 * (newest recipe_versions row + its recipe_version_images links), plus
 * the recipe_update_with_version RPC.
 */
function fakeCtx(scenario: Scenario): {
  ctx: ToolContext;
  rpcCalls: Array<Record<string, unknown>>;
} {
  const rpcCalls: Array<Record<string, unknown>> = [];
  const versionRow = scenario.noVersionRow
    ? null
    : { id: 'v-2', recipe_version_images: scenario.links ?? [] };

  const adminClient = {
    rpc: (_name: string, args: Record<string, unknown>) => {
      rpcCalls.push(args);
      return Promise.resolve({
        // Mirrors recipe_update_with_version's returns table: the full
        // post-write row, cooklang and provenance included - the
        // render-from-read-back preview reads these.
        data: [scenario.rpcRow ?? {
          id: 'r-1',
          title: 'Meatballs',
          source: null,
          source_url: null,
          cooklang: 'Mix @pork{500%g} and bake ~{30%minutes}.',
          topics: [],
        }],
        error: null,
      });
    },
    from: () => {
      const c: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit']) c[m] = () => c;
      c.maybeSingle = () => Promise.resolve({ data: versionRow, error: null });
      return c;
    },
  } as unknown as SupabaseClient;

  return {
    ctx: {
      adminClient,
      userId: 'u-1',
      threadId: 't-1',
      signal: new AbortController().signal,
      depth: 0,
    } as ToolContext,
    rpcCalls,
  };
}

const ARGS = { id: 'r-1', title: 'Meatballs', change_message: 'Retitled' };

Deno.test('recipe_update reports the photos it carried forward', async () => {
  const { ctx } = fakeCtx({
    links: [
      { position: 1, image_id: 'img-b', label: 'crumb shot' },
      { position: 0, image_id: 'img-a', label: null },
      { position: 2, image_id: 'img-c', label: null },
    ],
  });
  const out = (await recipeSave.execute(ARGS, ctx)) as {
    photos: Array<{ id: string; position: number; label: string | null }>;
  };
  // Sorted by position, not by the order the join happened to return.
  assertEquals(out.photos, [
    { id: 'img-a', position: 0, label: null },
    { id: 'img-b', position: 1, label: 'crumb shot' },
    { id: 'img-c', position: 2, label: null },
  ]);
});

Deno.test('recipe_update omits the re-queued topics column', async () => {
  // The trigger empties `topics` on every content edit so the curation
  // unit re-tags the row, and the RPC reads the row back after it fires.
  // An empty array here is bookkeeping, not the recipe's tags, so the
  // field must not reach the model at all.
  const { ctx } = fakeCtx({
    rpcRow: {
      id: 'r-1',
      title: 'Meatballs',
      rating: 4,
      cooklang: 'Mix @pork{500%g}.',
      source: null,
      source_url: null,
      topics: [],
    },
  });
  const out = (await recipeSave.execute(ARGS, ctx)) as Record<string, unknown>;
  assertEquals('topics' in out, false);
  assertEquals(out.rating, 4);
});

Deno.test('recipe_update reports no photos when the recipe has none', async () => {
  const { ctx } = fakeCtx({ links: [] });
  const out = (await recipeSave.execute(ARGS, ctx)) as { photos: unknown[] };
  assertEquals(out.photos, []);
});

Deno.test('recipe_update survives a recipe with no version row', async () => {
  const { ctx } = fakeCtx({ noVersionRow: true });
  const out = (await recipeSave.execute(ARGS, ctx)) as { photos: unknown[] };
  assertEquals(out.photos, []);
});

Deno.test('recipe_update leaves the photo set alone', async () => {
  // The photo-editing verbs are the recipe_photos_* tools. A scalar
  // edit must reach the RPC with p_set_image_ids false so the previous
  // version's links are inherited rather than cleared.
  const { ctx, rpcCalls } = fakeCtx({
    links: [{ position: 0, image_id: 'img-a', label: null }],
  });
  await recipeSave.execute(ARGS, ctx);
  assertEquals(rpcCalls.length, 1);
  assertEquals(rpcCalls[0].p_set_image_ids, false);
  assertEquals(rpcCalls[0].p_image_ids, null);
});

Deno.test('recipe_update still rejects a patch with nothing to change', async () => {
  const { ctx } = fakeCtx({});
  await assertRejects(
    () => recipeSave.execute({ id: 'r-1', change_message: 'noop' }, ctx),
    Error,
    'provide at least one of',
  );
});

Deno.test('recipe_update refuses to touch the star rating', async () => {
  // The rating is the user's verdict on a recipe they cooked. The model
  // reaching for it - typically after conversational praise - must fail
  // loudly; a silent drop would read as a successful write and get
  // reported to the user as a rating change that never happened.
  const { ctx, rpcCalls } = fakeCtx({});
  await assertRejects(
    () => recipeSave.execute({ ...ARGS, rating: 5 }, ctx),
    Error,
    'rating is not editable by this tool',
  );
  assertEquals(rpcCalls.length, 0);
});

Deno.test('recipe_update never sets the rating on the RPC', async () => {
  const { ctx, rpcCalls } = fakeCtx({});
  await recipeSave.execute(ARGS, ctx);
  assertEquals(rpcCalls[0].p_set_rating, false);
  assertEquals(rpcCalls[0].p_rating, null);
});

Deno.test('recipe_update renders the preview from the echoed row, not the patch', async () => {
  // Read-back semantics: the patch here touches the title only, so the
  // preview must come from the row's STORED cooklang - the body the
  // user will actually see. A patch-derived render would be a guess
  // about state the tool never read.
  const storedCooklang = 'Simmer @stock{1%l} for ~{20%minutes}.';
  const { ctx } = fakeCtx({
    rpcRow: {
      id: 'r-1',
      title: 'Meatballs',
      source: 'NYT',
      source_url: 'https://cooking.example/x',
      cooklang: storedCooklang,
      topics: [],
    },
  });
  const out = (await recipeSave.execute(ARGS, ctx)) as Record<string, unknown>;
  assertEquals(
    out.rendered_markdown,
    recipeToMarkdown('Meatballs', parseCooklang(storedCooklang), {
      source: 'NYT',
      sourceUrl: 'https://cooking.example/x',
      ingredientMentionMarks: true,
    }),
  );
});

Deno.test('recipe_update preview follows a cooklang patch', async () => {
  // When the patch DOES set cooklang, the echoed row carries the new
  // body (the RPC wrote it verbatim) and the preview renders it.
  const newBody = 'Fold @dough{500%g} and rest ~{10%minutes}.';
  const { ctx } = fakeCtx({
    rpcRow: {
      id: 'r-1',
      title: 'Meatballs',
      source: null,
      source_url: null,
      cooklang: newBody,
      topics: [],
    },
  });
  const out = (await recipeSave.execute(
    { id: 'r-1', cooklang: newBody, change_message: 'rework body' },
    ctx,
  )) as Record<string, unknown>;
  assertEquals(
    out.rendered_markdown,
    recipeToMarkdown('Meatballs', parseCooklang(newBody), {
      ingredientMentionMarks: true,
    }),
  );
});
