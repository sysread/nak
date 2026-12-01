# Grocery recipe-separation plan

Status: REFINED - two rounds complete (round 1: seven-lens
fan-out; round 2: fresh reviewer, both audits PASS after
revision). Prerequisite for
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

**Every entry-opening write inherits the product's previous
amount** when the caller passes none. The rule lives in one SQL
function (below); the recipe checkbox paths additionally read the
recipe's CURRENT amount at add time:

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

### B1. The entry-opening RPC (covers sidebar, panel, tool, and any future writer)

Opening a list entry becomes one SQL function in `schema.sql`,
`public.open_grocery_list_entry(p_user_id, p_product_id, p_count,
p_unit)`:

```sql
insert into grocery_list_entries (user_id, product_id, count, unit)
  select p_user_id, p_product_id
       , coalesce(p_count, (select entry.count from ... newest entry ...))
       , coalesce(p_unit,  (select entry.unit from ... newest entry ...))
      on conflict do nothing;
```

- The inherit reads come from scalar subqueries, not a from-clause
  join: a product with no prior entry must still insert (with
  nulls inherited as null), not silently no-op. First-time creates
  call this RPC immediately after the product insert
  (`grocery.ts:432`), so the empty-history case is the common one.
- `coalesce` (the compact `case`) inherits the previous entry's
  amount per column when the caller passes null - so a sidebar
  tick, a panel revive, or a tool add that carries no amount
  reuses the product's last amount. The recipe checkbox paths pass
  an explicit amount when the ingredient HAS one; an ingredient
  with no amount (`@salt`) passes null and inherits, which is the
  wanted behavior for a re-add of a quantity-less staple.
- **Why a function and not a trigger** (user, 2026-11-30): a
  trigger is action at a distance - the behavior lives only in
  `schema.sql`, and every call site needs a comment that must
  survive forever to point at it. The function names the behavior
  AT the call site: every writer's code reads
  `open_grocery_list_entry(...)`, greppable, and the body sits
  next to the table it defends. It keeps the trigger's coverage
  (one definition, every writer, including future ones, since
  opening an entry means calling it).
- `on conflict do nothing` preserves the existing
  already-on-list-is-not-an-error behavior (the TS copies check
  error code 23505, `src/lib/supabase/grocery.ts:455-458`).
- The two TS `openEntry` copies
  (`src/lib/supabase/grocery.ts:440-459` and the edge twin,
  `grocery.ts:171-185`) are replaced by calls to the RPC - the
  logic is said once, in SQL. `setProductOnList` keeps its
  signature and forwards; all its callers
  (`Cookbook.svelte:1334,1257-1258`, `GroceryList.svelte:169`,
  `grocery-store.svelte.ts:250-255`, `Groceries.svelte:435`) are
  covered unchanged.
- The product's "newest entry" reads by most recent `added_at`
  regardless of state (the last purchase is the natural last
  amount). No index on `(product_id, added_at)` exists today; add
  `grocery_list_entries_product_added_idx` in the same change (the
  inherit lookup is on every revive path).
- Grants, both sides call this RPC: `grant execute ... to
  authenticated` (browser, per the `mark_second_thoughts_acted`
  precedent, `schema.sql:1177-1179`) and `grant execute ... to
  service_role` (edge). Supabase revokes EXECUTE from PUBLIC on
  functions, so a missing browser grant fails the call at
  PostgREST. SECURITY INVOKER; the browser passes its `auth.uid()`
  as `p_user_id` under RLS, the edge passes its `ctx.userId` under
  the service-role bypass (the `consolidate_memories` pattern,
  `schema.sql:2424-2441`). The `schema-dml-columns` guardrail test
  scans function bodies, but plpgsql bodies are otherwise
  unvalidated by sync - the RPC must be exercised by the QA run,
  not trusted to a green sync.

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
  the tool description's recipe sentence (lines 96-98) and its
  revive sentence (lines 92-95, "an EXISTING catalog product is
  revived" becomes standalone-only), the item note's "defaults to
  'For <title>'" text (lines 189-195), and the `recipe_id`
  property description (lines 209-216). New wording: recipe
  ingredients are added by the user from the recipe's checkboxes
  in the Cookbook; when the user wants a recipe's ingredients on
  the list, tell them that instead of calling add; add items only
  when the user asks (the 2026-11-29 turn added a list unprompted).
  `formatGroceryArgs` keeps `recipe_id` in its key list (line 46)
  so a refused call still renders its argument.
- Comment rewrites in `supabase/functions/venice/tools/grocery.ts`:
  the tier-probe comment block (`grocery.ts:431-446`) and the file
  header's "No RPCs" note (`grocery.ts:24-28`, which B1 makes
  false). The header comment at lines 41-50 is the schema-caps
  mirror note, NOT a tier comment; leave it alone.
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

None open. The sidebar/panel revive gap (former Q1) is resolved by
the entry-opening RPC (section B1).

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
2. A + B + B1 (browser checkbox amounts, the entry-opening RPC,
   and the two TS copies rewired to it), with their tests.
   The RPC is exercised in the QA baseline setup, since plpgsql
   bodies are not validated by schema sync.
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
- Re-adds from surfaces without recipe text (sidebar, panel,
  tool) inherit the product's previous amount, implemented as one
  entry-opening SQL function, NOT a trigger (user, 2026-11-30:
  a trigger's logic is invisible at the call site and survives
  only through comments; the function names the behavior where
  each writer calls it).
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
