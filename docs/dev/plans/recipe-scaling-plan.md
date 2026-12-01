# Recipe scaling plan

Status: DRAFT - Jeff's four design answers baked in (2026-12-01);
refinement rounds pending. Prerequisite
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

## BACKGROUND: where amounts actually live (research-verified)

- The parser stores qty as an opaque string (`Ingredient.qty`,
  `supabase/functions/_shared/cooklang-parse.ts:100`). "1/2",
  "1.5", "2-3", "=1", "to taste" are all strings.
- **Step prose carries NO ingredient amounts.** The tokenizer
  replaces every `@name{qty%unit}` token in step text with the NAME
  only (`tokenizeLine`, cooklang-parse.ts:419-427 - the ingredient
  edit pushes `name`). Amounts render only in the Ingredients
  list, in three projections (`formatQtyUnit`,
  cooklang-render.ts:145; the HTML list, the plain-text bullet, the
  markdown bullet). So scaling the list scales the visible recipe;
  there is no inline-amount rewriting problem.
- **Timers are the exception and must NOT scale.** Timer tokens DO
  carry their display amount in step prose (`Bake for 25 minutes`)
  and in the Timers block (cooklang-parse.ts:428-441). Doubling a
  recipe does not double the bake time; the scaler never touches
  `timers` or `duration`.
- **Servings is a metadata string** (`>> servings: 4`, rendered as
  a labelled fact, cooklang-render.ts:1033). Scales when it parses
  as a number.
- **`=amount` is not parsed today.** A `@salt{=1%tsp}` qty reads as
  the literal string "=1". The scaler recognizes the leading `=`
  as the Cooklang spec's locked-quantity marker and leaves the
  amount (and its literal rendering) alone.
- **The grocery seam is one function.** Checkbox adds (single tap
  and Add all) pass `groceryQtyFromIngredient(ingredient)`
  (`src/lib/ui/grocery-list.ts:611`); the entry-opening RPC
  inherits when a surface passes null. Scaled checkbox adds are
  explicit amounts and are unaffected by the inherit rule.
- **The recipe tools select columns by name**
  (`supabase/functions/venice/tools/recipes.ts:99,138-140`), so a
  new scale column never reaches the model. Deliberate: the model
  reasons about the recipe at its authored size, and would treat a
  scaled amount as the real one.

## PROPOSED APPROACH

### A. Storage: a `scale` column on `recipes`

- `alter table recipes add column if not exists scale numeric
  not null default 1 check (scale > 0 and scale <= 20)`. One
  decimal of headroom above any sane dinner multiplier; the check
  is the wire bound.
- **Bookmark-flag discipline** (the same contract as `upcoming` /
  `favorite`): the scale is user workflow state, not content. No
  version row, no `updated_at` bump, untouched by revert, outside
  every trigger (the grocery invalidation trigger fires only when
  `cooklang` changes; the embedding-clearing trigger watches
  title/cooklang/source). Syncs across devices like any recipe
  column.
- `setRecipeScale(id, scale)` in the cookbook slice: a direct table
  update beside `setRecipeUpcoming` / `setRecipeFavorite`, NO
  version row, NO `updated_at` bump.

### B. The transform: one pure module, applied once after parse

New `src/lib/cooklang-scale.ts` (browser-only; the edge never
scales):

- `parseQtyText(s)` - classifies a cooklang qty string: decimal,
  integer, fraction (`1/2`), mixed (`1 1/2`), range (`2-3`, both
  ends numeric), locked (`=...`), non-numeric (returns null =
  unscalable, passes through verbatim).
- `scaleRecipe(recipe, scale)` returns a scaled AST:
  - every scalable ingredient qty multiplied and re-formatted;
  - `servings` metadata multiplied when numeric;
  - timers, cookware, step prose untouched;
  - the parsed `Recipe` type gains an OPTIONAL `preciseQty?:
    string` on Ingredient (the unrounded scaled amount, set only
    by the scaler, only when rounding happened). The edge never
    sets it; `dedupeIngredients` keys on name|qty|unit|optional
    and ignores it.
- **Unit-aware number form** (Jeff, 2026-12-01): the unit string
  decides the output form.
  - **Metric units** (a closed set: g, kg, mg, ml, l, cl, dl) get
    DECIMALS, unrounded beyond a sane 2-decimal trim (250 g at 1.5
    = 375 g; 0.15 l at 1.333 = 0.2 l after trailing-zero trim).
  - **Everything else** - imperial (cup, tbsp, tsp, oz, lb, quart,
    pint, fl oz, stick) AND count units (can, pack, clove, bunch)
    AND unitless counts - gets FRACTIONS, snapped to the cooking
    denominators {2, 3, 4, 8} within a small tolerance. Nothing
    snaps cleanly: the decimal renders as-is and carries the badge
    (below).
- **The precision badge** (Jeff, 2026-12-01): when a fractional
  result was ROUNDED (snap moved it), the scaled ingredient carries
  `preciseQty`, and the HTML renderer emits a small badge after the
  amount (`<span class="cook-qty-approx">, a tilde-class glyph)
  whose HTML title attribute holds the precise amount (`1.125
  cups` for the rounded `1 1/8`). Desktop: native hover tooltip.
  Mobile:
  a LONG-PRESS ON THE BADGE ITSELF opens a small inline dialog with
  the precise amount - scoped to the badge element so it can never
  collide with the grocery-checkbox tap on the row. Plain-text and
  markdown exports carry the precise amount inline in parentheses
  instead (no hover surface there).
- The three renderers and `recipeToc` stay UNTOUCHED: they render
  the scaled AST. The only renderer change is the badge span
  (opt-in via `preciseQty`).

### C. UI: the dropdown, the custom input, the highlight

- A scale control on the detail pane's action bar (beside rating /
  bookmarks / delete). A `<select>` with 0.5x / 1x / 1.5x / 2x and
  a "Custom..." option; selecting Custom swaps in a small inline
  numeric input with validation (positive decimal, respects the
  column's 0-20 bound; invalid input shows the error and does not
  write). A stored custom value shows as its own selected option
  label (`2.5x`) until changed.
- **The non-1 highlight** (Jeff's original spec): when scale != 1
  the control renders in an accent style (border + label) so a
  recipe saved at 2x reads as scaled weeks later. The detail pane
  also shows a one-line hint under the control ("Scaled x2 - amounts
  below are doubled") while scale != 1.
- The EDIT pane always shows the raw cooklang source, unscaled
  (you edit the source, not a projection).

### D. The interstitials (Jeff, 2026-12-01)

**D1. Grocery-list rescale.** Changing the scale (any path:
preset, custom, back to 1) when the recipe has on-list
recipe-linked items opens a small modal: "You have N items from
this recipe on your grocery list. Update their amounts to the new
scale?" Yes / No. Yes re-scales each open entry's `count` text with
the same qty parser (entries carry cooklang text like "200 g" or
"1/2"; amounts that do not parse - "to taste" - are left alone and
reported). No leaves them; the next checkbox re-add gets the new
scale via the bridge.

**D2. Copy at scale.** Copy as text / Copy as Markdown when scale
!= 1 opens the same-shaped modal: "Copy at the original size or
the scaled size (x1.5)?" Original / Scaled. The export renders the
scaled or unscaled AST accordingly. Scale == 1 copies straight
through with no modal.

### E. The grocery bridge reads scaled amounts

`parsedDetail` becomes a `$derived` scaled view of the parse
(`scaleRecipe(parsedDetail, scale)`); the checkbox handler, Add
all, and the checked-state sync read the SCALED ingredients, so
`groceryQtyFromIngredient` carries scaled amounts with zero bridge
changes. An ingredient whose amount is unscalable ("to taste") or
locked passes through unscaled, same as today. Cooking mode
renders the same scaled view (Jeff: agreed) - the used-checkbox
marks key by row ordinal and name, both stable under scaling
because row structure does not change, only qty strings.

### F. State and transition matrix

| State | Meaning | Entry | Exit |
| --- | --- | --- | --- |
| scale=1 (default) | unscaled render | recipe load; user picks 1x | user picks a scale |
| scale=preset | scaled render, accent control | preset select; stored value load | pick 1x / other / Custom |
| scale=custom-input | inline numeric editor open | "Custom..." selected | valid submit (writes, label becomes Nx) / cancel (reverts to prior) |
| scale write | persistence in flight | submit | settle: control reflects stored value; failure rolls the select back and shows the error line |
| D1 modal closed | normal | no on-list items, or previous answer settled | scale change with N>0 on-list items |
| D1 modal open | asking about N items | scale change, N>0 | Yes (rescale entries, then close) / No (close, no writes) |
| D1 applying | rescale writes in flight | Yes | settle: entries updated (partial failures reported per-item) |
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

`tests/recipe_tools.test.ts` (or the combo seam test) pins that
every `recipes` tool projection (list select, get select, save
echo) lists its columns explicitly and that NONE of them is
`scale` - so a future column-list edit cannot silently leak the
scale into the model's context.

## TEST AND QA COVERAGE

- vitest `tests/cooklang-scale.test.ts`: parse classification
  (decimal / fraction / mixed / range / locked / non-numeric),
  scaling each form, unit-form rules (metric decimal, imperial
  fraction, count fraction, unitless fraction), snapping +
  tolerance, badge data (preciseQty only when rounded), servings,
  `=` passthrough, timer untouched, step prose untouched.
- vitest `cookbook-screen.test.ts`: dropdown state machine
  (matrix above), custom validation bounds, D1/D2 modal decisions
  (open when N>0, not when 0; copy at 1 skips).
- Deno: nothing (the edge never scales; the recipes-tool column
  assertion is vitest-side against the browser schema).
- QA: new `docs/qa/use-cases/cookbook-scaling.md` - dropdown +
  highlight + custom; re-add carries scaled amount; D1 modal on a
  recipe with on-list items (Yes path updates DB counts; No path
  leaves them); copy interstitial both ways; cooking mode scaled;
  `=` locked amounts unchanged; timer unchanged at 2x; badge
  hover (desktop) + long-press (mobile emulation). Baseline run on
  unchanged code, re-run post-change, logged.

## MILESTONES

1. `cooklang-scale.ts` + its vitest suite (pure; no UI).
2. Schema column + `setRecipeScale` + dropdown/custom UI +
   highlight (+ QA scaffold).
3. Render scaling: scaled derived view in the detail pane,
   servings, badges (+ the renderer's opt-in badge span).
4. Grocery bridge on the scaled view + D1 interstitial.
5. D2 copy interstitial.
6. Docs (`docs/dev/cookbook.md`, `docs/user/cookbook.md`) + QA
   baseline + post-change runs logged.

## DECISIONS

- Scale is per-recipe user state on the recipes row: no version
  row, no updated_at bump, revert untouched (Jeff, 2026-11-30,
  "like the favorite flag").
- Tool calls never see the scale; the model always reasons at
  authored size (Jeff, 2026-11-30, original spec).
- On scale change, ASK about on-list items rather than
  auto-updating or ignoring (Jeff, 2026-12-01).
- Copy-as-text/markdown at non-1 scale ASKS which size (Jeff,
  2026-12-01).
- Rounding is unit-driven: metric decimals unrounded, everything
  else fractions snapped to {2,3,4,8} with a precision badge
  exposing the exact value (Jeff, 2026-12-01).
- Cooking mode renders scaled (Jeff, 2026-12-01).
