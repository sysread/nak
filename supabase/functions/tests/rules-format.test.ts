// Unit coverage for the rules block formatter (venice/priming/
// rules-format.ts): the flatten (oneLine), the conditional score
// floor, the char budget's weakest-drop overflow, and the null body
// when nothing survives. Pure module - no IO stubbed.
import { assert, assertEquals } from 'jsr:@std/assert';
import {
  K_RULES,
  RULES_CHAR_BUDGET,
  RULES_FIRE_SCORE_FLOOR,
  RULES_MARKER,
  applyRulesScoreFloor,
  formatRulesBlock,
  oneLine,
  type RuleFireRow,
} from '../venice/priming/rules-format.ts';

function row(over: Partial<RuleFireRow> = {}): RuleFireRow {
  return {
    id: crypto.randomUUID(),
    statement: 'lead with the diff',
    situation: 'when I ask for code',
    rationale: null,
    confidence: 0.6,
    score: 0.5,
    centered: true,
    ...over,
  };
}

Deno.test('oneLine collapses control chars, newlines, and tabs to single spaces', () => {
  assertEquals(oneLine('a\nb'), 'a b');
  assertEquals(oneLine('a\t\r\nb'), 'a b');
  assertEquals(oneLine('a\x00\x1fb'), 'a b');
  assertEquals(oneLine('  trimmed  '), 'trimmed');
});

Deno.test('the floor drops sub-floor rows only when the corpus is centered', () => {
  const rows = [row({ score: 0.05 }), row({ score: 0.5 })];
  // Centered: the marginal row drops.
  assertEquals(applyRulesScoreFloor(rows, true).length, 1);
  // Cold start (raw cosine saturates the ramp): nothing drops - firing
  // every embedded enabled rule up to k is the honest answer.
  assertEquals(applyRulesScoreFloor(rows, false).length, 2);
});

Deno.test('formatRulesBlock renders the provenance comment, framing, and flattened lines', () => {
  const { body, rendered } = formatRulesBlock([row(), row({ statement: 's\nmulti\tline' })]);
  assert(body !== null);
  assert(body.startsWith(RULES_MARKER));
  // The framing line self-identifies the source: user-ratified rules,
  // not the model's own inferred expectations (the samskara think
  // blocks' register).
  assert(body.includes('Standing rules'));
  assert(body.includes('the user stated or ratified them'));
  assert(body.includes('- lead with the diff'));
  assert(body.includes('- s multi line'), 'newlines and tabs must collapse');
  assertEquals(rendered.length, 2);
  assertEquals(rendered[1], { id: rendered[1].id, statement: 's multi line' });
});

Deno.test('formatRulesBlock drops weakest rules first past the budget and never exceeds it', () => {
  const long = 'x'.repeat(300);
  const rows = Array.from({ length: 10 }, (_, i) =>
    row({ id: `r-${i}`, statement: `${i} ${long}`, score: (10 - i) / 10 })
  );
  const { body, rendered } = formatRulesBlock(rows);
  assert(body !== null);
  assert(body.length <= RULES_CHAR_BUDGET, `block exceeded the budget: ${body.length}`);
  // Highest-scored first: r-0 renders, the tail drops whole (never
  // mid-rule truncation).
  assert(rendered[0].id === 'r-0');
  assert(rendered.length < 10);
  assert(body.includes(`- 0 ${long}`));
  assert(!body.includes(`- 9 ${long}`));
});

Deno.test('formatRulesBlock returns a null body when nothing survives', () => {
  assertEquals(formatRulesBlock([]), { body: null, rendered: [] });
  const huge = row({ statement: 'x'.repeat(RULES_CHAR_BUDGET + 10) });
  assertEquals(formatRulesBlock([huge]).body, null);
});

Deno.test('constants: k sized to the rendered set, floor above the ramp body', () => {
  assertEquals(K_RULES, 4);
  assertEquals(RULES_FIRE_SCORE_FLOOR, 0.15);
  assertEquals(RULES_CHAR_BUDGET, 800);
});
