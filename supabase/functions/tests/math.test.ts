// Deno-island coverage for the math tool (plan D6 layer 2): the
// registration net, the schema-text budget, the one-home constant
// pin, and the tool's success/error envelopes.
//
// The schema import below is ALSO the SF1 proof: the browser schema
// imports its maxLength constant from `$shared/math-eval`, so the
// import only resolves here if supabase/functions/deno.json's import
// map carries the entry (records.schema.ts:22-24 states the
// both-runtimes requirement this exercises).

import { assert, assertEquals } from '@std/assert';
import '../venice/tools/index.ts';
import { listRegisteredTools } from '../venice/performToolCall.ts';
import { mathSchema } from '../../../src/lib/tools/math.schema.ts';
import { MATH_EXPRESSION_MAX_CHARS } from '$shared/math-eval';
import { mathTool } from '../venice/tools/math.ts';

Deno.test('the tool barrel registers the math tool', () => {
  const names = listRegisteredTools();
  assert(
    names.includes('math'),
    `math missing from the registry; the barrel import line was probably forgotten. Registered: ${names.join(', ')}`,
  );
});

Deno.test('the math schema JSON stays under the 1200-char wire budget', () => {
  const wire = JSON.stringify(mathSchema);
  assert(
    wire.length < 1200,
    `math schema is ${wire.length} chars (budget 1200) - the description is rotting; tighten it`,
  );
});

Deno.test('MATH_EXPRESSION_MAX_CHARS is 500 in its one _shared home', () => {
  assertEquals(MATH_EXPRESSION_MAX_CHARS, 500);
});

Deno.test('the schema maxLength is the imported constant, not a copy', () => {
  const params = mathSchema.parameters as {
    properties: { expression: { maxLength: number } };
  };
  assertEquals(
    params.properties.expression.maxLength,
    MATH_EXPRESSION_MAX_CHARS,
  );
});

Deno.test('success envelope: {expression, value, display}', async () => {
  const out = (await mathTool.execute(
    { expression: '  0.1+0.2  ' },
    // Pure tool: the context is never touched; pass the minimum
    // shape so the signature type-checks.
    {} as Parameters<typeof mathTool.execute>[1],
  )) as { expression: string; value: number; display: string };
  assertEquals(out.expression, '0.1+0.2');
  assertEquals(out.value, 0.30000000000000004);
  assertEquals(out.display, '0.3');
});

Deno.test('a failed evaluation throws the D3 single-line message', async () => {
  let message = '';
  try {
    await mathTool.execute(
      { expression: '1/0' },
      {} as Parameters<typeof mathTool.execute>[1],
    );
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  assertEquals(message, 'math: division by zero at position 3');
});
