// The pure rules-block formatter for the priming stage: turns fired
// rules into the system-role block spliced after the conversation
// history. Self-contained on purpose (no relative imports - the
// samskara-format.ts pattern) so it stays trivially testable and
// cannot drag the edge runtime's module graph around.
//
// Injection posture: rules are USER-ISSUED standing instructions, not
// the model's inner life - so unlike the <think> chain this is a
// SYSTEM-role message and the register is directive. The provenance
// comment still opens the block (the same HTML-comment pattern the
// think markers use) so an injection-hardened model can authenticate
// the block as nak's; the RULES_BLOCK section of the baseline system
// prompt is its framing counterpart.

/** Provenance comment opening the block. Named like the
 * SAMSKARA_*_THINK_MARKER constants - the orchestrator prepends it at
 * wrap time so this module stays a pure projection. */
export const RULES_MARKER = '<!-- nak:rules: standing user instructions -->';

/**
 * Score floor for firing, applied by the CALLER (priming/rules.ts),
 * not the RPC: below the centering floor (RULES_CENTER_MIN_COUNT
 * embedded rules) the corpus is too small for relevance statistics -
 * raw cosine saturates the ramp and firing every embedded enabled
 * rule up to k is the honest answer - so the floor is skipped
 * entirely there. At/above the floor, 0.15 keeps marginal-topical
 * rules out: the ramp saturates at centered cosine 0.30, so 0.15
 * sits above the "loose topical fire" band (relevance < 0.3) for a
 * median-confidence rule. Samskara's twin constant
 * (FIRE_SCORE_FLOOR = 0.01) drops effectively-retired rows; rules'
 * posterior never reaches zero, so the floor's job is relevance
 * trimming, hence the higher value.
 */
export const RULES_FIRE_SCORE_FLOOR = 0.15;

/**
 * Per-BLOCK budget in chars (~200 tokens): rules are one-liners, and
 * the block rides outside the prompt-prefix cache, so every char is
 * re-paid each turn. Samskara's PRIMING_CHAR_BUDGET (2400) covers its
 * two think blocks together; rules get a third of that.
 */
export const RULES_CHAR_BUDGET = 800;

/** The fire RPC's k_max. Sized to the rendered set (the
 * samskara-fire sizing rule): the budget renders roughly this many
 * one-liners, so rows past it are bookkeeping noise. */
export const K_RULES = 4;

/** The wire shape rules_fire_top_k returns (minus the score-less
 * browser-search reuse of the same RPC - extra fields are harmless). */
export interface RuleFireRow {
  id: string;
  statement: string;
  situation: string;
  rationale: string | null;
  confidence: number;
  score: number;
  centered: boolean;
}

/**
 * Drop sub-floor rows - ONLY when the RPC reports the corpus is
 * centered (at/above RULES_CENTER_MIN_COUNT embedded rules). Below
 * the floor, raw cosine saturates the ramp so every row scores high;
 * dropping there would contradict the cold-start promise to fire
 * every embedded enabled rule up to k.
 */
export function applyRulesScoreFloor(
  rows: RuleFireRow[],
  centered: boolean
): RuleFireRow[] {
  if (!centered) return rows;
  return rows.filter((r) => r.score >= RULES_FIRE_SCORE_FLOOR);
}

/**
 * Collapse C0 control chars, CR, LF, and tabs to spaces. Model- or
 * user-authored rule text is rendered into a system-role message one
 * line at a time; a newline could forge structure (a fake section
 * header, a forged directive) and the block rides every turn until
 * the rule is edited - the skills-index injection defense. Replaces
 * rather than strips so words stay adjacent.
 */
export function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
}

/**
 * Render the block body: the provenance comment, the framing line,
 * then one flattened line per surviving rule. Weakest rules drop
 * first when the budget overflows (the samskara formatter's
 * weakest-drop rule) - never mid-rule truncation, never exceeding
 * the budget. Returns `body: null` when nothing survives: the caller
 * splices nothing and stamps nothing. `rendered` carries the id +
 * statement pairs IN RENDER ORDER (weakest-drop trimmed) - the
 * caller's stamp set and the browser pill payload both derive from
 * it.
 */
export function formatRulesBlock(rows: RuleFireRow[]): {
  body: string | null;
  rendered: Array<{ id: string; statement: string }>;
} {
  const rendered: Array<{ id: string; statement: string }> = [];
  const lines: string[] = [];
  let total = RULES_MARKER.length + framingLine().length;
  for (const row of rows) {
    const line = `- ${oneLine(row.statement)}`;
    if (total + line.length + 1 > RULES_CHAR_BUDGET) break;
    total += line.length + 1;
    lines.push(line);
    rendered.push({ id: row.id, statement: oneLine(row.statement) });
  }
  if (lines.length === 0) return { body: null, rendered: [] };
  const body = `${RULES_MARKER}\n${framingLine()}\n${lines.join('\n')}`;
  return { body, rendered };
}

function framingLine(): string {
  return (
    'Standing rules (the user stated or ratified them; not your own ' +
    'inferred expectations) that matched this message:'
  );
}
