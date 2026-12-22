/**
 * Unit coverage for the ingredient-mention linkify pass (the opt-in
 * `ingredientMentions` option on recipeToHtml and the pure matcher
 * behind it). The linkify pass is what makes ingredient mentions in
 * step prose long-pressable for the cooking-aid drawer, so these
 * tests pin the matching rules the drawer's highlight depends on:
 * whole-word only, longest name first, plural tolerance, and the
 * pinned non-matches (emphasis straddles, word-internal collisions).
 *
 * The matcher runs on renderer OUTPUT (esc() + renderInlineEmphasis()
 * already applied), so several cases below write the escaped form
 * directly: an apostrophe is `&#39;` and `&` in a name is `&amp;`.
 */
import { describe, it, expect } from 'vitest';
import {
  parseCooklang,
  recipeToHtml,
  linkifyIngredientMentions,
  dedupeIngredientRowsByName,
} from '../src/lib/cooklang';

/** The exact span the matcher wraps around a match. */
function spanFor(dataIng: string, text: string): string {
  return `<span class="cook-ing-mention" data-ing="${dataIng}">${text}</span>`;
}

describe('linkifyIngredientMentions — matching rules', () => {
  it('wraps a whole-word match, preserving the prose casing', () => {
    const out = linkifyIngredientMentions('Season with Salt and pepper.', ['salt']);
    expect(out).toBe(`Season with ${spanFor('salt', 'Salt')} and pepper.`);
  });

  it('matches case-insensitively in either case', () => {
    expect(linkifyIngredientMentions('the SALT settles', ['salt'])).toBe(
      `the ${spanFor('salt', 'SALT')} settles`
    );
  });

  it('data-ing carries the canonical row name, not the prose casing', () => {
    const out = linkifyIngredientMentions('Add salt.', ['Black Pepper']);
    // No match here; use a real match below instead.
    expect(out).not.toContain('data-ing');
    const matched = linkifyIngredientMentions('Add black pepper.', ['Black Pepper']);
    expect(matched).toBe(`Add ${spanFor('Black Pepper', 'black pepper')}.`);
  });

  it('tolerates a plural s / es on the final word', () => {
    expect(linkifyIngredientMentions('Whisk the eggs.', ['egg'])).toBe(
      `Whisk the ${spanFor('egg', 'eggs')}.`
    );
    expect(linkifyIngredientMentions('Crush the tomatoes.', ['tomato'])).toBe(
      `Crush the ${spanFor('tomato', 'tomatoes')}.`
    );
  });

  it('matches the plural form of a multi-word name on the final word only', () => {
    expect(linkifyIngredientMentions('Toss the black peppers.', ['black pepper'])).toBe(
      `Toss the ${spanFor('black pepper', 'black peppers')}.`
    );
  });

  it('never matches inside a longer word (salt vs salting)', () => {
    expect(linkifyIngredientMentions('Keep salting the pot.', ['salt'])).toBe(
      'Keep salting the pot.'
    );
    expect(linkifyIngredientMentions('Add salted butter.', ['salt'])).toBe(
      'Add salted butter.'
    );
  });

  it('never matches a bare word fragment (assassin vs ass)', () => {
    expect(linkifyIngredientMentions('The assassin ant walked.', ['ass'])).toBe(
      'The assassin ant walked.'
    );
  });

  it('picks the longest name at overlapping positions', () => {
    const out = linkifyIngredientMentions('Stir in tomato paste.', ['tomato', 'tomato paste']);
    expect(out).toBe(`Stir in ${spanFor('tomato paste', 'tomato paste')}.`);
  });

  it('still matches the shorter name when the long one is absent', () => {
    const out = linkifyIngredientMentions('Peel one tomato.', ['tomato', 'tomato paste']);
    expect(out).toBe(`Peel one ${spanFor('tomato', 'tomato')}.`);
  });

  it('matches multi-word names across the joined prose', () => {
    const out = linkifyIngredientMentions('Season with black pepper well.', ['black pepper']);
    expect(out).toBe(`Season with ${spanFor('black pepper', 'black pepper')} well.`);
  });

  it('matches names containing HTML-escaped characters', () => {
    const out = linkifyIngredientMentions('Add peas &amp; carrots.', ['peas & carrots']);
    expect(out).toBe(`Add ${spanFor('peas &amp; carrots', 'peas &amp; carrots')}.`);
  });

  it("matches a possessive with the 's left outside the span", () => {
    // esc() renders the apostrophe as &#39;, so the escaped text is
    // what the matcher sees.
    const out = linkifyIngredientMentions('the sauce&#39;s flavor', ['sauce']);
    expect(out).toBe(`the ${spanFor('sauce', 'sauce')}&#39;s flavor`);
  });

  it('does not match a name straddling an emphasis tag (pinned limitation)', () => {
    // `*smoked* paprika` renders as <em>smoked</em> paprika; the tag
    // breaks contiguity so "smoked paprika" has no span. Pinned as a
    // known limitation in the plan.
    const out = linkifyIngredientMentions('<em>smoked</em> paprika', ['smoked paprika']);
    expect(out).toBe('<em>smoked</em> paprika');
  });

  it('matches inside emphasis-wrapped prose', () => {
    const out = linkifyIngredientMentions('<strong>salt</strong> the water', ['salt']);
    expect(out).toBe(`<strong>${spanFor('salt', 'salt')}</strong> the water`);
  });

  it('does not match inside tag markup itself', () => {
    // An ingredient named like a tag would otherwise corrupt the HTML.
    expect(linkifyIngredientMentions('<strong>bold</strong>', ['strong'])).toBe(
      '<strong>bold</strong>'
    );
  });

  it('returns the input unchanged for an empty name list', () => {
    expect(linkifyIngredientMentions('Season with salt.', [])).toBe('Season with salt.');
  });

  it('wraps every occurrence of the name', () => {
    const out = linkifyIngredientMentions('Add salt, then more salt.', ['salt']);
    expect(out).toBe(
      `Add ${spanFor('salt', 'salt')}, then more ${spanFor('salt', 'salt')}.`
    );
  });

  it('leaves regex metacharacters in names inert', () => {
    const out = linkifyIngredientMentions('Serve with star fruit (carambola).', [
      'star fruit (carambola)',
    ]);
    expect(out).toBe(`Serve with ${spanFor('star fruit (carambola)', 'star fruit (carambola)')}.`);
  });
});

describe('recipeToHtml ingredientMentions option', () => {
  const src = [
    '>> servings: 2',
    '',
    '@salt{1%tsp}',
    '@black pepper{1%tsp}',
    '',
    'Season the sauce with salt and black pepper, then taste.',
    'Keep salting as you go.',
  ].join('\n');

  it('is off by default: step prose carries no spans', () => {
    const html = recipeToHtml(parseCooklang(src));
    expect(html).not.toContain('cook-ing-mention');
  });

  it('wraps mentions inside the steps list when on', () => {
    const html = recipeToHtml(parseCooklang(src), { ingredientMentions: true });
    expect(html).toContain(
      `Season the sauce with ${spanFor('salt', 'salt')} and ${spanFor('black pepper', 'black pepper')}, then taste.`
    );
    // The near-collision stays plain text.
    expect(html).toContain('Keep salting as you go.');
  });

  it('never touches the Ingredients block', () => {
    const html = recipeToHtml(parseCooklang(src), { ingredientMentions: true });
    // The recipe has no cookware block; the Ingredients slice runs
    // to the Instructions block instead.
    const ingredientsBlock = html.slice(
      html.indexOf('Ingredients'),
      html.indexOf('Instructions') + 1
    );
    expect(ingredientsBlock).not.toContain('cook-ing-mention');
    expect(ingredientsBlock).toContain('<span class="cook-name">salt</span>');
  });

  it('leaves the Timers context line plain (mentions live in steps only)', () => {
    const withTimer = `${src}\n\nSimmer ~{20%minutes} until saucy.`;
    const html = recipeToHtml(parseCooklang(withTimer), { ingredientMentions: true });
    expect(html).toContain('cook-timer-context');
    const timersBlock = html.slice(html.indexOf('Timers'), html.indexOf('Instructions') + 1);
    expect(timersBlock).not.toContain('cook-ing-mention');
  });

  it('produces no spans when an ingredient is never mentioned in steps', () => {
    const quiet = ['@allspice{1%tsp}', '', 'Boil the water.'].join('\n');
    const html = recipeToHtml(parseCooklang(quiet), { ingredientMentions: true });
    expect(html).not.toContain('cook-ing-mention');
  });

  it('matches a name split across a hard-wrapped step after the join', () => {
    // Continuation lines rejoin with a single space before rendering,
    // so the wrapped name is contiguous prose by linkify time.
    const wrapped = ['@salt{1%tsp}', '', 'Season well with', '> salt to taste.'].join('\n');
    const html = recipeToHtml(parseCooklang(wrapped), { ingredientMentions: true });
    expect(html).toContain(`Season well with ${spanFor('salt', 'salt')} to taste.`);
  });

  it('links a mention to the deduped row name for sectioned recipes', () => {
    const sectioned = [
      '@salt{1%tsp}',
      '',
      '== Soup ==',
      '@salt{2%tsp}',
      '',
      'Season the soup with salt.',
    ].join('\n');
    const html = recipeToHtml(parseCooklang(sectioned), { ingredientMentions: true });
    expect(html).toContain(spanFor('salt', 'salt'));
    // The dedupe keeps the FIRST row's name; both rows share it here.
    const rows = dedupeIngredientRowsByName(parseCooklang(sectioned));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('salt');
  });
});

describe('dedupeIngredientRowsByName', () => {
  it('flattens render order and dedupes by lowercased name, first wins', () => {
    const recipe = parseCooklang(
      ['@Salt{1%tsp}', '', '== A ==', '@salt{2%tsp}', '', 'Stir.'].join('\n')
    );
    const rows = dedupeIngredientRowsByName(recipe);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.qty).toBe('1'); // first row's amount survives
  });

  it('keeps distinct names distinct', () => {
    const recipe = parseCooklang(['@salt{1%tsp}', '@pepper{2%tsp}'].join('\n'));
    expect(dedupeIngredientRowsByName(recipe)).toHaveLength(2);
  });
});
