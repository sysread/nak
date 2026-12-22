/**
 * Singleton state for the cooking-aid drawer: the recipe-ingredients
 * "map legend" (static display rows) that slides in from the right
 * edge while a recipe detail is open on mobile. Two openers - the
 * top-bar button (no selection) and a long-press on an ingredient
 * mention inside the step text (that ingredient pre-selected) - and
 * one close path, which always wipes the selection: the highlight is
 * a "where was I" aid that only means something while the drawer is
 * open.
 *
 * Wired via `<IngredientsDrawer />` mounted by Cookbook.svelte, which
 * renders from this rune's state; the top-bar button in Chat.svelte
 * toggles it. Same rune-singleton pattern as
 * `extractedTextDrawer.svelte.ts` - the drawer is modal-adjacent
 * (one open at a time is the sensible UX) and lives outside the
 * pane's rendering tree.
 */

interface CookingDrawerState {
  /** When true the drawer is open. */
  open: boolean;
  /**
   * Lowercase-independent row name of the highlighted ingredient, or
   * null for an unhighlighted open. Rows compare against this
   * case-insensitively (see `ingredientDrawerRows`).
   */
  selectedName: string | null;
}

function createCookingDrawer() {
  const state = $state<CookingDrawerState>({ open: false, selectedName: null });

  return {
    get state(): CookingDrawerState {
      return state;
    },
    /**
     * Open the drawer, optionally highlighting an ingredient row.
     * Without a name (the button path) any prior selection is
     * cleared so the drawer opens unhighlighted.
     */
    open(name?: string | null): void {
      state.selectedName = name ?? null;
      state.open = true;
    },
    /** Close the drawer. Every close path wipes the selection. */
    close(): void {
      state.open = false;
      state.selectedName = null;
    },
    /** Top-bar button flip: open unhighlighted, or close. */
    toggle(): void {
      if (state.open) this.close();
      else this.open();
    },
  };
}

export const cookingDrawer = createCookingDrawer();
