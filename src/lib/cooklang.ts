/**
 * Browser entry point for Cooklang. The parser itself lives in
 * supabase/functions/_shared/cooklang-parse.ts (shared with the
 * recipe_save edge tool, which parses submissions to validate them);
 * this module re-exports it alongside the renderers and the authoring
 * validator so the frontend keeps one import surface.
 */

export { parseCooklang } from '$shared/cooklang-parse';
export type { Ingredient, Cookware, Timer, Step, Recipe } from '$shared/cooklang-parse';

// ---------------------------------------------------------------------------
// Renderer re-exports
// ---------------------------------------------------------------------------
// The HTML, plain-text, markdown, and TOC renderers live in the
// shared folder (`_shared/cooklang-render.ts`) so the edge function's
// recipes tool renders the same preview the browser shows. They are
// re-exported here so existing consumers that import from
// `$lib/cooklang` don't break. New consumers can import from either
// module - the parser types (Recipe, Step, etc.) stay here, the
// renderers and their option types come from `$shared/cooklang-render`.

export {
  recipeToHtml,
  cooklangToHtml,
  recipeToc,
  recipeToPlainText,
  recipeToMarkdown,
  groceryCheckboxAriaLabel,
  ingredientRowsForRecipe,
  dedupeIngredientRowsByName,
  linkifyIngredientMentions,
  markIngredientMentions,
  formatQtyUnit,
} from '$shared/cooklang-render';
export type { RecipeHtmlOptions, RecipeTocSection, RecipeTocEntry } from '$shared/cooklang-render';

// ---------------------------------------------------------------------------
// Scaling
// ---------------------------------------------------------------------------

// The read-time scaler (scaleRecipe + the shared cooklang number
// grammar it hoisted out of the renderer). Re-exported here so the
// frontend keeps one Cooklang import surface; see cooklang-scale.ts
// for the transform's contract.

export { scaleRecipe, scaleQtyText, parseCooklangNumber, splitCooklangRange } from './cooklang-scale';
export type { ScaledRecipe, ScaledIngredient, ScaledStep } from './cooklang-scale';

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

// MAX_RECIPE_COOKLANG_CHARS and MAX_RECIPE_TITLE_CHARS used to live
// here. They moved to `./recipe-limits` so the always-on recipe-save
// tool schemas can reach them without dragging the parser into
// the main chunk. Cookbook.svelte and the recipe tools now import
// directly from `./recipe-limits`.

// ---------------------------------------------------------------------------
// Authoring validation
// ---------------------------------------------------------------------------

// Authoring-mistake checks the recipe_save tool runs before writing. The
// check list and its rationale live with the code in
// supabase/functions/_shared/cooklang-validate.ts.
export { validateCooklangSource } from '$shared/cooklang-validate';
