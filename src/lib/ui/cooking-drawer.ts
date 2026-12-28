/**
 * Pure row descriptors for the cooking-aid drawer (the recipe-
 * ingredients "map legend"): the display-only rows the
 * `<IngredientsDrawer />` renders, projected from the same scaled
 * recipe the detail pane shows, so the Recipe scale combobox moves
 * the drawer's amounts in lockstep and the highlight maps to the
 * row the long-pressed mention names.
 *
 * The drawer is display-only in NORMAL mode (no checkboxes, no
 * strikethrough, nothing tappable) - it never writes anything there.
 * While a cooking session is active the host passes the session's
 * used-mark set and each row grows a checkbox that MIRRORS the same
 * used-state the recipe render's checkboxes drive: the drawer is a
 * second control over one truth, never a second truth (the
 * recipe-checkbox-consistency two-sources bug class is the
 * cautionary tale). Rows dedupe by lowercased name via the shared
 * renderer primitive, which is the same list the mention linkify
 * matches against - a linkified name always has a row to highlight,
 * by construction.
 */

import {
  dedupeIngredientRowsByName,
  formatQtyUnit,
  ingredientRowsForRecipe,
  type Recipe,
  type ScaledIngredient,
} from '$lib/cooklang';
import { normalizeGroceryName } from '$lib/ui/grocery-list';
import { usedIngredientKey } from '$lib/ui/active-sessions';

export interface IngredientDrawerRow {
  name: string;
  /** Formatted amount as written ("1 tsp", "200 g"); null when the
   *  ingredient carried no amount. */
  qty: string | null;
  /**
   * The exact scaled amount text ("1.95 cups") when the displayed
   * value moved off exact (the precision badge's data), null
   * otherwise. Mirrors the renderer's approx-title rule.
   */
  approx: string | null;
  optional: boolean;
  note: string | null;
  /** True when this row carries the drawer's single highlight. */
  selected: boolean;
  /**
   * Cooking-mode used state: true when EVERY render row sharing this
   * row's normalized name is marked used in the session, false when
   * any is not. Null when no used-set was supplied - normal mode,
   * where the drawer renders no checkbox at all. The drawer never
   * WRITES this state; it mirrors the same `usedRows` set the recipe
   * render's checkboxes drive (two controls, one truth).
   */
  used: boolean | null;
}

/**
 * Build the drawer's rows in render order from a parsed (optionally
 * scaled) recipe. Selection compares lowercased names, matching the
 * dedupe: the rune's selectedName may arrive in any casing (it comes
 * from `data-ing`, which carries the canonical row name, but the
 * comparison is case-insensitive by contract).
 *
 * `usedRows` (a set of `usedIngredientKey` strings, the cooking
 * session's used marks) is optional: pass it while a cooking session
 * is active and each row carries its aggregate used state; omit it in
 * normal mode and `used` is null (no checkbox in the drawer).
 */
export function ingredientDrawerRows(
  recipe: Recipe,
  selectedName: string | null,
  usedRows?: ReadonlySet<string> | null
): IngredientDrawerRow[] {
  const selected = selectedName !== null ? selectedName.toLowerCase() : null;
  const used = usedRows ?? null;
  return dedupeIngredientRowsByName(recipe).map((ing) => {
    const preciseQty = (ing as ScaledIngredient).preciseQty;
    let rowUsed: boolean | null = null;
    if (used) {
      const keys = usedKeysForName(recipe, ing.name);
      rowUsed = keys.length > 0 && keys.every((k) => used.has(k));
    }
    return {
      name: ing.name,
      qty: formatQtyUnit(ing.qty, ing.unit) || null,
      approx: preciseQty ? (ing.unit ? `${preciseQty} ${ing.unit}` : preciseQty) : null,
      optional: ing.optional,
      note: ing.note,
      selected: selected !== null && ing.name.toLowerCase() === selected,
      used: rowUsed,
    };
  });
}

/**
 * The render-row used-keys matching one drawer row's name: every
 * `data-row` ordinal in the render whose ingredient normalizes to the
 * same name, as `usedIngredientKey(row, name)` strings. The drawer
 * dedupes by NAME while the render's used-marks key by ROW ordinal,
 * so this is the join between the two surfaces; the ordinals come
 * from `ingredientRowsForRecipe` on the same (optionally scaled)
 * recipe the render itself shows, so they match `data-row` by
 * construction.
 */
export function usedKeysForName(recipe: Recipe, name: string): string[] {
  const norm = normalizeGroceryName(name);
  if (!norm) return [];
  return ingredientRowsForRecipe(recipe)
    .map((ing, row) => ({ ing, row }))
    .filter(({ ing }) => normalizeGroceryName(ing.name) === norm)
    .map(({ row }) => usedIngredientKey(row, norm));
}

/**
 * Which used-keys a drawer-row toggle must flip to land `checked`:
 * every render-row key matching `name` whose current state differs
 * from the target. The caller feeds each returned key through the
 * same `usedMarkSync.tap` path the render's checkbox uses - and tap
 * is a TOGGLE, so keys already in the target state are deliberately
 * excluded (re-tapping them would flip them back).
 */
export function setDrawerRowUsed(
  recipe: Recipe,
  usedRows: ReadonlySet<string>,
  name: string,
  checked: boolean
): string[] {
  return usedKeysForName(recipe, name).filter((k) => usedRows.has(k) !== checked);
}
