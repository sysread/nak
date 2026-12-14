import { describe, expect, it } from 'vitest';
import {
  parseCooklang,
  parseCooklangNumber,
  scaleQtyText,
  scaleRecipe,
  splitCooklangRange,
  type Recipe,
} from '../src/lib/cooklang';
import type { Ingredient } from '../src/lib/cooklang';

function ing(overrides: Partial<Ingredient> & { name: string }): Ingredient {
  return { qty: null, unit: null, optional: false, note: null, ...overrides };
}

// Build a minimal Recipe whose flat list and step list SHARE the same
// ingredient object references - exactly how the parser lays them out
// (tokenizeLine pushes the same Ingredient objects into both views).
function recipeOf(ings: Ingredient[], servings?: string): Recipe {
  const step = {
    text: 'Mix it all.',
    ingredients: ings,
    cookware: [],
    timers: [],
    section: null,
    sectionDepth: 0,
    kind: 'instruction' as const,
  };
  return {
    metadata: servings ? { servings } : {},
    steps: [step],
    ingredients: ings,
    cookware: [],
    timers: [],
    sections: [],
  } as unknown as Recipe;
}

describe('parseCooklangNumber (the shared cooklang number grammar)', () => {
  it('reads decimals, fractions, and mixed numbers', () => {
    expect(parseCooklangNumber('30')).toBe(30);
    expect(parseCooklangNumber('1.5')).toBe(1.5);
    expect(parseCooklangNumber('1/2')).toBe(0.5);
    expect(parseCooklangNumber('1 1/2')).toBe(1.5);
    expect(parseCooklangNumber('to taste')).toBeNull();
    expect(parseCooklangNumber('1/0')).toBeNull();
  });

  it('reads vulgar-fraction glyphs, alone or after a whole number', () => {
    expect(parseCooklangNumber('\u00bd')).toBe(0.5);
    expect(parseCooklangNumber('1\u00bd')).toBe(1.5);
    expect(parseCooklangNumber('1 \u00bd')).toBe(1.5);
    expect(parseCooklangNumber('\u00be')).toBe(0.75);
    expect(parseCooklangNumber('\u2153')).toBeCloseTo(1 / 3);
    expect(parseCooklangNumber('2\u2154')).toBeCloseTo(2 + 2 / 3);
    expect(parseCooklangNumber('\u215b')).toBeCloseTo(1 / 8);
  });

  it('splits ranges on hyphen, en dash, em dash, and to', () => {
    expect(splitCooklangRange('2-3')).toEqual(['2', '3']);
    expect(splitCooklangRange('2 - 3')).toEqual(['2', '3']);
    expect(splitCooklangRange('2\u20133')).toEqual(['2', '3']);
    // Without delimiters around "to" there is no range: the boundary
    // regex needs the spaces, matching the timer reader's behavior.
    expect(splitCooklangRange('2to3')).toEqual(['2to3']);
  });
});

describe('scaleQtyText', () => {
  it('scales decimals and keeps the unit-driven number family', () => {
    // Unitless is fraction-family: exact integers render as integers,
    // off-integer results snap to fractions.
    expect(scaleQtyText('1.5', 2, null).text).toBe('3');
    expect(scaleQtyText('1.5', 0.5, null).text).toBe('3/4');
  });

  it('scales integers', () => {
    expect(scaleQtyText('2', 1.5, null).text).toBe('3');
    expect(scaleQtyText('2', 0.75, null).text).toBe('1 1/2');
  });

  it('scales fractions and snaps to cooking denominators', () => {
    expect(scaleQtyText('1/2', 2, 'cup').text).toBe('1');
    expect(scaleQtyText('3/4', 1.5, 'cup').text).toBe('1 1/8');
    expect(scaleQtyText('1/3', 1.5, 'cup').text).toBe('1/2');
    expect(scaleQtyText('2/3', 0.5, 'tsp').text).toBe('1/3');
  });

  it('scales mixed numbers', () => {
    expect(scaleQtyText('1 1/2', 2, 'cup').text).toBe('3');
    expect(scaleQtyText('1 1/2', 1, 'cup').text).toBe('1 1/2');
  });

  it('scales vulgar-fraction glyphs (including mixed with a whole)', () => {
    // The prod trigger: Firm Tack authored `@Toasted wheat germ{1½%tbsp}`.
    expect(scaleQtyText('1\u00bd', 2, 'tbsp').text).toBe('3');
    expect(scaleQtyText('1\u00bd', 1.5, 'tbsp').text).toBe('2 1/4');
    expect(scaleQtyText('1\u00bd', 0.5, 'tbsp').text).toBe('3/4');
    expect(scaleQtyText('\u00be', 2, 'cup').text).toBe('1 1/2');
    // Ranges of vulgar fractions scale each end.
    expect(scaleQtyText('\u00bd-1', 2, 'clove').text).toBe('1-2');
  });

  it('scales both ends of a range and writes a plain hyphen', () => {
    expect(scaleQtyText('2-3', 2, 'clove').text).toBe('4-6');
    expect(scaleQtyText('2 - 3', 2, 'clove').text).toBe('4-6');
  });

  it('leaves locked (=) and non-numeric amounts verbatim', () => {
    expect(scaleQtyText('=1', 2, 'tsp').text).toBe('=1');
    expect(scaleQtyText('to taste', 2, null).text).toBe('to taste');
    expect(scaleQtyText('a pinch', 2, null).text).toBe('a pinch');
    // A range with an unreadable end passes through untouched.
    expect(scaleQtyText('2-few', 2, null).text).toBe('2-few');
  });

  it('metric units render the exact decimal, never a fraction', () => {
    expect(scaleQtyText('1/2', 2, 'kg').text).toBe('1');
    expect(scaleQtyText('250', 1.5, 'g').text).toBe('375');
    // Exact means exact: 0.15 * 1.333 is 0.19995, and metric renders
    // the exact decimal without rounding.
    expect(scaleQtyText('0.15', 1.333, 'l').text).toBe('0.19995');
  });

  it('sets preciseQty exactly when the display moved off the exact value', () => {
    // 1 1/8 is exact for 3/4 at 1.5 - no badge.
    expect(scaleQtyText('3/4', 1.5, 'cup').precise).toBeUndefined();
    // 2/3 at 0.5 = 1/3 exactly - no badge.
    expect(scaleQtyText('2/3', 0.5, 'tsp').precise).toBeUndefined();
    // 1 tbsp at 1.4 = 1.4: snaps to 1 3/8 (miss 0.025 < 1/24), and the
    // snap MOVED the number, so the badge carries 1.4.
    const snapped = scaleQtyText('1', 1.4, 'tbsp');
    expect(snapped.text).toBe('1 3/8');
    expect(snapped.precise).toBe('1.4');
    // 1/3 cup at 1.3 = 0.433333: the best snap (3/8) misses by more
    // than the tolerance, so the two-decimal fallback 0.43 shows with
    // the exact value badged.
    const r = scaleQtyText('1/3', 1.3, 'cup');
    expect(r.text).toBe('0.43');
    expect(r.precise).toBe('0.433333');
  });
});

describe('scaleRecipe', () => {
  it('is the identity at scale 1', () => {
    const recipe = recipeOf([ing({ name: 'flour', qty: '200', unit: 'g' })], '4');
    const scaled = scaleRecipe(recipe, 1);
    expect(scaled).toBe(recipe);
  });

  it('scales the flat list AND the step lists consistently (shared objects)', () => {
    const recipe = recipeOf([ing({ name: 'butter', qty: '2', unit: 'tbsp' })]);
    const scaled = scaleRecipe(recipe, 2);
    const flat = scaled.ingredients[0]!;
    const stepIng = scaled.steps.at(-1)!.ingredients[0]!;
    expect(flat.qty).toBe('4');
    // The flat list and the step list carry the SAME scaled object -
    // the parser shares references and the transform preserves them.
    expect(flat).toBe(stepIng);
  });

  it('scales servings when numeric, including ranges', () => {
    const recipe = recipeOf([ing({ name: 'flour' })], '4');
    expect(scaleRecipe(recipe, 1.5).metadata.servings).toBe('6');
    const ranged = recipeOf([ing({ name: 'flour' })], '2-3');
    expect(scaleRecipe(ranged, 2).metadata.servings).toBe('4-6');
    const unparseable = recipeOf([ing({ name: 'flour' })], 'a loaf');
    expect(scaleRecipe(unparseable, 2).metadata.servings).toBe('a loaf');
  });

  it('never touches timers, cookware, or step prose', () => {
    const r = parseCooklang(
      '>> servings: 4\n\nMelt @butter{2%tbsp} in a #pot and bake ~{25%minutes} for @salt{=1%tsp} worth.'
    );
    const scaled = scaleRecipe(r, 2);
    expect(scaled.timers[0]!.duration).toBe('25');
    expect(scaled.steps.at(-1)!.text).toBe(r.steps.at(-1)!.text);
    expect(scaled.cookware).toEqual(r.cookware);
  });

  it('scales the flat ingredients and locked/unscalable pass through', () => {
    const recipe = recipeOf([
      ing({ name: 'flour', qty: '250', unit: 'g' }),
      ing({ name: 'salt', qty: '=1', unit: 'tsp' }),
      ing({ name: 'pepper', qty: 'to taste' }),
    ]);
    const scaled = scaleRecipe(recipe, 2);
    expect(scaled.ingredients.map((i) => i.qty)).toEqual(['500', '=1', 'to taste']);
    expect(scaled.ingredients.every((i) => i.preciseQty === undefined)).toBe(true);
  });

  it('carries preciseQty through to the scaled ingredient', () => {
    const recipe = recipeOf([ing({ name: 'cream', qty: '1/3', unit: 'cup' })]);
    const scaled = scaleRecipe(recipe, 1.3);
    expect(scaled.ingredients[0]!.qty).toBe('0.43');
    expect(scaled.ingredients[0]!.preciseQty).toBe('0.433333');
  });

  it('scales a parsed vulgar-fraction ingredient (prod Firm Tack shape)', () => {
    // The exact prod source: `@Toasted wheat germ{1½%tbsp}` with the
    // Unicode glyph. The whole pipeline - parse, scale, both views -
    // must move the amount.
    const recipe = parseCooklang('@Toasted wheat germ{1\u00bd%tbsp}');
    expect(recipe.ingredients[0]!.qty).toBe('1\u00bd');
    const scaled = scaleRecipe(recipe, 2);
    expect(scaled.ingredients[0]!.qty).toBe('3');
    expect(scaleRecipe(recipe, 1.5).ingredients[0]!.qty).toBe('2 1/4');
    // Authored source is untouched by the scaled view.
    expect(recipe.ingredients[0]!.qty).toBe('1\u00bd');
  });

  it('singularizes the unit on sub-1 scaled amounts (display only)', () => {
    const recipe = recipeOf([ing({ name: 'rice', qty: '1 1/2', unit: 'cups' })]);
    const scaled = scaleRecipe(recipe, 0.5);
    expect(scaled.ingredients[0]!.qty).toBe('3/4');
    expect(scaled.ingredients[0]!.unit).toBe('cup');
    // Authored text is never rewritten: the unscaled parse keeps its
    // unit, and scale-1 identity returns the recipe untouched.
    expect(recipe.ingredients[0]!.unit).toBe('cups');
    // Short units like oz are guarded; sub-1 metric amounts stay
    // decimal-form ("0.5 grams" is correct as written).
    const oz = recipeOf([ing({ name: 'cheese', qty: '4', unit: 'oz' })]);
    expect(scaleRecipe(oz, 0.25).ingredients[0]!.unit).toBe('oz');
    const metric = recipeOf([ing({ name: 'flour', qty: '300', unit: 'grams' })]);
    expect(scaleRecipe(metric, 0.5).ingredients[0]!.unit).toBe('grams');
  });
});
