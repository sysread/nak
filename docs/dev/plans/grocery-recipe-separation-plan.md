# Grocery recipe-separation plan

Status: REFINING - round 1 (deep-mode lens fan-out) folded in; one
open question (Q1) awaits the user. Prerequisite for
[`recipe-scaling-plan.md`](./recipe-scaling-plan.md).

## SYNOPSIS

Keep recipe ingredients and the user's own grocery items fully
apart, make every re-add carry an amount, take recipe adds out of
the chat model's hands (the user adds recipe ingredients from the
recipe's checkboxes), and drop the redundant "For <title>" note.

## PROBLEM

The grocery catalog holds two kinds of product. A **standalone
product** is one the user added by hand (`recipe_id` null). A
**recipe product** came from a recipe ingredient and carries a
real foreign key to its recipe (`grocery_products.recipe_id`,
`on delete cascade`, `supabase/schema.sql:4344-4348`). The
recipe-side checkbox already keeps them apart, but four places
do not:

1. **The chat tool crosses the boundary.** The `grocery` tool's
   `add` op probes in two tiers
   (`supabase/functions/venice/tools/grocery.ts:430-463`). A recipe
   add that finds no match in its own recipe falls back to a
   standalone product and revives it. A standalone add that finds
   no standalone match falls back to ANY recipe's product.
2. **The create affordance hides for the wrong reason.**
   `canCreateGroceryItem` (`src/lib/ui/grocery-list.ts:214-224`)
   treats every visible row as a name collision. The sidebar feeds
   it the browse rows, which include recipe products when "Show
   recipe ingredients" is on (`src/components/GroceryList.svelte:213`).
   The panel feeds it `grocery.onList`, which always includes
   on-list recipe products (`src/screens/Groceries.svelte:669`).
   A recipe's "butter" hides the button that adds the user's own
   "butter".
3. **Re-adds lose the amount.** Every revive path opens the new
   entry with no quantity:
   - recipe checkbox single tap: `setProductOnList(entry.id, true)`
     (`src/screens/Cookbook.svelte:1334`);
   - recipe Add all (`src/screens/Cookbook.svelte:1257-1258`);
   - sidebar row tick (`src/components/GroceryList.svelte:169`);
   - panel row revive through `toggleGroceryProductOnList`
     (`src/lib/grocery-store.svelte.ts:250-255`, passes
     `undefined`).

   `setProductOnList` has an optional quantity parameter
   (`src/lib/supabase/grocery.ts:474-493`) that no caller has ever
   passed. Only first-time creates carry an amount
   (`groceryProductFromIngredient`,
   `src/lib/ui/grocery-list.ts:611-628`). No commit or doc says
   the revive omission was deliberate.
4. **The recipe link is duplicated as a note.** Every recipe
   product gets a "For <title>" note, from the browser
   (`src/lib/ui/grocery-list.ts:625`) and the tool
   (`supabase/functions/venice/tools/grocery.ts:503`). The view
   already exposes `recipe_title` (`supabase/schema.sql:4678`), and
   the detail line already shows it (`itemDetailLine`,
   `src/lib/ui/grocery-list.ts:182-196`, which suppresses the title
   only when the note repeats it). The note goes stale on a recipe
   rename: in prod (read-only query, 2026-11-30) all 104 linked
   products carry a "For ..." note; 101 match the current title and
   3 read "For Sausage Gravy" under "Biscuits and Gravy".

## BACKGROUND: why the model made an unlinked recipe item

Prod held exactly one standalone product with a "For ..." note:
"Kevin's sous vide chicken", note "For Lemony Couscous Skillet",
created 2026-11-29 19:42:42. The transcript shows why. In one
turn the model saved two recipes, then called `grocery` op=add
ONCE with a merged shopping list for both. It used store
quantities ("2 bags", "1 carton"), shopper names ("cremini
mushrooms", "Kevin's sous vide chicken"), no `recipe_id`, and a
hand-written note. The user had not asked for a list.

The tool cannot express what the model was doing. `recipe_id` is
one top-level argument per call (tool line 413), while the model
was shopping for two recipes. And `add` takes free-text names and
amounts, so a recipe add depends on the model copying the
ingredient name exactly. Any drift breaks the checkbox match, and
the invalidation trigger
(`clear_stale_grocery_products_on_recipe_change`,
`supabase/schema.sql:4462-4489`) then deletes the product on the
next recipe edit, because its name no longer parses out of the
recipe. The row was deleted by hand in prod on 2026-11-30 (user's
call); no standalone product with a "For ..." note remains.

## PROPOSED APPROACH

### A. Separation (problems 1, 2)

- **Tool tiers**: a standalone add matches standalone products
  only; the cross-kind fallback goes. The original tier-2 comment
  (`grocery.ts:431-442`, commit 3293f55b) justified the fallback as
  parity with the sidebar checkbox, which revives whatever row it
  shows. That parity is dropped on purpose: the sidebar is a
  user-driven surface where the user SEES which row they tick; the
  tool matches by name, blind.
- **Create affordance**: `canCreateGroceryItem` ignores rows with
  a non-null `recipe_id`. One primitive change fixes both
  surfaces; no type change (`GroceryProductView` already carries
  `recipe_id`, `src/lib/supabase/types/grocery.ts:57,74`). This
  extends the stance `searchGrocerySuggestions` already takes
  server-side (`src/lib/supabase/grocery.ts:345-361`: recipe
  products "are managed from their recipe").
- **Consequence, accepted**: standalone and recipe products with
  the same name now coexist by design. The tool's remove/update by
  name refuse on multiple matches with the candidates listed
  (`resolveLocator`, `grocery.ts:236-241`), and list output carries
  `recipe_id` / `recipe_title`, so the model can retry by id. Name
  ambiguity gets more common; the refusal is the correct behavior.

### B. Amounts on every re-add (problem 3)

**Recipe checkbox paths** read the amount from the recipe at add
time, on revive as well as create:

- New pure helper `groceryQtyFromIngredient(ingredient)` returning
  `{ count, unit }`, in `src/lib/ui/grocery-list.ts`;
  `groceryProductFromIngredient` uses it. This is the seam the
  scaling feature will multiply through, which is why a two-field
  destructure gets a name. It is the data-side pair; the display
  formatter `itemQuantityLabel` (`grocery-list.ts:149-157`) stays
  separate.
- `partitionIngredientsForAdd` returns `revive: Array<{ id,
  ingredient }>` instead of bare ids (its sole caller is Add all,
  `Cookbook.svelte:1253`), so Add all passes the quantity.
- The single-tap revive does the same normalized-name `find` the
  create branch already does (`Cookbook.svelte:1338-1340`), hoisted
  above the revive/create split, and passes
  `groceryQtyFromIngredient` of the match. No other logic moves
  into the Svelte handler.
- **Same-name ingredients: first occurrence wins.** A recipe that
  lists `@butter{1%tbsp}` in one section and `@butter{50%g}` in
  another maps to one product (`recipeCheckboxItemIds` and
  `partitionIngredientsForAdd` both key by normalized name, first
  wins, `grocery-list.ts:560-567,585-601`). After this change the
  entry carries the first occurrence's amount. Documented in the
  helper's comment and `docs/dev/grocery-list.md`; the scaling
  plan inherits the rule.

**Sidebar and panel revives (Q1, open).** These paths revive a
product, recipe or standalone, with no recipe text in hand. See
OPEN QUESTIONS.

### C. The chat tool cannot add recipe ingredients

Recipe ingredients reach the list only through the user ticking
the recipe's checkboxes in the Cookbook (or the sidebar /panel
revives, which are also user-driven). A model-side recipe add
would have to map Cooklang ingredient names and amounts through
free-text tool arguments, which is the brittle path that produced
the 2026-11-29 row.

- `recipe_id` STAYS a declared property on the `grocery` schema,
  described as refused, and `add` refuses any call that passes it
  with an explanatory `errs.add` - the `rejectRating` pattern
  (`supabase/functions/venice/tools/recipes.ts:71-78`). Removing
  the property would not work: the schema is closed
  (`additionalProperties: false`, `src/lib/tools/grocery.schema.ts:256`)
  and the dispatcher's `validateToolArgs`
  (`supabase/functions/venice/performToolCall.ts:210-211`,
  `tools/_validate.ts:172-180`) rejects unknown keys with a generic
  "unrecognized parameter" error before the handler runs, so the
  teaching message would never reach the model.
- Every product `add` creates is standalone; the recipe lookup
  (`grocery.ts:410-425`) and the recipe branch of the probe go.
- Description rewrites, all in `src/lib/tools/grocery.schema.ts`:
  the tool description's recipe sentence (lines 96-98), the item
  note's "defaults to 'For <title>'" text (lines 189-195), and the
  `recipe_id` property description (lines 209-216). New wording:
  recipe ingredients are added by the user from the recipe's
  checkboxes in the Cookbook; when the user wants a recipe's
  ingredients on the list, tell them that instead of calling add;
  add items only when the user asks (the 2026-11-29 turn added a
  list unprompted). `formatGroceryArgs` keeps `recipe_id` in its
  key list (line 46) so a refused call still renders its argument.
- The tier-probe comment blocks (`grocery.ts:41-50`, `431-446`)
  are rewritten to the standalone-only rule.
- `remove` and `update` keep working on recipe products as today
  (un-plan, note, section, quantity; rename already refused,
  `grocery.ts:671-675`).

### D. Drop the note (problem 4)

- Stop writing "For <title>" in the browser create path (the tool
  path goes away with section C).
- **One-time cleanup, run by hand in prod** (not in `schema.sql`):
  null `note` where `recipe_id is not null and note like 'For %'`.
  The 2026-11-30 prod query shows this predicate matches exactly
  the 104 system-written notes, including the 3 stale-title rows.
  It stays out of `schema.sql` because that file re-runs on every
  deploy: once nothing writes the note, a re-run could only ever
  hit a note the user or model wrote later ("For a party", which
  the update op allows on recipe products and
  `tests/grocery-list.test.ts:159` pins as a real case). Local dev
  stacks are reset from scratch and need no cleanup.
- `itemDetailLine` keeps its dedupe permanently. It is one line,
  it costs nothing once the notes are gone, and it keeps a
  user-written "For <title>" note from stuttering. Its tests
  (`tests/grocery-list.test.ts:153-159`) stay.

## OPEN QUESTIONS

**Q1. Sidebar and panel revives carry no amount.** Ticking a row
in the sidebar, or tapping an acquired row on the panel, revives
the product with an empty amount - for recipe AND standalone
products. Neither surface has recipe text, so B's recipe read
cannot reach them. Options:

- **(a) Recommended: a revive with no amount inherits the
  product's most recent entry.** A `before insert` trigger on
  `grocery_list_entries` copies `count` / `unit` from the
  product's newest entry when both arrive null. One place covers
  every writer (sidebar, panel, tool `add`, any future path); the
  recipe checkbox paths pass an explicit amount and are
  unaffected. The inherited amount can be stale for a recipe
  product whose recipe changed since; the user can edit it, and
  the recipe checkbox remains the way to get the current amount.
  Closes the gap for standalone items too.
- **(b)** Same rule, in the two TS writers (`openEntry` in
  `src/lib/supabase/grocery.ts:440-459` and its edge twin
  `grocery.ts:171-185`) instead of a trigger. Two copies.
- **(c)** Leave the sidebar and panel revives amount-less;
  recipe amounts come only from the checkbox paths.

## TEST AND QA COVERAGE

Coverage that pins current behavior lands first and runs against
the unchanged code (milestone 1); the tests that pin new behavior
land with their milestone, written to fail first.

- vitest (`tests/grocery-list.test.ts`):
  - `canCreateGroceryItem` with a same-name recipe row (existing
    cases 195-212; fixture already carries `recipe_id`).
  - `partitionIngredientsForAdd` revive shape (existing 399-418).
  - `groceryQtyFromIngredient`, and `groceryProductFromIngredient`
    without the note (existing 420-436 pins
    `note: 'For French Onion Soup'`; it changes in milestone 4).
  - same-name ingredients: first occurrence's amount wins.
- Deno (`supabase/functions/tests/grocery_tools.test.ts`):
  - new: standalone add never revives a recipe product; any
    `recipe_id` is refused with the checkbox message.
  - deleted with the behavior they pin: the recipe-tier cases
    (377-464), the note default (466-487), and the recipe-lookup
    failure (536-540).
  - `per_op_required_pins.test.ts` must stay green (schema shape).
- No unit seam for the two Cookbook handlers (`onRenderChange`,
  `onAddAllIngredients`); their wiring is QA-covered. The handlers
  gain only a `find` + helper call.
- QA, `docs/qa/use-cases/grocery-list-lifecycle.md`: new steps for
  re-add carries the amount (checkbox single tap and Add all), and
  a same-name staple + recipe item coexisting with the create
  button shown; expected text at lines 179 and 269 changes from
  the "For <title>" note to the recipe title (update in milestone
  4, so the post-change run does not read as a regression).
- QA, `docs/qa/use-cases/grocery-tool.md`: step 12 (lines 67-71)
  stocks a recipe product through a tool add before testing the
  rename refusal; restructure it to stock the product by ticking
  the checkbox. New step: asked to add a recipe's ingredients,
  the model points at the checkboxes and makes no add call. New
  step: remove-by-name on a name shared by a staple and a recipe
  product refuses with both candidates.
- Baseline run before milestone 2, re-run after milestone 5, both
  logged.

## MILESTONES

1. QA baseline on unchanged code; tests pinning current behavior.
2. A + B checkbox paths (+ Q1's chosen fix), with their tests.
3. C (tool refuses recipe adds; description rewrite), with the
   Deno changes and the grocery-tool QA restructure.
4. D (browser stops writing the note; QA expected text; the
   one-time prod cleanup runs after the deploy).
5. Docs: `docs/dev/grocery-list.md`, `docs/dev/cookbook.md`,
   `docs/user/grocery-list.md`; QA re-run logged.

## DECISIONS

- Amounts on the recipe checkbox paths are read from the recipe at
  add time, never stored on the product (user, 2026-11-30, option
  "a").
- Recipe products never reuse standalone products, and the reverse
  (user, 2026-11-30).
- The chat model never adds recipe ingredients; only the user does,
  from the recipe's checkboxes. A tool-side recipe add (an
  `add_recipe` op that reads names and amounts from the recipe)
  was considered and rejected as too brittle (user, 2026-11-30).
- The note cleanup is a one-time manual statement, not a
  `schema.sql` re-run (round 1 finding: a perpetual re-run would
  eat later user-written notes).
- Rejected (round 1): a partial unique index on `(recipe_id,
  lower(btrim(name)))` as a DB backstop for double-creates. Out of
  scope here; the client-side guards from the checkbox-consistency
  work cover the known races.
