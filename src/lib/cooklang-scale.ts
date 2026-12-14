/**
 * Recipe scaling: one pure transform from a parsed Cooklang recipe to
 * a scaled view of it, applied once after parse so every surface
 * (detail render, cooking mode, the grocery checkbox bridge, the copy
 * exports) reads the same scaled amounts.
 *
 * Amounts live ONLY in the ingredient lists - the parser replaces
 * `@name{qty%unit}` tokens in step text with the bare name (see
 * _shared/cooklang-parse.ts tokenizeLine), so scaling the ingredient
 * objects scales everything the cook sees without touching prose.
 * Timers are deliberately NOT scaled here: timer durations carry
 * their display amounts in step prose and the Timers block, and
 * doubling a recipe does not double the bake time. That is also why
 * scaling must never live inside cooklang-render's formatQtyUnit -
 * that helper renders timer durations too.
 *
 * The scaled types are browser-local extensions of the parser types;
 * the shared parser file in the Deno island is untouched, so the edge
 * function cannot see or set `preciseQty`.
 */

import type { Ingredient, Recipe, Step } from '$shared/cooklang-parse';

export interface ScaledIngredient extends Ingredient {
  /**
   * The exact scaled amount as a decimal string, present ONLY when
   * the displayed value differs from the exact one - a fraction snap
   * moved it, or a non-snappable fraction-form amount was rounded to
   * two decimals. The renderer turns this into the precision badge
   * (title tooltip / long-press dialog); absent means the displayed
   * amount IS exact (metric amounts, unscaled text, unrounded
   * decimals) and no badge renders.
   */
  preciseQty?: string;
}

export type ScaledStep = Omit<Step, 'ingredients'> & {
  ingredients: ScaledIngredient[];
};

export type ScaledRecipe = Omit<Recipe, 'ingredients' | 'steps'> & {
  ingredients: ScaledIngredient[];
  steps: ScaledStep[];
};

/**
 * Units rendered as exact decimals (no fraction, no badge). The set
 * is closed and lowercase-matched after trim; anything else -
 * imperial (cup, tbsp, oz, lb...), count units (can, pack, clove...),
 * or no unit at all - uses the input form's number family with
 * fraction snapping for fraction-form inputs.
 */
const METRIC_UNITS = new Set(['g', 'kg', 'mg', 'ml', 'l', 'cl', 'dl']);

/**
 * Denominators a snapped fraction may use, in preference order:
 * smallest denominator wins on ties so `1/2` never renders as `4/8`.
 * These are the cooking-friendly divisions (the tsp->tbsp ladder is
 * thirds; cups split in halves/quarters/eighths).
 */
const SNAP_DENOMINATORS = [2, 3, 4, 8] as const;

/**
 * Absolute tolerance for accepting a snap: the largest miss the cook
 * is allowed not to see. 1/24 sits between neighboring snap targets,
 * generous enough that ordinary multipliers land on a fraction - and
 * every accepted snap that MOVED the number carries preciseQty, so
 * the approximation is always one hover or tap away. A miss past the
 * tolerance renders as a two-decimal decimal (badged with the exact
 * value) instead of a lying fraction.
 */
const SNAP_TOLERANCE = 1 / 24;

/**
 * Unicode vulgar-fraction glyphs a recipe author (or the model
 * writing the recipe) may emit where ASCII expects `n/d`, e.g.
 * `1½ tbsp`. Keyed by glyph; values are [numerator, denominator].
 */
const VULGAR_FRACTIONS: Record<string, [number, number]> = {
  '\u00bd': [1, 2],
  '\u00bc': [1, 4],
  '\u00be': [3, 4],
  '\u2150': [1, 7],
  '\u2151': [1, 9],
  '\u2152': [1, 10],
  '\u2153': [1, 3],
  '\u2154': [2, 3],
  '\u2155': [1, 5],
  '\u2156': [2, 5],
  '\u2157': [3, 5],
  '\u2158': [4, 5],
  '\u2159': [1, 6],
  '\u215a': [5, 6],
  '\u215b': [1, 8],
  '\u215c': [3, 8],
  '\u215d': [5, 8],
  '\u215e': [7, 8],
};

/**
 * Parse one cooklang number as written: `30`, `1.5`, `1/2`, a mixed
 * number `1 1/2`, or any of those with a Unicode vulgar-fraction
 * glyph standing in for the slash form. Null for anything else.
 * Hoisted here from cooklang-render (which imports it back for timer
 * totals) so "what is a cooklang number" has exactly one definition.
 */
export function parseCooklangNumber(s: string): number | null {
  const t = s.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const frac = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/.exec(t);
  if (frac && Number(frac[3]) !== 0) {
    return Number(frac[1] ?? 0) + Number(frac[2]) / Number(frac[3]);
  }
  const vulgar = /^(?:(\d+)\s*)?([\u00bc-\u00be\u2150-\u215e])$/.exec(t);
  if (vulgar) {
    const [num, den] = VULGAR_FRACTIONS[vulgar[2]!]!;
    return Number(vulgar[1] ?? 0) + num / den;
  }
  return null;
}

/**
 * Split a quantity text on the range delimiter: hyphen, en dash, em
 * dash, or the word "to". Shared with the timer span reader so `2-3`
 * tokenizes identically everywhere. More than two parts means the
 * text is not a range the caller can trust.
 */
export function splitCooklangRange(s: string): string[] {
  return s.split(/\s*(?:-|\u2013|\u2014|\bto\b)\s*/);
}

/** The smallest noise a float may carry before it counts as real. */
function noiseTrim(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

/** A decimal string with no trailing zeros and no float noise. */
function decimalString(v: number): string {
  return String(noiseTrim(v));
}

function isMetric(unit: string | null): boolean {
  return unit !== null && METRIC_UNITS.has(unit.trim().toLowerCase());
}

/** gcd for reducing snapped fractions (a=denominator, b=numerator). */
function gcd(a: number, b: number): number {
  while (b !== 0) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a;
}

/**
 * Format an exact scaled value for a fraction-form amount: snap to
 * the cooking denominators when the miss is within tolerance, else
 * fall back to a two-decimal decimal string. Returns the displayed
 * text plus the precise text when the display moved off the exact
 * value (the badge's data).
 */
function formatFractionForm(exact: number): { text: string; precise?: string } {
  let best: { den: number; num: number; error: number } | null = null;
  for (const den of SNAP_DENOMINATORS) {
    const num = Math.round(exact * den);
    const error = Math.abs(exact - num / den);
    if (best === null || error < best.error) best = { den, num, error };
  }
  if (best && best.error <= SNAP_TOLERANCE) {
    const value = best.num / best.den;
    const whole = Math.floor(value);
    const fracNum = best.num - whole * best.den;
    // A snapped value that lands exactly on the input reads as its
    // integer or reduced fraction; precise is only set when the snap
    // moved the number.
    let text: string;
    if (fracNum === 0) {
      text = String(whole);
    } else {
      const g = gcd(best.den, fracNum);
      const frac = `${fracNum / g}/${best.den / g}`;
      text = whole > 0 ? `${whole} ${frac}` : frac;
    }
    return Math.abs(value - exact) < 1e-6
      ? { text }
      : { text, precise: decimalString(exact) };
  }
  // No clean snap: two decimals, badge carrying the exact value.
  const rounded = Math.round(exact * 100) / 100;
  const text = decimalString(rounded);
  return Math.abs(rounded - exact) < 1e-6
    ? { text }
    : { text, precise: decimalString(exact) };
}

/**
 * Scale one quantity text. Returns the display text unchanged for
 * anything unscalable (locked `=amount`, non-numeric text) and the
 * precise value when the display moved off exact. Range text scales
 * each end and re-joins with a plain hyphen (the spec's write-back
 * form).
 */
export function scaleQtyText(
  qty: string,
  scale: number,
  unit: string | null
): { text: string; precise?: string; exact: number } {
  const t = qty.trim();
  if (t.startsWith('=')) return { text: qty, exact: Number.NaN };
  const parts = splitCooklangRange(t);
  if (parts.length > 2) return { text: qty, exact: Number.NaN };
  const metric = isMetric(unit);
  const out: string[] = [];
  let precise: string | undefined;
  let lastExact = Number.NaN;
  for (const part of parts) {
    const value = parseCooklangNumber(part);
    if (value === null) return { text: qty, exact: Number.NaN };
    const exact = noiseTrim(value * scale);
    lastExact = exact;
    // The UNIT decides the number family (the plan's rule): metric
    // renders the exact decimal; everything else - imperial, count
    // units, and unitless counts alike - snaps to cooking fractions
    // regardless of how the input was written, so `1.5 cup` at 1.333
    // reads as "2 cups" and `2 eggs` at 1.5 stays "3".
    let text: string;
    let partPrecise: string | undefined;
    if (metric) {
      text = decimalString(exact);
    } else {
      const f = formatFractionForm(exact);
      text = f.text;
      partPrecise = f.precise;
    }
    out.push(text);
    if (partPrecise !== undefined) {
      precise = precise === undefined ? partPrecise : `${precise}-${partPrecise}`;
    }
  }
  const text = parts.length === 2 ? out.join('-') : out[0]!;
  return precise === undefined
    ? { text, exact: lastExact }
    : { text, precise, exact: lastExact };
}

/**
 * Singularize a unit for a sub-1 amount: `3/4 cups` reads wrong;
 * `3/4 cup` is what a cookbook prints. Heuristic, not a dictionary:
 * strip a trailing `s` on non-metric displays when the amount is
 * below one (guarded against "oz"-style units and "ss" endings).
 * Only ever applied to the SCALED display - authored text is never
 * rewritten.
 */
export function singularizeUnit(unit: string | null, exact: number): string | null {
  if (!unit || exact >= 1) return unit;
  const t = unit.trim();
  if (t.length > 2 && t.endsWith('s') && !t.endsWith('ss')) {
    return t.slice(0, -1);
  }
  return unit;
}

/**
 * Scale the servings metadata value when it parses as a number
 * (single or range); any other servings text passes through.
 */
function scaleServings(value: string, scale: number): string {
  const parts = splitCooklangRange(value.trim());
  if (parts.length > 2) return value;
  const out: string[] = [];
  for (const part of parts) {
    const n = parseCooklangNumber(part);
    if (n === null) return value;
    // Servings are count-like: fraction form when the math lands
    // off an integer ("3 at 1.5x = 4 1/2").
    out.push(formatFractionForm(noiseTrim(n * scale)).text);
  }
  return parts.length === 2 ? out.join('-') : out[0]!;
}

/**
 * Scale a parsed recipe. `scale === 1` returns the recipe as-is (the
 * unscaled shape satisfies ScaledRecipe structurally) - a no-op that
 * also guarantees an untouched recipe never grows badge data.
 *
 * Ingredient objects are shared between `recipe.ingredients` and the
 * steps' lists (the parser pushes the same references), so the walk
 * scales each distinct object ONCE through an identity map and both
 * views stay consistent.
 */
export function scaleRecipe(recipe: Recipe, scale: number): ScaledRecipe {
  if (scale === 1) return recipe;
  const scaled = new WeakMap<Ingredient, ScaledIngredient>();
  const scaleOne = (ing: Ingredient): ScaledIngredient => {
    const hit = scaled.get(ing);
    if (hit) return hit;
    let next: ScaledIngredient;
    if (ing.qty === null) {
      next = { ...ing };
    } else {
      const r = scaleQtyText(ing.qty, scale, ing.unit);
      // Sub-1 amounts read with a singular unit on the scaled display
      // only ("3/4 cup", never rewriting the authored source).
      const unit = singularizeUnit(ing.unit, r.exact);
      next = r.precise === undefined
        ? { ...ing, qty: r.text, unit }
        : { ...ing, qty: r.text, unit, preciseQty: r.precise };
    }
    scaled.set(ing, next);
    return next;
  };
  const steps: ScaledStep[] = recipe.steps.map((step) => ({
    ...step,
    ingredients: step.ingredients.map(scaleOne),
  }));
  const metadata = { ...recipe.metadata };
  if (metadata.servings !== undefined) {
    metadata.servings = scaleServings(metadata.servings, scale);
  }
  return { ...recipe, ingredients: recipe.ingredients.map(scaleOne), steps, metadata };
}
