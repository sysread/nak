/**
 * Pure row descriptors for the cooking-aid drawer (the recipe-
 * ingredients "map legend"): the display-only rows the
 * `<IngredientsDrawer />` renders, projected from the same scaled
 * recipe the detail pane shows, so the Recipe scale combobox moves
 * the drawer's amounts in lockstep and the highlight maps to the
 * row the long-pressed mention names.
 *
 * The drawer is a read-only legend (no checkboxes, no strikethrough,
 * nothing tappable) - it never writes anything; the grocery checkbox
 * bridge stays the sole writer for buyable state. Rows dedupe by
 * lowercased name via the shared renderer primitive, which is the
 * same list the mention linkify matches against - a linkified name
 * always has a row to highlight, by construction.
 */

import {
  dedupeIngredientRowsByName,
  formatQtyUnit,
  type Recipe,
  type ScaledIngredient,
} from '$lib/cooklang';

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
}

/**
 * Build the drawer's rows in render order from a parsed (optionally
 * scaled) recipe. Selection compares lowercased names, matching the
 * dedupe: the rune's selectedName may arrive in any casing (it comes
 * from `data-ing`, which carries the canonical row name, but the
 * comparison is case-insensitive by contract).
 */
export function ingredientDrawerRows(
  recipe: Recipe,
  selectedName: string | null
): IngredientDrawerRow[] {
  const selected = selectedName !== null ? selectedName.toLowerCase() : null;
  return dedupeIngredientRowsByName(recipe).map((ing) => {
    const preciseQty = (ing as ScaledIngredient).preciseQty;
    return {
      name: ing.name,
      qty: formatQtyUnit(ing.qty, ing.unit) || null,
      approx: preciseQty ? (ing.unit ? `${preciseQty} ${ing.unit}` : preciseQty) : null,
      optional: ing.optional,
      note: ing.note,
      selected: selected !== null && ing.name.toLowerCase() === selected,
    };
  });
}
