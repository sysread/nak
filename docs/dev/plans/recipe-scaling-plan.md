# Recipe scaling plan

Status: ROUGH DRAFT. Not refined. Blocked on
[`grocery-recipe-separation-plan.md`](./grocery-recipe-separation-plan.md)
shipping green in prod.

## SYNOPSIS

A per-recipe scale multiplier (0.5, 1, 1.5, 2, or a custom
decimal) that changes the displayed ingredient amounts and
servings, and the amounts the grocery bridge adds. The scale
persists on the recipe and is highlighted when it is not 1.

## SHAPE (rough)

- **Storage**: a `scale` column on `recipes` (default 1). It works
  like the bookmark flags: no version row, no `updated_at` bump,
  untouched by revert. It syncs across devices.
- **Tools stay at 1.0**: the recipe tools select columns by name
  (`supabase/functions/venice/tools/recipes.ts:99,138-140`), so
  the model never sees the scale. Keep it that way on purpose; the
  model would otherwise treat scaled amounts as the real ones.
- **Amount math**: parse qty text as a whole number, decimal,
  fraction, mixed number, or range (Cooklang spec: ranges scale
  both ends; `=` locks an amount). Unparseable text passes
  through unchanged. Output keeps the input's form: a decimal
  stays decimal, a fraction stays a fraction. The existing
  `parseDurationNumber` (`src/lib/cooklang-render.ts:204-212`)
  is the starting point.
- **Servings**: scale the `>> servings:` metadata value when it
  parses as a number.
- **UI**: dropdown in the detail pane (0.5 / 1.0 / 1.5 / 2.0 /
  Custom). Custom opens an inline decimal input with validation.
  A non-1 value is visually highlighted.
- **Grocery bridge**: multiply through
  `groceryQtyFromIngredient` (built by the separation plan), so
  first adds and re-adds both carry the scaled amount.

## OPEN QUESTIONS

1. Changing the scale while items are already on the list: leave
   them (recommended) or update them.
2. Fraction rounding: which denominators to snap to (halves,
   thirds, quarters, eighths?) and what to show when none fits.
3. Do Copy as text / Copy as Markdown use scaled amounts?
4. Does cooking mode show scaled amounts? (Probably yes - you cook
   the scaled recipe.)
5. Is `=` (locked amount) supported by our parser today?
