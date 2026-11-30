# Grocery recipe-separation plan

Status: DRAFT, not refined. Prerequisite for
[`recipe-scaling-plan.md`](./recipe-scaling-plan.md).

## SYNOPSIS

Keep recipe ingredients and the user's own grocery items fully
apart, make every recipe add carry the recipe's current amount,
and give the chat model a way to add a recipe's ingredients that
cannot drift from the recipe.

## PROBLEM

The grocery catalog holds two kinds of product. A **standalone**
product is one the user added by hand (`recipe_id` null). A
**recipe product** came from a recipe ingredient and carries a
real foreign key to its recipe (`grocery_products.recipe_id`,
`on delete cascade`, `supabase/schema.sql:4344-4348`). The
recipe-side checkbox already keeps them apart, but four places
do not:

1. **The chat tool crosses the boundary.** `grocery` op=add probes
   in two tiers (`supabase/functions/venice/tools/grocery.ts:430-463`).
   A recipe add that finds no match in its own recipe falls back
   to a standalone product and revives it. A standalone add that
   finds no standalone match falls back to ANY recipe's product.
2. **The create affordance hides for the wrong reason.**
   `canCreateGroceryItem` (`src/lib/ui/grocery-list.ts:214-224`)
   treats every visible row as a name collision. The sidebar feeds
   it the browse rows, which include recipe products when "Show
   recipe ingredients" is on (`src/components/GroceryList.svelte:213`).
   The panel feeds it `grocery.onList`, which always includes
   on-list recipe products (`src/screens/Groceries.svelte:669`).
   A recipe's "butter" hides the button that adds the user's own
   "butter".
3. **Re-adds lose the amount.** Re-checking an ingredient whose
   product already exists revives it with no quantity:
   `setProductOnList(entry.id, true)` with no `qty`
   (`src/screens/Cookbook.svelte:1334`), and the same for Add all
   (`src/screens/Cookbook.svelte:1257-1258`). The service already
   accepts a quantity (`src/lib/supabase/grocery.ts:474-493`).
   Only first-time creates carry the amount
   (`groceryProductFromIngredient`, `src/lib/ui/grocery-list.ts:611-628`).
4. **The recipe link is duplicated as a note.** Every recipe
   product gets a `"For <title>"` note, from the browser
   (`src/lib/ui/grocery-list.ts:625`) and the tool
   (`supabase/functions/venice/tools/grocery.ts:503`). The view
   already exposes `recipe_title`, and the detail line already
   shows it (`itemDetailLine`, `src/lib/ui/grocery-list.ts:182-196`,
   which suppresses the title only when the note repeats it). The
   note goes stale on a recipe rename: 3 of 104 linked products in
   prod read "For Sausage Gravy" under "Biscuits and Gravy".

## BACKGROUND: why the model made an unlinked recipe item

Prod has exactly one standalone product with a `For ...` note:
"Kevin's sous vide chicken", note "For Lemony Couscous Skillet",
created 2026-11-29 19:42:42. The transcript shows why. In one
turn the model saved two recipes, then called `grocery` op=add
ONCE with a merged shopping list for both. It used store
quantities ("2 bags", "1 carton"), shopper names ("cremini
mushrooms", "Kevin's sous vide chicken"), no `recipe_id`, and a
hand-written note. The user had not asked for a list.

The tool cannot express what the model was doing. `recipe_id` is
one top-level argument per call, while the model was shopping for
two recipes. And `add` takes free-text names and amounts, so a
recipe add depends on the model copying the ingredient name
exactly. Any drift breaks the checkbox match, and the
invalidation trigger then deletes the product on the next recipe
edit, because its name no longer parses out of the recipe.

## PROPOSED APPROACH

### A. Separation (problems 1, 2)

- **Tool tiers**: drop the cross-kind fallback. A standalone add
  matches standalone products only. Recipe adds leave the tool
  entirely (section C).
- **Create affordance**: `canCreateGroceryItem` ignores rows with
  a non-null `recipe_id`. One primitive change fixes both
  surfaces. The panel suggestions already filter recipe products
  server-side (`src/lib/supabase/grocery.ts:350-367`); unchanged.

### B. Amounts on every recipe add (problem 3)

Read the amount from the recipe at add time, on revive as well as
create. No stored amount, so nothing goes stale when the recipe
changes.

- New pure helper `groceryQtyFromIngredient(ingredient)` returning
  `{ count, unit }`, in `src/lib/ui/grocery-list.ts` next to
  `groceryProductFromIngredient` (which uses it). The browser
  bridge is the only recipe-add path, so it needs no shared copy.
  This is the exact seam the scaling feature will multiply
  through.
- `partitionIngredientsForAdd` returns `revive: Array<{ id,
  ingredient }>` instead of bare ids, so Add all can pass the
  quantity.
- The single-tap revive passes the matched ingredient's quantity.

### C. The chat tool cannot add recipe ingredients

Recipe ingredients reach the list only through the user ticking
the recipe's checkboxes in the Cookbook. A model-side recipe add
would have to map Cooklang ingredient names and amounts through
free-text tool arguments, which is the brittle path that produced
the 2026-11-29 row.

- `add` drops the `recipe_id` argument. Every product it creates
  is standalone.
- The `add` description says: recipe ingredients are added by the
  user from the recipe's checkboxes in the Cookbook; when the user
  wants a recipe's ingredients on the list, tell them that instead
  of calling add. It also says to add items only when the user
  asks for it (the 2026-11-29 turn added a list unprompted).
- `remove` and `update` keep working on recipe products as today
  (un-plan, note, section, quantity; rename already refused).
- A call that still passes `recipe_id` gets an explanatory refusal
  rather than a silently ignored field, so the model learns in the
  same turn.

### D. Drop the note (problem 4)

- Stop writing `For <title>` in the browser create path (the tool
  path goes away with section C).
- Idempotent cleanup in `schema.sql`: null the note on
  recipe-linked products whose note starts with "For ". Re-running
  is a no-op.
- `itemDetailLine` keeps its dedupe until the cleanup has run in
  prod, then drops it.
- The one standalone product carrying a "For ..." note ("Kevin's
  sous vide chicken", the 2026-11-29 row) was deleted by hand in
  prod on 2026-11-30 (user's call). No standalone product with a
  "For ..." note remains, so nothing needs linking.

## TEST AND QA COVERAGE (before code)

The scaling feature rides these same surfaces, so coverage lands
first and runs against the unchanged code:

- vitest: `canCreateGroceryItem` with recipe rows,
  `partitionIngredientsForAdd` revive shape,
  `groceryQtyFromIngredient`, `itemDetailLine` without the note.
- Deno: `grocery_tools.test.ts` - standalone add never revives a
  recipe product; `recipe_id` is refused. The existing recipe-tier
  and note-default cases (around lines 380-480) are deleted with
  the behavior they pin.
- QA: extend `docs/qa/use-cases/grocery-list-lifecycle.md` (re-add
  carries the amount; same-name staple + recipe item coexist; the
  create button shows) and `docs/qa/use-cases/grocery-tool.md`
  (asked to add a recipe's ingredients, the model points the user
  at the checkboxes and makes no add call). Run the baseline before
  the change, re-run after.

## MILESTONES

1. QA baseline + failing-first tests for A and B.
2. A + B (browser and tool tiers).
3. C (tool drops recipe adds; description rewrite).
4. D (stop writing notes, schema cleanup).
5. Docs: `docs/dev/grocery-list.md`, `docs/dev/cookbook.md`,
   `docs/user/grocery-list.md`; QA re-run logged.

## DECISIONS

- Amounts are read from the recipe at add time, never stored on
  the product (user, 2026-11-30, option "a").
- Recipe products never reuse standalone products, and the reverse
  (user, 2026-11-30).
- The chat model never adds recipe ingredients; only the user does,
  from the recipe's checkboxes. A tool-side recipe add (an
  `add_recipe` op that reads names and amounts from the recipe)
  was considered and rejected as too brittle (user, 2026-11-30).
