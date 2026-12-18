// math (function-side port)
//
// Evaluates one strict arithmetic expression per call. The wire
// schema (name, description, argument shape) is declared canonically
// in `src/lib/tools/math.schema.ts`; the evaluator is the shared,
// dependency-free module `../../_shared/math-eval.ts` (the
// cooklang-parse precedent), which returns a result union and never
// throws. This wrapper is the only impurity: it converts a failed
// result to a thrown single-line Error, because the dispatcher
// persists a thrown message as the tool result the model reads - a
// positioned, teaching message is the tool's whole error contract.
//
// Pure tool: no DB access, no ctx use. There is nothing to filter
// by userId and nothing to persist; the always-on reflex rule
// (docs/dev/tools.md, "Always-on membership requires read-only
// behavior") is satisfied trivially.

import { registerTool, type ToolDef } from '../performToolCall.ts';
import { evaluateMath } from '../../_shared/math-eval.ts';

export const mathTool: ToolDef = {
  name: 'math',
  async execute(args: Record<string, unknown>) {
    const expr =
      typeof args.expression === 'string' ? args.expression : '';
    const result = evaluateMath(expr);
    if (!result.ok) throw new Error(result.message);
    // Echo the submitted expression (trimmed) so the tool-result
    // row shows what was actually evaluated, not what the model
    // thought it sent.
    return {
      expression: expr.trim(),
      value: result.value,
      display: result.display,
    };
  },
};

registerTool(mathTool);
