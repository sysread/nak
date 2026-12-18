// Lockstep guard for the rules char-limit pair. src/lib/rules.ts
// is the canonical constants file; supabase/functions/_shared/
// rules-limits.ts is the Deno-island mirror the edge tools import
// (the edge function cannot load browser modules). Both are
// importable from vitest - the mirror is pure constants - so the
// pair is asserted directly. A drift otherwise surfaces only as the
// edge tool rejecting a value the panel accepts (or vice versa),
// with nothing pointing at the mirror; the mirror's own header
// commits to staying a complete copy, and this pin makes that
// commitment checkable.
import { describe, expect, it } from 'vitest';
import * as canonical from '../src/lib/rules';
import * as mirror from '../supabase/functions/_shared/rules-limits';

// Sorted export names both files must carry - catches a constant
// added to one file but not the other (the partial-mirror drift the
// mirror's header warns about). The canonical file may carry MORE
// than the mirror: the semantic-search twin (searchRulesSemantic)
// and its browser-only constants live here and have no edge-side
// reason to exist. Those extras are pinned in CANONICAL_EXTRAS so a
// future canonical export has to be added here deliberately.
const EXPECTED_KEYS = [
  'MAX_RULE_CHANGELOG_MESSAGE_CHARS',
  'MAX_RULE_RATIONALE_CHARS',
  'MAX_RULE_SITUATION_CHARS',
  'MAX_RULE_STATEMENT_CHARS',
  'RULES_NEAR_DUP_COSINE',
  'RULES_SEARCH_LIMIT',
];

const CANONICAL_EXTRAS = ['searchRulesSemantic'];

describe('rules limits Deno-island mirror', () => {
  it('exports the same constant set as the canonical file', () => {
    expect(Object.keys(mirror).sort()).toEqual(EXPECTED_KEYS);
    // The mirror's set is a strict subset: every mirror key is
    // canonical, and the canonical file's extras are exactly the
    // pinned ones - no accidental exports on either side.
    const canonicalKeys = Object.keys(canonical).sort();
    expect(canonicalKeys).toEqual(expect.arrayContaining(EXPECTED_KEYS));
    expect(canonicalKeys.filter((k) => !EXPECTED_KEYS.includes(k))).toEqual(
      CANONICAL_EXTRAS
    );
  });

  it('mirrors every constant value exactly', () => {
    expect(mirror.MAX_RULE_STATEMENT_CHARS).toBe(
      canonical.MAX_RULE_STATEMENT_CHARS,
    );
    expect(mirror.MAX_RULE_SITUATION_CHARS).toBe(
      canonical.MAX_RULE_SITUATION_CHARS,
    );
    expect(mirror.MAX_RULE_RATIONALE_CHARS).toBe(
      canonical.MAX_RULE_RATIONALE_CHARS,
    );
    expect(mirror.MAX_RULE_CHANGELOG_MESSAGE_CHARS).toBe(
      canonical.MAX_RULE_CHANGELOG_MESSAGE_CHARS,
    );
    expect(mirror.RULES_SEARCH_LIMIT).toBe(canonical.RULES_SEARCH_LIMIT);
    expect(mirror.RULES_NEAR_DUP_COSINE).toBe(
      canonical.RULES_NEAR_DUP_COSINE
    );
  });
});
