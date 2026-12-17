/**
 * The cooklang number grammar: what counts as a number or a range in
 * an amount or duration string. Pure string/number functions, no
 * imports - shared by BOTH runtimes (the browser scaler and the
 * shared renderer's timer-total machinery must agree on what a number
 * is, and one definition cannot drift).
 *
 * The browser's scale module (src/lib/cooklang-scale.ts) imports and
 * re-exports these, so `$lib/cooklang`'s export surface is unchanged.
 */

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
