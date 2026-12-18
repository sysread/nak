/**
 * Schema-only export for math. Impl lives in
 * `supabase/functions/venice/tools/math.ts`; the evaluator itself
 * is the shared module `supabase/functions/_shared/math-eval.ts`.
 * MATH_EXPRESSION_MAX_CHARS lives in the evaluator (one source of
 * truth) and is imported from there - the established
 * $shared-constants-in-schema pattern (records.schema.ts,
 * recipe_records.schema.ts).
 */
import { MATH_EXPRESSION_MAX_CHARS } from '$shared/math-eval';

export const mathSchema = {
  name: 'math',
  description:
    'Evaluate ONE arithmetic expression with a strict parser: ' +
    'literals (integer, decimal, scientific like 1.5e-3), ' +
    '+ - * / % (remainder, sign follows the dividend), ' +
    '^ right-associative (2^3^2 = 512), unary minus, parentheses, ' +
    'constants pi e, functions sqrt abs min max round floor ceil ' +
    'ln log10 exp (round is half away from zero). No implicit ' +
    'multiplication: write 2*pi, not 2pi. Use this for any ' +
    'arithmetic beyond a single trivial operation instead of ' +
    'computing in your head. Returns value (exact IEEE double) and ' +
    'display (12 significant digits): report display; say ' +
    '"approximately" and may show value in parentheses when they ' +
    'differ at the reported precision.',
  shortDescription: 'evaluate a math expression',
  parameters: {
    type: 'object',
    properties: {
      expression: {
        type: 'string',
        minLength: 1,
        maxLength: MATH_EXPRESSION_MAX_CHARS,
        description:
          "The expression to evaluate, e.g. '2^3^2' or 'sqrt(2)*pi'.",
      },
    },
    required: ['expression'],
    additionalProperties: false,
  },
} as const;
