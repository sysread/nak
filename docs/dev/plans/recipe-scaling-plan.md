# Recipe scaling plan

Status: REFINED - round 1 (seven-lens fan-out) + round 2 (fresh
reviewer, both audits PASS) folded in; the post-round-2 revision is
small and mechanical, unaudited per the two-round cap. Prerequisite
[`grocery-recipe-separation-plan.md`](./grocery-recipe-separation-plan.md)
landed as main 7e4efbf4.

## SYNOPSIS

A per-recipe scale multiplier (presets 0.5 / 1.0 / 1.5 / 2.0 plus a
validated custom decimal) that scales the displayed ingredient
amounts and the servings metadata, the amounts the grocery bridge
adds, and - on request via an interstitial - the amounts already on
the grocery list and the copy-as-text / markdown exports. The scale
persists per recipe, is highlighted whenever it is not 1, and is
invisible to the chat model.

## PROBLEM

Recipes are stored at one fixed size. Cooking for two from a
four-serving recipe means mental arithmetic on every ingredient
line, every time. The grocery bridge reads the cooklang verbatim,
so every checkbox add plans the recipe-size amount regardless of
how many people are actually coming.

## BACKGROUND

**A founding decision is being reversed on purpose.** The cookbook's
founding commit (ab22cbd4) explicitly excluded servings scaling
("no shopping-list logic, no meal planning, no servings scaling"),
and `docs/dev/cookbook.md` still carries that line. This plan
supersedes it; milestone 6 updates the doc line and names why the
old exclusion existed (the cookbook was a staging area for
AnyList transfer, which does its own arithmetic).

**Where amounts actually live** (all verified against the code):

- The parser stores qty as an opaque string (`Ingredient.qty`,
  `supabase/functions/_shared/cooklang-parse.ts:100`). "1/2",
  "1.5", "2-3", "=1", "to taste" are all strings.
- **Step prose carries NO ingredient amounts.** The tokenizer
  replaces every `@name{qty%unit}` token in step text with the
  NAME only (the ingredient edit pushes `name`,
  cooklang-parse.ts:418). No commit, comment, or doc records WHY
  the parser behaves this way - the plan relies on the behavior,
  not on any recorded rationale. Amounts render only in the
  Ingredients list, in three projections (`formatQtyUnit`,
  cooklang-render.ts:145; the HTML list at :445, the plain-text and
  markdown bullets at :475).
- **Timers are the exception and must NOT scale.** Timer tokens DO
  carry their display amount in step prose and in the Timers block
  (cooklang-parse.ts:428-443). Doubling a recipe does not double
  the bake time. Corollary: scaling must NOT live inside
  `formatQtyUnit` - that helper is also how timer durations render
  (cooklang-render.ts:158-161), and a scale there would silently
  scale timers. This is why the transform lives above the render
  layer.
- **Servings is a metadata string** (`>> servings: 4`, rendered as
  a labelled fact, cooklang-render.ts:1094-1103). Scales when it
  parses as a number.
- **`=amount` is not parsed today.** A `@salt{=1%tsp}` qty reads as
  the literal string "=1". The scaler recognizes the leading `=`
  as the Cooklang spec's locked-quantity marker and leaves the
  amount (and its literal rendering) alone.
- **The grocery seam is one function.** Checkbox adds (single tap
  and Add all) pass `groceryQtyFromIngredient(ingredient)`
  (`src/lib/ui/grocery-list.ts:621`); the entry-opening RPC
  inherits when a surface passes null. Scaled checkbox adds are
  explicit amounts and are unaffected by the inherit rule.
- **The recipes tools select columns by name**
  (`supabase/functions/venice/tools/recipes.ts:99,139`) and the
  versioned-write RPC echoes explicit columns
  (`supabase/schema.sql` recipe_update_with_version return). No
  recorded rationale says WHY the selects are column-explicit -
  the invisibility rule below is Jeff's spec (2026-11-30), made a
  contract by the plan's test, not a pre-existing code intent.

## PROPOSED APPROACH

### A. Storage: a `scale` column on `recipes`

- `alter table recipes add column if not exists scale numeric
  not null default 1`, with the bound as a NAMED constraint
  following the house `pg_constraint` do-block pattern (the
  `recipes_rating_check` precedent, `supabase/schema.sql:2676-2686`):
  `scale > 0 and scale <= 20`.
- **Bookmark-flag discipline** (the same contract as `upcoming` /
  `favorite`, commit fcb75a75): the scale is user workflow state,
  not content. No version row, no `updated_at` bump, untouched by
  revert, outside every trigger (verified: the grocery invalidation
  trigger fires only when `cooklang` changes, schema.sql:4528; the
  embedding-clearing trigger watches title/cooklang/source,
  schema.sql:4930-4932).
- **Offline follows the bookmark pattern** (the archaeology flag):
  the scale control DISABLES when offline, exactly like the
  bookmark / edit / delete controls
  (`docs/dev/cookbook.md` "Offline cache" interaction). Accepted
  consequence of the no-bump rule: the offline reconcile compares
  `updated_at` (`src/lib/offline-sync.svelte.ts:104-115`), so a
  scale-only change never refreshes the cached copy - the cached
  recipe carries the old scale until the next online detail open
  heals it through the `getRecipeCached` read-through
  (offline-sync.svelte.ts:298-304). Stated here so it is a known
  consequence, not a discovered bug.
- **The read path** (the plan's first draft missed it entirely):
  `scale` is added to the `Recipe` interface
  (`src/lib/supabase/types/cookbook.ts:21`) and to every browser
  recipes select - `getRecipe` (cookbook.ts:220-224),
  `listRecipes` (:100-104), `listRecipesPage`, `listUpcomingRecipes`
  (:192-198), `listFavoriteRecipes` (:204-211), and the search
  ILIKE select (:262) - AND to the semantic-search RPC's return
  table (`search_recipes_by_embedding`, schema.sql:5093-5119,
  cast client-side at cookbook.ts:270-280), so a recipe found by
  meaning-search renders at its stored scale rather than 1x.
  Readers treat a missing/undefined scale as
  1, which covers stale offline rows transparently. The existing
  `makeRecipe` test fixtures (recipe-detail.test.ts,
  cookbook-screen.test.ts, cookbook-tools.test.ts) gain the field.
- `setRecipeScale(id, scale)` in the cookbook slice: a direct table
  update beside `setRecipeUpcoming` / `setRecipeFavorite` (both
  cookbook.ts:428,446), NO version row, NO `updated_at` bump.

### B. The transform: one pure module, applied once after parse

New `src/lib/cooklang-scale.ts`, re-exported through the
`src/lib/cooklang.ts` barrel (that file is the documented single
import surface). Browser-only; the edge never scales.

- `parseQtyText(s)` - classifies a cooklang qty string: decimal,
  integer, fraction (`1/2`), mixed (`1 1/2`), range (`2-3`, both
  ends numeric), locked (`=...`), non-numeric (returns null =
  unscalable, passes through verbatim). It BUILDS on the existing
  number grammar: `parseDurationNumber` (cooklang-render.ts:204-212)
  already defines decimal/fraction/mixed for timers, and
  `timerSpanSeconds` (:222) already splits ranges on `-`, en dash,
  and "to". HOIST the number grammar into cooklang-scale.ts and
  have cooklang-render import it from there (a runtime dependency
  in ONE direction: render -> scale; the reverse would cycle,
  because the renderer also imports the scaled-ingredient type for
  the badge, type-only). "What is a cooklang number" then has ONE
  definition, and the range-split shape is reused so `2-3` and
  `2-3` tokenize identically in both places.
- `scaleRecipe(recipe, scale)` returns a scaled view:
  - every scalable ingredient qty multiplied and re-formatted;
  - `servings` metadata multiplied when numeric;
  - timers, cookware, step prose untouched;
  - the scaled ingredient type is browser-local:
    `ScaledIngredient extends Ingredient { preciseQty?: string }`
    (the unrounded scaled amount, set only when the displayed value
    differs from the exact scaled value). The shared parser file in
    the Deno island is NOT touched; the edge cannot see the field,
    which makes "the edge never sets it" mechanical.
- **Unit-aware number form** (Jeff, 2026-12-01): the unit string
  decides the output form.
  - **Metric units** (a closed set: g, kg, mg, ml, l, cl, dl) get
    the EXACT decimal - computed, trailing zeros trimmed
    (250 g at 1.5 = 375; 0.15 l at 1.333 = 0.19995, exactly). No
    rounding happens, so no badge ever appears on a metric amount.
  - **Everything else** - imperial (cup, tbsp, tsp, oz, lb, quart,
    pint, fl oz, stick) AND count units (can, pack, clove, bunch)
    AND unitless counts - gets FRACTIONS, snapped to the cooking
    denominators {2, 3, 4, 8} within a small tolerance.
- **The precision badge** (Jeff, 2026-12-01), ONE trigger:
  `preciseQty` is set exactly when the displayed value differs
  from the exact scaled value - which in practice means a fraction
  snap moved it. Metric amounts are exact by construction and
  never badge. The HTML renderer emits a small badge after the
  amount (`<span class="cook-qty-approx">, a tilde-class glyph)
  whose HTML title attribute holds the precise amount (`1.125
  cups` for the rounded `1 1/8`). Desktop: native hover tooltip.
  Mobile: a LONG-PRESS ON THE BADGE ITSELF opens a small inline
  dialog with the precise amount.
  **The badge sits INSIDE the grocery label element** (the amount
  span
  is inside the cook-buy-label class, cooklang-render.ts:457), so
  a naive
  tap forwards to the checkbox (grocery add in list mode, used-mark
  in cooking mode). The detail pane's existing delegated click
  handler on each render container (the same seam that intercepts
  timer links) checks for the badge class, calls preventDefault so
  the label never activates the checkbox, and handles the
  interaction there; the long-press touchstart/touchend handling
  lives in the same delegation point. Scoped to the badge element,
  it can never collide with the grocery-checkbox tap on the row.
  Plain-text and markdown exports carry the precise amount inline
  in parentheses instead (no hover surface there). The three
  renderers otherwise stay UNTOUCHED: they render the scaled AST;
  the badge span is the only renderer change, opt-in via
  `preciseQty`.
- Past versions (the History panel's view) and the edit preview
  parse independently and stay UNSCALED - you view and edit the
  source, not a projection.

### C. UI: the dropdown, the custom input, the highlight

- A scale control on the detail pane's action bar (beside rating /
  bookmarks / delete; a native `<select>` beside the icon groups,
  not inside them - no in-repo precedent for a select inside a
  merged button group). Values 0.5x / 1x / 1.5x / 2x and a
  "Custom..." option; selecting Custom swaps in a small inline
  numeric input with validation (positive decimal - a decimal
  POINT only, a comma like "1,5" is rejected with the same error
  message; respects the column's 0-20 bound; invalid input shows
  the error and does not write). A stored custom value shows as
  its own selected option label (`2.5x`) until changed.
- The dropdown/custom state machine, validation, and the modal
  open/queue decisions (section F) live in
  `src/lib/ui/cookbook-screen.ts` per the repo's layering rule -
  NOT in Cookbook.svelte.
- **The non-1 highlight** (Jeff's original spec): when scale != 1
  the control renders in an accent style (border + label) so a
  recipe saved at 2x reads as scaled weeks later. The detail pane
  also shows a one-line hint under the control ("Scaled x2 - amounts
  below are doubled") while scale != 1.
- The EDIT pane always shows the raw cooklang source, unscaled
  (you edit the source, not a projection).

### D. The interstitials (Jeff, 2026-12-01)

Both follow the Wiki confirm-strip precedent (Wiki.svelte:2023) -
an inline in-pane strip/modal, NOT `window.confirm`: Cookbook.svelte
documents a WebKit hazard where an async `window.confirm` is
suppressed off the user gesture (Cookbook.svelte:906-911), and D1
opens exactly in that async context (the scale write settles
first). D2's two-option shape does not map to OK/Cancel anyway.

**D1. Grocery-list rescale.** Changing the scale (any path:
preset, custom, back to 1) when the recipe has on-list
recipe-linked items opens a small modal: "You have N items from
this recipe on your grocery list. Update their amounts to the
recipe's amounts at the new scale?" Yes / No.

- **The rescale derives from the authored cooklang, NOT from the
  entries' current text.** An entry's stored count has mixed
  provenance (added at 1x weeks ago, re-added at 2x, inherited
  from a pre-feature add, or hand-edited on the Groceries tab), so
  multiplying the stored text by anything double-counts or
  under-counts. Instead: match each recipe-linked product to its
  recipe ingredient by normalized name (the same name-keyed match
  `recipeCheckboxItemIds` performs, grocery-list.ts:558-580) and
  write that ingredient's amount AT THE NEW SCALE, using the same
  unit-driven formatting as `scaleRecipe` so a D1-rescaled entry
  reads identically to a checkbox re-add at the same scale.
- Unmatched entries (a product whose name no longer parses) are
  reported and left alone.
- The modal's Yes is the consent for overwriting HAND-EDITED
  amounts: the copy says amounts on the list are replaced with the
  recipe's scaled amounts.
- **The Yes waits for in-flight checkbox writes first**: the
  existing `bridgeWriteSettles` registry (the promise set Add all
  drains, Cookbook.svelte) is awaited before computing N and
  applying, so a checkbox batch that captured click-time amounts
  at the old scale cannot land after the rescale and silently
  overwrite it. A batch STARTED while the modal is open behaves
  the same way - its writes settle before the rescale reads.
- A No applies to THAT change only; the next scale change re-asks
  (no sticky dismissal).
- Unmatched entries (a product whose name no longer parses) are
  reported and left alone.
- No leaves them; the next checkbox re-add gets the new scale via
  the bridge.

**D2. Copy at scale.** The copy handlers re-parse the recipe fresh
(`onCopyPlain` / `onCopyMarkdown`, Cookbook.svelte:948-963 call
`parseCooklang(r.cooklang)` themselves - `parsedDetail` going
scaled touches nothing). Copy as text / Copy as Markdown when
scale != 1 opens the same-shaped modal: "Copy at the original size
or the scaled size (x1.5)?" Original / Scaled. Original renders
that local parse as-is (no change to the current code path);
Scaled runs `scaleRecipe` on it first and feeds the SCALED AST
into the existing `recipeToPlainText` / `recipeToMarkdown`
renderers. Scale == 1 copies straight through with no modal.

- **The records ZIP keeps authored size by design**: the
  cooking-log ZIP's `recipe.md` (`buildRecipeMarkdown`,
  `src/lib/recipe-records-export.ts:65`) renders the recipe as
  stored - an archival record, like the History panel - and gets
  no interstitial. Only the two copy buttons ask.

### E. The grocery bridge reads scaled amounts

`parsedDetail` is already a `$derived` parse
(Cookbook.svelte:1026); section B's `scaleRecipe` composes INSIDE
that existing derived, so every consumer - detail render, TOC,
checkbox sync, handlers, cooking-mode row count - sees scaled
amounts with zero extra wiring. `groceryQtyFromIngredient` carries
scaled amounts with zero bridge changes. An ingredient whose
amount is unscalable ("to taste") or locked passes through
unscaled, same as today. Cooking mode renders the same scaled view
(Jeff: agreed) - the used-checkbox marks key by row ordinal and
name, both stable under scaling because row structure does not
change, only qty strings.

### F. State and transition matrix

| State | Meaning | Entry | Exit |
| --- | --- | --- | --- |
| scale=1 (default) | unscaled render | recipe load; user picks 1x | user picks a scale |
| scale=preset | scaled render, accent control | preset select; stored value load | pick 1x / other / Custom |
| scale=custom-input | inline numeric editor open | "Custom..." selected | valid submit (writes, label becomes Nx) / cancel (reverts to prior) |
| scale write | persistence in flight | submit | settle: control reflects stored value; failure rolls the select back and shows the error line |
| D1 modal closed | normal | no on-list items, or previous answer settled | scale change with N>0 on-list items |
| D1 modal open | asking about N items | scale change, N>0 | Yes (rescale entries, then close) / No (close, no writes) |
| D1 applying | rescale writes in flight | Yes | settle: entries updated (unmatched entries reported) |
| D2 modal closed | copy runs unscaled | scale==1 | copy at scale!=1 |
| D2 modal open | asking copy size | copy click at scale!=1 | Original (unscaled render) / Scaled (scaled render) |
| badge idle | rounded amount shown | render with preciseQty | hover (title) / long-press (dialog) |
| badge dialog | precise amount shown | long-press on badge | dismiss (tap elsewhere / another tap) |

Precedence rules: only ONE modal at a time (a D1 open while D2
fires queues D2 behind it); a scale change during an open modal
re-computes N and re-opens; the write of the scale itself NEVER
waits on a modal answer (the recipe persists the scale immediately;
the modal only governs the follow-on effects).

### G. Model invisibility is asserted by a test

The recipes tools live in the Deno island, and
`supabase/functions/tests/recipe_tools.test.ts` already pins the
list op's select string exactly (:113). The invisibility assertion
EXTENDS that file: the get op's select (:139) and the save echo
columns assert no `scale`. The `recipe_update_with_version` /
`recipe_create_with_version` echo column lists in `schema.sql`
(the other model-visible surface) are asserted vitest-side by
string-scan - the grant-pair test precedent. A future column-list
edit that leaks the scale fails the gate either way.

## TEST AND QA COVERAGE

- vitest `tests/cooklang-scale.test.ts`: parse classification
  (decimal / fraction / mixed / range / locked / non-numeric),
  scaling each form, unit-form rules (metric exact decimal, imperial
  fraction, count fraction, unitless fraction), snapping +
  tolerance, badge data (preciseQty exactly when displayed differs
  from exact), servings, `=` passthrough, timer untouched, step
  prose untouched. Reuse the round-trip assertion shape from
  tests/cooklang.test.ts's cookbook-style describe (parse -> scale
  -> render -> assert string); no new fixtures machinery.
- vitest `cookbook-screen.test.ts`: dropdown state machine
  (matrix above), custom validation bounds, D1/D2 modal decisions
  (open when N>0, not when 0; copy at 1 skips), D1 rescale
  computation (authored-cooklang derivation, unmatched reporting,
  formatted output).
- Deno: extend `supabase/functions/tests/recipe_tools.test.ts`
  with the get/save no-scale column assertions (the list select is
  already pinned there); `per_op_required_pins.test.ts` and
  `functions-check` must stay green.
- No unit seam for Cookbook.svelte's handlers; their wiring is
  QA-covered.
- QA: new `docs/qa/use-cases/cookbook-scaling.md` - dropdown +
  highlight + custom; re-add carries scaled amount; D1 modal on a
  recipe with on-list items (Yes path recomputes from the recipe;
  No path leaves them); copy interstitial both ways; cooking mode
  scaled; `=` locked amounts unchanged; timer unchanged at 2x;
  badge hover (desktop) + long-press (mobile emulation); the
  OFFLINE stale-scale case (a scale change on another device does
  not reach the offline copy until the next online detail open).
  Baseline
  run on unchanged code, re-run post-change, logged.

## MILESTONES

1. `cooklang-scale.ts` + its vitest suite (pure; no UI; exports
   the shared number grammar).
2. Schema column + the READ path (type + five selects) +
   `setRecipeScale` + dropdown/custom UI + highlight + fixture
   updates (+ QA scaffold). The stored-value state needs the read
   path; the hint line ships in milestone 3 with the thing it
   describes.
3. Render scaling: scaled derived view in the detail pane,
   servings, badges (+ the renderer's opt-in badge span) + the
   non-1 hint line.
4. Grocery bridge on the scaled view + D1 interstitial (authored-
   cooklang rescale math).
5. D2 copy interstitial.
6. Docs: `docs/dev/cookbook.md` (supersede the founding
   "no servings scaling" line, cite the reversal), the
   grocery-list Interactions bullet if the bridge wording changes,
   `docs/user/cookbook.md`, and a stale-scale line in
   `docs/dev/offline-cache.md`; QA baseline + post-change runs
   logged.

## DECISIONS

- Scale is per-recipe user state on the recipes row: no version
  row, no updated_at bump, revert untouched (user, 2026-11-30,
  "like the favorite flag").
- Tool calls never see the scale; the model always reasons at
  authored size (user, 2026-11-30, original spec; asserted by
  section G's test, since the explicit column lists predate the
  rule without a recorded rationale).
- On scale change, ASK about on-list items rather than
  auto-updating or ignoring; the rescale derives from the authored
  recipe, overwriting hand-edited amounts with consent (user,
  2026-12-01).
- Copy-as-text/markdown at non-1 scale ASKS which size (user,
  2026-12-01).
- Rounding is unit-driven: metric decimals EXACT (no rounding, no
  badge), everything else fractions snapped to {2,3,4,8} with a
  precision badge exposing the exact value (user, 2026-12-01).
- Cooking mode renders scaled (user, 2026-12-01).
- The interstitials are inline modals following the Wiki
  confirm-strip precedent, not window.confirm (the WebKit
  async-confirm hazard, Cookbook.svelte:906-911).
- The cooking-log ZIP export stays authored-size (an archival
  record, like History); only the two copy buttons ask (round-2
  scope fix).
- The badge's touch interaction is a TAP (not the draft's
  long-press): with the tap isolated from the checkbox label, a tap
  is simpler and strictly more discoverable, and the desktop hover
  title still carries the same amount (self-review fix, recorded
  2026-12-02).
- Snapping is unit-driven, not input-form-driven: a decimal amount
  under an imperial or count unit snaps like a fraction input does
  ("1.5 cup" at 1.333 -> "2 cups"), per the user's rounding spec;
  only metric renders decimals (self-review alignment with the
  plan's section B, 2026-12-02).
