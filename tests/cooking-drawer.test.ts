/**
 * Unit coverage for the cooking-drawer state rune and the pure
 * drawer-row builder behind the recipe-ingredients drawer. The rune
 * owns the open/selection lifecycle the highlight depends on (open
 * sets it, EVERY close wipes it); the builder projects a parsed
 * (optionally scaled) recipe into the static display rows.
 *
 * The rune is a module-level singleton, so every test starts from a
 * closed drawer to stay order-independent.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { cookingDrawer } from '../src/lib/cooking-drawer.svelte';
import { parseCooklang } from '../src/lib/cooklang';
import { scaleRecipe } from '../src/lib/cooklang-scale';
import {
  ingredientDrawerRows,
  setDrawerRowUsed,
  usedKeysForName,
} from '../src/lib/ui/cooking-drawer';

describe('cookingDrawer rune — selection lifecycle', () => {
  beforeEach(() => cookingDrawer.close());

  it('starts closed with no selection', () => {
    expect(cookingDrawer.state.open).toBe(false);
    expect(cookingDrawer.state.selectedName).toBe(null);
  });

  it('open(name) opens with the selection set', () => {
    cookingDrawer.open('salt');
    expect(cookingDrawer.state.open).toBe(true);
    expect(cookingDrawer.state.selectedName).toBe('salt');
  });

  it('open() without a name clears any prior selection (button path)', () => {
    cookingDrawer.open('salt');
    cookingDrawer.open();
    expect(cookingDrawer.state.open).toBe(true);
    expect(cookingDrawer.state.selectedName).toBe(null);
  });

  it('open(name) again moves the single highlight', () => {
    cookingDrawer.open('salt');
    cookingDrawer.open('pepper');
    expect(cookingDrawer.state.selectedName).toBe('pepper');
  });

  it('close wipes the selection (open-highlights, close-wipes)', () => {
    cookingDrawer.open('salt');
    cookingDrawer.close();
    expect(cookingDrawer.state.open).toBe(false);
    expect(cookingDrawer.state.selectedName).toBe(null);
  });

  it('close on an already-closed drawer is a no-op wipe', () => {
    cookingDrawer.close();
    expect(cookingDrawer.state.open).toBe(false);
    expect(cookingDrawer.state.selectedName).toBe(null);
  });

  it('toggle opens unhighlighted from closed, and closes from open', () => {
    cookingDrawer.toggle();
    expect(cookingDrawer.state.open).toBe(true);
    expect(cookingDrawer.state.selectedName).toBe(null);
    cookingDrawer.toggle();
    expect(cookingDrawer.state.open).toBe(false);
    expect(cookingDrawer.state.selectedName).toBe(null);
  });

  it('selection survives while the drawer stays open', () => {
    cookingDrawer.open('salt');
    expect(cookingDrawer.state.selectedName).toBe('salt');
    expect(cookingDrawer.state.open).toBe(true);
  });
});

describe('ingredientDrawerRows', () => {
  it('maps render-order rows to display descriptors', () => {
    const recipe = parseCooklang('@salt{1%tsp}\n@pepper{2%tsp}');
    expect(ingredientDrawerRows(recipe, null)).toEqual([
      { name: 'salt', qty: '1 tsp', approx: null, optional: false, note: null, selected: false, used: null },
      { name: 'pepper', qty: '2 tsp', approx: null, optional: false, note: null, selected: false, used: null },
    ]);
  });

  it('carries the optional flag and note line', () => {
    const recipe = parseCooklang('@?cilantro{2%tbsp} or parsley');
    expect(ingredientDrawerRows(recipe, null)).toEqual([
      {
        name: 'cilantro',
        qty: '2 tbsp',
        approx: null,
        optional: true,
        note: 'or parsley',
        selected: false,
        used: null,
      },
    ]);
  });

  it('marks the selected row by lowercased name, case-insensitively', () => {
    const recipe = parseCooklang('@Salt{1%tsp}\n@pepper{2%tsp}');
    const rows = ingredientDrawerRows(recipe, 'salt');
    expect(rows[0]!.selected).toBe(true);
    expect(rows[1]!.selected).toBe(false);
    // No match selected: everything stays unhighlighted.
    const none = ingredientDrawerRows(recipe, 'cumin');
    expect(none.every((r) => !r.selected)).toBe(true);
  });

  it('reads scaled amounts (and the approx flag) from a scaled recipe', () => {
    const recipe = parseCooklang('>> servings: 2\n\nSimmer @rice{1 1/2%cups}.');
    const scaled = scaleRecipe(recipe, 2);
    const rows = ingredientDrawerRows(scaled, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('rice');
    expect(rows[0]!.qty).toBe('3 cups');
  });

  it('dedupes sectioned recipes by lowercased name, first row wins', () => {
    const recipe = parseCooklang(
      ['@Salt{1%tsp}', '', '== Soup ==', '@salt{2%tsp}', '', 'Stir.'].join('\n')
    );
    const rows = ingredientDrawerRows(recipe, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.qty).toBe('1 tsp');
  });

  it('returns an empty list for a recipe with no ingredients (empty state)', () => {
    const recipe = parseCooklang('Boil the water.');
    expect(ingredientDrawerRows(recipe, null)).toEqual([]);
  });
});

describe('ingredientDrawerRows — cooking-mode used mirror', () => {
  it('used stays null when no used-set is passed (normal mode shape)', () => {
    const recipe = parseCooklang('@salt{1%tsp}');
    expect(ingredientDrawerRows(recipe, null, null)[0]!.used).toBe(null);
    expect(ingredientDrawerRows(recipe, null)[0]!.used).toBe(null);
  });

  it('mirrors a single render row: used when its key is in the set', () => {
    const recipe = parseCooklang('@salt{1%tsp}\n@pepper{2%tsp}');
    const rows = ingredientDrawerRows(recipe, null, new Set(['0:salt']));
    expect(rows[0]!.used).toBe(true);
    expect(rows[1]!.used).toBe(false);
  });

  it('matches names case-insensitively', () => {
    const recipe = parseCooklang('@Sea Salt{1%tsp}');
    const rows = ingredientDrawerRows(recipe, null, new Set(['0:sea salt']));
    expect(rows[0]!.used).toBe(true);
  });

  it('aggregates sectioned twins: used only when EVERY twin is used', () => {
    const recipe = parseCooklang(
      ['@butter{2%tbsp}', '', '== Sauce ==', '@butter{1%tsp}', '', 'Melt.'].join('\n')
    );
    const one = ingredientDrawerRows(recipe, null, new Set(['0:butter']));
    expect(one).toHaveLength(1);
    expect(one[0]!.used).toBe(false);
    const both = ingredientDrawerRows(recipe, null, new Set(['0:butter', '1:butter']));
    expect(both[0]!.used).toBe(true);
  });
});

describe('usedKeysForName', () => {
  it('lists every render-row key sharing the normalized name', () => {
    const recipe = parseCooklang(
      ['@butter{2%tbsp}', '', '== Sauce ==', '@butter{1%tsp}', '', 'Melt.'].join('\n')
    );
    expect(usedKeysForName(recipe, 'butter')).toEqual(['0:butter', '1:butter']);
    expect(usedKeysForName(recipe, 'BUTTER')).toEqual(['0:butter', '1:butter']);
  });

  it('returns an empty list for a name the recipe does not carry', () => {
    const recipe = parseCooklang('@salt{1%tsp}');
    expect(usedKeysForName(recipe, 'cumin')).toEqual([]);
    expect(usedKeysForName(recipe, '')).toEqual([]);
  });
});

describe('setDrawerRowUsed', () => {
  const recipe = parseCooklang(
    ['@butter{2%tbsp}', '@salt{1%tsp}', '', '== Sauce ==', '@butter{1%tsp}', '', 'Melt.'].join('\n')
  );

  it('checking returns every not-yet-used key for the name', () => {
    expect(setDrawerRowUsed(recipe, new Set(), 'butter', true)).toEqual([
      '0:butter',
      '2:butter',
    ]);
  });

  it('checking skips keys already used (tap is a toggle - re-tapping would unmark)', () => {
    expect(setDrawerRowUsed(recipe, new Set(['0:butter']), 'butter', true)).toEqual([
      '2:butter',
    ]);
    expect(setDrawerRowUsed(recipe, new Set(['0:butter', '2:butter']), 'butter', true)).toEqual(
      []
    );
  });

  it('unchecking returns every used key for the name', () => {
    expect(
      setDrawerRowUsed(recipe, new Set(['0:butter', '2:butter']), 'butter', false)
    ).toEqual(['0:butter', '2:butter']);
  });

  it('never touches keys belonging to other ingredients', () => {
    // butter used, salt not: checking salt flips only salt's key.
    const next = setDrawerRowUsed(recipe, new Set(['0:butter']), 'salt', true);
    expect(next).toEqual(['1:salt']);
  });
});
