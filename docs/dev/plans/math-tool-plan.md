# Math tool: a strict expression evaluator the chat model can call

Status: PLAN REVISED (round-1 fresh-context reviewer returned
PASS-WITH-FIXES, no blockers; all seven should-fixes, the cheap
nits, and the reviewer's five adjudications are applied in this
revision - verdicts recorded at the end under "Round-1 verdicts".
Awaiting round 2). Spec source: feedback report `d9aa15e2` (kind:
idea, filed via the feedback tool 2026-12-18 UTC).

## SYNOPSIS

A new always-on chat tool, `math`, evaluates ONE arithmetic
expression per call with a hand-written recursive-descent parser and
an IEEE-754 double evaluator. It exists because arithmetic done "in
the model's head" is plausible-sounding but wrong on multi-step
expressions, and Jeff's bar is explicit: a confidently wrong number
is worse than no tool.

The tool is strict on purpose. A real parser validates the grammar
before anything executes; implicit multiplication is rejected with a
teaching error; every failure is a structured, positioned message
the model can read and recover from. Results carry BOTH the exact
IEEE double and a 12-significant-digit display value, with a rule
for which one to report - the display field is what keeps
0.1+0.2=0.30000000000000004 out of the model's reply.

No eval, no `new Function`, no npm dependency. House precedent:
`supabase/functions/_shared/cooklang-parse.ts` is a dependency-free
inline parser shared browser+edge, with docs and a test suite; a
math evaluator is the same shape (see BACKGROUND).

## BACKGROUND

- **Nothing dispatches browser-side.** Every browser `ToolDef` is a
  `serverSideTool(schema)` whose `execute()` throws - the throw is
  the loud regression signal if dispatch is ever routed browser-side
  (docs/dev/tools.md:24-26, "The throwing `execute()` is the point",
  :673-679). So "browser-side tool" is not an available option; the
  real decision is where the pure evaluator MODULE lives (D5).
- **The wire schema lives in the browser, the implementation in the
  edge.** One `<tool>.schema.ts` per tool carries name, description,
  shortDescription, and JSON Schema parameters; the edge port
  self-registers via `registerTool` and the `tools/index.ts` barrel
  (docs/dev/tools.md:331-336, :369-374). Working example read this
  session: `src/lib/tools/update_title.schema.ts` +
  `supabase/functions/venice/tools/update_title.ts`.
- **Wire-schema constraints are advisory to Venice; the edge is the
  real gate.** `validateToolArgs` checks the flat bounds (so a
  schema `maxLength` IS enforced at dispatch) and every `execute()`
  must reject bad calls with a message the model can act on
  (docs/dev/tools.md:717-727). For a math tool, the parser is that
  semantic gate.
- **Always-on membership requires read-only behavior.** The
  always-on set is "reads plus reflexes"; a new tool that wants
  always-on placement needs the no-writes property (docs/dev/tools.md:710-716).
  A pure arithmetic evaluator is the most read-only tool imaginable:
  no DB, no network, no service-role client, no Venice credits.
- **House parser precedent.** The Cooklang DSL is parsed by a
  hand-written, dependency-free inline parser in
  `supabase/functions/_shared/cooklang-parse.ts`, shared browser+edge
  via the `$shared` alias, documented in docs/dev/cookbook.md and
  pinned by `tests/cooklang.test.ts`. The stated design reason: the
  spec is small and stable enough that an inline reader is cheaper
  to reason about than tracking a third-party parser. A strict
  arithmetic grammar is smaller and MORE stable than Cooklang; the
  same argument applies a fortiori. An npm evaluator (mathjs et al.)
  would add the app's first parser/evaluator dependency, and
  mathjs's permissiveness (implicit multiplication, units,
  auto-numbering) is the OPPOSITE of the strictness this tool
  exists to enforce. No new dependency.
- **Agent tool wiring is explicit.** Background agents register
  their own scoped toolboxes; omissions are deliberate contracts
  (docs/dev/memory.md, docs/dev/wiki.md). V1 registers `math` for
  the main chat only.
- **Wire budget.** Coordinator-provided measurement: the current
  catalog is 34 declared tools at ~59.1k chars of tool JSON. The
  catalog is byte-stable turn-to-turn and Venice prompt-caches it
  (~95% cached_tokens on the second request of a turn,
  docs/dev/tools.md:78-87), so the marginal cost is real once, then
  free. D5 sets a hard schema-text budget anyway.

## DECISIONS

Resolved scope; the reviewer round may challenge any. Each decision
carries its reasoning.

### D1 - Grammar, precedence, associativity

Recursive descent over this grammar (EBNF-ish; the implementation
mirrors it function-for-function):

```text
expression := term   (('+' | '-') term)*        left-assoc
term       := unary  (('*' | '/' | '%') unary)* left-assoc
unary      := ('-' | '+') unary | power
power      := atom ('^' unary)?                 RIGHT-assoc
atom       := NUMBER | IDENT | IDENT '(' args ')' | '(' expression ')'
args       := expression (',' expression)*
NUMBER     := (digit+ '.' digit+ | '.' digit+ | digit+)
              ([eE] ('+' | '-')? digit+)?
              -- leading digit OPTIONAL (0.5 and .5 both parse;
              -- trailing dot alone is an error: 2.5 yes, 2. no)
IDENT      := [a-zA-Z][a-zA-Z0-9]*
              -- the lexer accepts BOTH cases; resolution (D2)
              -- is case-sensitive, so 'PI' reaches the resolver
              -- and gets the did-you-mean teaching error instead
              -- of dying as an invalid-character lexer error
```

Precedence, loosest to tightest: `+ -` < `* / %` < unary minus <
`^` (right-assoc) < atoms/parens/functions.

- **`^` is right-associative:** `2^3^2` = 2^(3^2) = 512, never 64.
  Achieved structurally: `power` recurses into `unary` for its right
  operand, so the exponent binds before the next `^` is considered.
- **Unary minus binds looser than `^` on its left, tighter than
  `* /` on its right:** `-2^2` = -(2^2) = -4 (school convention,
  matches Python `**` and Desmos). But `2^-3` = 0.125 works, because
  the exponent position parses a full `unary`. `-2^-3` = -(2^(-3))
  = -0.125.
- **Unary minus chains and unary plus are legal and unambiguous:**
  `--2` = 2, `-+2` = 2, `2*-3` = -6, `2--3` = 5. Strictness targets
  AMBIGUITY, not well-defined constructs.
- **Scientific notation: YES** in the lexer (`1e9`, `1.5e-3`, `2E3`).
  It is standard, unambiguous, and the model will emit it anyway.
- **Implicit multiplication: REJECTED, strictly.** `2pi`, `2(3+4)`,
  `(1+2)(3+4)`, `pi(2)`, and bare adjacent values like `1 2` are
  parse errors, never guesses - any juxtaposition (identifier,
  number, or paren next to an atom with only whitespace between)
  is the same error class; `1 2`'s message says what to write
  (`expected an operator between values - write 1*2, not "1 2"`).
  The error teaches the fix: `math: parse error at position 2:
  implicit multiplication is not supported - write an explicit
  operator (2*pi, not 2pi)`. Rationale: juxtaposition is exactly
  where hand-rolled parsers produce silent precedence surprises (is
  `1/2x` = (1/2)x or 1/(2x)?), and Jeff's spec asks for the strict
  reading. The model rewrites once and never hits it again.
- **Whitespace:** spaces and tabs are skipped between tokens;
  newlines and control characters are errors (one expression per
  call).
- **Modulo `%`:** JS remainder semantics, sign follows the dividend
  (`-7 % 3` = -1), documented in the tool description. Alternative
  considered: Euclidean modulo. Rejected: the tool should be a thin,
  exact layer over IEEE doubles with zero reimplemented semantics;
  documented behavior removes the surprise without a second modulo
  definition to maintain.
- **Comma** is legal only inside function-call argument lists.

### D2 - Functions and constants (v1 set)

| name     | kind      | arity | domain / behavior                          |
|----------|-----------|-------|--------------------------------------------|
| `sqrt`   | function  | 1     | x >= 0; returns the non-negative root      |
| `abs`    | function  | 1     | all reals                                  |
| `min`    | function  | >= 2  | all reals; variadic                        |
| `max`    | function  | >= 2  | all reals; variadic                        |
| `round`  | function  | 1     | half away from zero (see below)            |
| `floor`  | function  | 1     | per IEEE `Math.floor`                      |
| `ceil`   | function  | 1     | per IEEE `Math.ceil`                       |
| `ln`     | function  | 1     | x > 0; natural log                         |
| `log10`  | function  | 1     | x > 0; base-10 log                         |
| `exp`    | function  | 1     | all reals; may overflow (D3 catches it)    |
| `pi`     | constant  | -     | Math.PI                                    |
| `e`      | constant  | -     | Math.E                                     |

- **No bare `log`.** The base-1-vs-10 ambiguity is a classic
  wrong-number source; an unknown-identifier error for `log` lists
  the available names and says `ln` / `log10` exist. Calling `log`
  with the wrong base assumption is exactly the confidently-wrong
  failure this tool exists to prevent.
- **No trig in v1.** Radian-vs-degree is an implicit assumption that
  feeds wrong numbers; adding sin/cos/tan later requires an explicit
  unit decision (D7).
- **No `pow(x, y)` function.** `^` covers it; two spellings for one
  operation is the convention-mixing Jeff's spec warns about.
- **`round` is half away from zero:** `round(2.5)` = 3,
  `round(-2.5)` = -3. Deliberately NOT `Math.round`, which rounds
  half toward +Infinity (`Math.round(-2.5)` === -2) - a silent
  surprise the QA table pins.
- **Arity is strict.** Wrong count is an `arity_error` naming the
  function, the expected count, and the actual count
  (`sqrt expects exactly 1 argument, got 2`). `min`/`max` require at
  least 2 (a one-arg min is a model mistake worth surfacing, not an
  identity to paper over).
- **Constants are not functions:** `pi(2)` is a parse error with a
  teaching message. An unknown identifier is an `unknown identifier`
  error listing the available names; when a case-insensitive match
  exists it adds the suggestion (`'PI' - did you mean 'pi'?`). The
  lexer accepting both cases is what routes case mismatches to this
  teaching error rather than an invalid-character lexer error.

### D3 - Error taxonomy (every error carries a 1-based position)

Uniform message format, thrown as a single-line `Error` from the
edge tool (the dispatcher persists the message as the tool result
the model reads). Every kind carries the `math:` prefix, and every
example below is the exact string the tests assert:

```text
math: <kind> at position <n>: <explanation>
```

`position` is the 1-based character index into the submitted
expression string (whitespace counts). Kinds:

| kind                 | when                                       | example message                                                |
|----------------------|--------------------------------------------|----------------------------------------------------------------|
| `parse error`        | lexer or grammar violation                 | `math: parse error at position 2: implicit multiplication is not supported - write an explicit operator (2*pi, not 2pi)` |
| `unknown identifier` | name not in the D2 table, including case mismatches (the lexer takes both cases; resolution is case-sensitive) | `math: unknown identifier at position 1: 'PI' - did you mean 'pi'? available: pi, e, sqrt, abs, min, max, round, floor, ceil, ln, log10, exp` |
| `arity error`        | wrong argument count                       | `math: arity error at position 1: sqrt expects exactly 1 argument, got 2` |
| `division by zero`   | `/` or `%` with a zero right operand       | `math: division by zero at position 3` (for `1/0`: the position is the ZERO OPERAND at char 3, not the operator at char 2) |
| `domain error`       | argument outside a function's domain       | `math: domain error at position 1: sqrt requires x >= 0, got -1` |
| `overflow`           | any intermediate or final result non-finite | `math: overflow at position 3: ^ produced a magnitude beyond the double range (~1.8e308)` |
| `limit error`        | expression too long, or nesting deeper than 50 | `math: limit error at position 1: expression exceeds 500 characters` |

- **Division by zero is always an error**, including `0/0` (NaN in
  IEEE) and `x % 0`. Position convention: the error points at the
  ZERO OPERAND (`1/0` -> position 3) - the operand is what the
  model needs to see to fix `1/(2-2)`; the operator is usually
  obvious from the shape. The tool NEVER returns Infinity or NaN as
  a value; a tool that says "Infinity" is a confidently-wrong-number
  emission waiting to happen.
- **The overflow cutoff is non-finite, not magnitude.** After every
  arithmetic node, the evaluator checks `Number.isFinite`; a
  non-finite intermediate (`1e308 * 10`, `10^400`) aborts with
  `overflow` naming the operator position that produced it. Subnormal
  results (finite but below ~2.2e-308) are ALLOWED and reported
  honestly; they are rare and still exact-to-format.
- **Source literals that overflow** (`1e400`) are rejected at lex
  time (`parse error`: literal exceeds the double range) rather than
  silently becoming Infinity before any operator runs.
- **Length and depth are two different gates on two different
  paths.** On the CHAT path, `validateToolArgs` intercepts a
  >500-char or empty `expression` from the schema's flat bounds
  BEFORE `execute()` runs - the model sees the validator's message.
  The evaluator's own 500-char check is therefore MODULE-LEVEL
  defense in depth (future agents, direct callers of
  `evaluateMath`); the depth check is TOOL-side and always runs,
  because the validator cannot count parentheses. The length check
  is a string-length comparison at entry; the depth check is a
  counter threaded through the recursive descent, which is also
  what guards the parser's own stack against hostile deep-nesting
  input.
- **Depth counter units:** the counter increments on every `(` the
  parser enters - grouping `(` and call `(` alike - and decrements
  on the matching `)`, so its live value is the number of currently
  open parentheses. Each open paren adds a constant number of
  descent frames, so the open-paren count bounds the parser's
  recursion depth; the limit is 50. Both bounds are far beyond any
  legitimate expression.

### D4 - Representation and output (the JSON contract)

Request args: `{ expression: string }` (plus the injected `activity`
narration param, docs/dev/tools.md:474-489).

Success result (JSON-encoded tool result, one object):

```json
{ "expression": "0.1+0.2", "value": 0.30000000000000004, "display": "0.3" }
```

- **`value`** - the exact IEEE-754 double, as a JSON number. JS
  serializes doubles shortest-round-trip, so the model receives full
  precision and JSON round-trips it exactly.
- **`display`** - a STRING: `value` rounded to 12 significant
  digits, trailing zeros trimmed (`String(Number(value.toPrecision(12)))`;
  integers print bare - `512`, not `512.000000000`; exponent form
  follows JS notation, e.g. `1e+21`). 12 digits is past the noise
  floor of ordinary double arithmetic (the binary-representation
  dust in `0.1+0.2` starts around the 17th digit) but well short of
  the ~16-digit exact double ceiling, so genuine drift the user
  cares about still shows.
- **The reporting rule lives in the tool description:** "Report
  `display`. When `value` and `display` differ at the digits you are
  reporting, say 'approximately' and you may include `value` in
  parentheses." This is what stops 0.30000000000000004 from reaching
  the user while keeping the raw double as the auditable evidence -
  a display-only contract would HIDE catastrophic-cancellation drift,
  and we are not willing to hide it (Jeff's bar).
- **Errors are thrown, not returned.** The house convention: a
  thrown `Error` becomes an honest tool-result the model reads and
  can recover from (docs/dev/tools.md:717-727, the rules tool's
  throw shape). The D3 message format is the whole contract; no
  nested JSON error envelope. Errors are NOT untrusted content
  (nothing external is ever echoed) - `withUntrustedNotice` does not
  apply.

### D5 - Where it lives and how it dispatches

- **Tool name: `math`.** Short, unambiguous, collision-free in the
  current catalog.
- **Wire schema: `src/lib/tools/math.schema.ts`** - name,
  description, shortDescription (`evaluate a math expression`),
  parameters `{ expression: string, minLength: 1, maxLength: 500 }`,
  `additionalProperties: false`, `as const`. The cap constant
  `MATH_EXPRESSION_MAX_CHARS = 500` lives IN
  `supabase/functions/_shared/math-eval.ts` - one source of truth:
  the schema imports it via `$shared/math-eval` for its
  `maxLength`, and the parser reads its own module's constant. No
  mirror copy exists to drift. (This supersedes the plan's original
  citation of the update_title pattern: that pattern is actually a
  MIRROR - `venice/tools/_title.ts:10-13` re-declares
  `TITLE_MAX_CHARS = 80` locally with a comment pointing at the
  schema - which is exactly the drift risk a single `_shared` home
  removes. A schema importing constants from `$shared` is the
  ESTABLISHED pattern, not a new direction:
  records.schema.ts:25-29 and recipe_records.schema.ts:25-29 both
  import their limits constants that way, and
  records.schema.ts:22-24 states the requirement - `$shared` must
  resolve in BOTH runtimes because the Deno pin test reads the
  schema. So `$shared/math-eval` needs a THIRD resolver entry
  beyond tsconfig.json:26 and vite.config.ts:59:
  `supabase/functions/deno.json`'s import map gains
  `"$shared/math-eval": "./_shared/math-eval.ts"`, alongside its
  existing `wiki-limits` and `recipe-record-limits` entries. The
  evaluator itself stays import-free - the constant lives inside
  it.)
- **Implementation: `supabase/functions/venice/tools/math.ts`** -
  self-registers via `registerTool` at module load (barrel adds one
  import line). Pure: never touches `ctx.adminClient`; `ctx.userId`
  is irrelevant; there is nothing to filter by.
- **Evaluator module: `supabase/functions/_shared/math-eval.ts`** -
  the parser + evaluator as a PURE, dependency-free, import-free
  module. It never throws; it returns a result union
  (`{ ok: true, value, display }` | `{ ok: false, kind, message,
  position }`), and the edge tool wrapper converts `ok: false` to
  the thrown D3-format `Error`. Home rationale: `$shared` resolves
  through three resolvers - tsconfig.json:26, vite.config.ts:59,
  and supabase/functions/deno.json's import map (see the wire
  schema bullet) - so both test islands can import it and the hard
  QA table runs in the main `mise run check` gate. The browser
  never calls the evaluator; v1's only consumer is the edge tool
  wrapper. A pure shared module with no edge-only imports is
  exactly the _shared contract, and if recipe scaling or a panel
  ever needs arithmetic, it is already there.
- **Toolbox placement: `alwaysOnToolbox`** - it is a read-only
  reflex under docs/dev/tools.md:710-716's rule. Every tool is
  declared on every request (never-gate-the-wire), so placement
  costs no enablement behavior, only the catalog grouping.
- **Agent toolboxes: deliberately excluded in v1.** Agent wiring is
  explicit and omissions are contracts; no background agent needs
  arithmetic today. Adoption later is a one-line toolbox change.
- **Wire budget: the schema JSON must stay under 1200 chars**,
  asserted by a test. The description carries the grammar summary,
  the display/value reporting rule, and the when-to-use trigger
  ("prefer this over mental arithmetic for anything beyond a single
  trivial operation") in under ~700 chars. Adding ~1k chars to a
  59.1k-char byte-stable cached array is noise; letting the
  description rot to 5k is how catalogs bloat, hence the pin.

### D6 - QA plan ("QA that shit hard")

Three layers, all in the main gate:

1. **`tests/math-eval.test.ts`** (vitest; imports the evaluator via
   `$shared/math-eval`) - the hard table, one `describe` per class;
   error rows assert the exact message per the D3 table (`math:`
   prefix included), EXCEPT the overflow rows, which assert kind +
   position + message shape (the range wording is implementation
   detail):
   - **Precedence:** `1+2*3` = 7; `(1+2)*3` = 9; `10/4` = 2.5;
     `2+3*4-5/2` = 11.5; precedence vs unary minus (`-2^2` = -4).
   - **Associativity:** `2^3^2` = 512 (right-assoc ^);
     `1-2-3` = -4 and `24/4/2` = 3 (left-assoc - and /);
     `2^2^3` = 256; `-2^-3` = -0.125.
   - **Unary minus chains:** `--2` = 2; `-+-2` = 2; `2*-3` = -6;
     `2--3` = 5; unary plus `+2` = 2.
   - **Division by zero:** `1/0`, `0/0`, `1/(2-2)`, `5%(3-3)` each
     error with the ZERO OPERAND's position (the D3 convention:
     `1/0` -> position 3); NO Infinity, NO NaN anywhere in
     results.
   - **Domain errors:** `sqrt(-1)`, `sqrt(0-1)`, `ln(0)`, `ln(-1)`,
     `log10(0)`, `sqrt(abs(-4))` (ok, = 2) vs `sqrt(abs(0)-1)`
     (error); positions name the function.
   - **Float precision boundaries:** `0.1+0.2` -> value
     0.30000000000000004, display "0.3" (both fields asserted);
     `sqrt(2)*sqrt(2)` -> display "2"; `1/3*3` -> display "1";
     `2^53+1` drifts to 9007199254740992 in doubles - assert BOTH
     value (=== 2^53) and display ("9007199254740000", that
     double's 12-significant-digit rounding); the row pins the
     13th-digit display drift the RISKS section accepts; integer
     exactness prints bare below the 12-digit display threshold
     (`2^39` -> 549755813888).
   - **Literals:** `.5` -> 0.5 (accepted per round-1
     adjudication); `1.` -> parse error; `1e9`, `1.5e-3`, `2E3`
     parse; `.5e2` -> 50.
   - **Overflow:** `1e308*10`, `10^400`, `exp(1000)`,
     `1e400` (lex-time literal rejection) - all `overflow`/parse
     errors with positions; `1e308` alone succeeds.
   - **Limits:** 501-char expression -> `limit error` (a
     MODULE-level row, tested by calling `evaluateMath` directly -
     on the chat path `validateToolArgs` intercepts the same input
     first with its own message); 51-deep paren nesting ->
     `limit error` (tool-side: the validator cannot count parens);
     50-deep succeeds.
   - **Malformed with positions:** `2pi`, `2(3+4)`, `(1+2)(3+4)`,
     `1 2` (adjacent values with no operator - the same
     implicit-multiplication class; message says write `1*2`),
     `pi(2)` (implicit-multiplication/call-of-constant teaching
     errors); `1+` (unexpected end); `(1+2` (unbalanced); `1,2`
     (comma outside args); `1.`, `1.2.3`, `1e`, `1e+` (literal
     grammar; `.5` moved to the Literals row - accepted); `$`,
     `2;3`, newline (invalid characters); `PI` (lexer takes both
     cases; resolution rejects with the did-you-mean teaching
     error); `log(2)` (rejected ambiguity).
   - **Modulo semantics pin:** `-7%3` = -1; `7%-3` = 1;
     `-7%-3` = -1.
   - **round semantics pin:** `round(2.5)` = 3; `round(-2.5)` = -3;
     `round(0.5)` = 1; `round(-0.5)` = -1; `round(2.4)` = 2.
   - **Known-answer corpus:** ~20 hand-computed rows (nested
     functions, mixed precedence, big/small magnitudes) asserting
     exact value or exact display.
   - **Property block (deterministic):** seeded PRNG (fixed seed,
     ~200 cases) over generated doubles a, b: the evaluated string
     `(${a}) + (${b})` and friends equal the native double op;
     `eval(display(value))` re-parses and agrees to 12 significant
     digits. Overflow guard: a case whose NATIVE result is
     non-finite asserts the `overflow` error (kind + position +
     message shape) or is skipped - it is never compared against a
     value the tool refuses to produce. Seeded, not flaky-random.
2. **`supabase/functions/tests/math.test.ts`** (Deno island) - the
   tool wrapper: `registerTool` registration via the barrel;
   success envelope shape `{expression, value, display}`; thrown
   error messages match the D3 format (`math:` prefix, kind,
   position, explanation); the schema's JSON is under the
   1200-char budget; `MATH_EXPRESSION_MAX_CHARS` is 500 in its one
   `_shared` home, which the schema and parser both read (pins
   accidental bumps).
3. **`docs/qa/use-cases/math-tool.md`** (manual walkthrough) - ask
   Nak in chat to compute a tip/scale/compound expression set;
   verify the tool fires (not mental math), the displayed answer
   reads `display`, and a deliberate `1/0` surfaces a readable
   error. Results rows appended per the use-case format, including
   the live probe of whether the model REACHES for the tool without
   being told (the trigger line's first real test).

### D7 - What it does NOT do (v1 boundary)

The boundary keeps the parser honest - every exclusion is a place
where a "convenient" guess becomes a wrong number:

- **No units, currency, or percent-sign operator.** The model
  writes `/100` for percent (postfix `%` would collide with modulo
  naming and invite `50% * 80` ambiguity). No unit conversion ever
  rides the arithmetic path.
- **No big-decimal / arbitrary precision.** IEEE-754 double only;
  the `display`/`value` pair is the honesty mechanism. Arbitrary
  precision (bigint rationals, decimal.js) is a v2 conversation
  with its own QA story, and 12-sig-fig display covers real
  arithmetic needs.
- **No variables, memory, or assignment.** One expression in, one
  value out; state lives in the conversation. No `x =`, no `ans`.
- **No trig, hyperbolic, factorial, or complex numbers.**
  `sqrt(-1)` is a domain error, never `i`. Factorial needs a gamma
  precision story; trig needs a unit decision. Each is a deliberate
  future D2 extension, not an oversight.
- **No comparison/logical operators, no conditionals.** The tool
  returns numbers; booleans are the model's job.
- **No integer mode.** Integers are doubles that print bare.
- **No agent toolboxes in v1** (D5); no MCP exposure; no formatArgs
  pretty-printer (generic JSON detail is fine for one number).

## MILESTONES

- **M1 - Evaluator + the hard table.**
  `supabase/functions/_shared/math-eval.ts` (pure, throw-free
  result union) + `tests/math-eval.test.ts` with every table row
  from D6 green. No wiring yet; the module is testable standalone.
  Tests are written WITH (not after) the module - this plan is the
  coverage list.
- **M2 - Tool wiring.** `src/lib/tools/math.schema.ts`,
  `supabase/functions/venice/tools/math.ts` (registerTool + barrel
  import + `alwaysOnToolbox` member),
  `supabase/functions/tests/math.test.ts`. Gate green: `mise run
  check` end to end (vitest + Deno islands both pin the new
  surface).
- **M3 - Docs + QA use case.** docs/dev/tools.md (always-on member
  bullet + Files entry), docs/user/ touch for the new capability,
  `docs/qa/use-cases/math-tool.md` written and EXECUTED against the
  dev stack with a results row (the completion-sweep requirement;
  the live "does the model reach for it" probe lives here).

## RISKS

- **The model does not reach for the tool** - the failure mode the
  tool exists to fix, inverted. Mitigation: the trigger line in the
  description + the shortDescription catalog entry; the M3 use case
  probes it live. If the model still mental-maths, the fix is a
  catalog/trigger tweak in the schema description, not a new prompt
  block. Precedent: trigger teaching verified live in the skills
  feature - abstract category distinctions fail at trigger time,
  concrete triggers work (docs/dev/plans/feedback-reports-plan.md:92-106,
  citing the followups toolbox description as the working example,
  src/lib/tools/index.ts:412-423).
- **12-sig-fig display rounds a legitimately different 13th digit.**
  Documented behavior; `value` carries the raw double and the
  reporting rule says "approximately" when they visibly differ.
- **Modulo/round semantics surprise the model once.** The schema
  description states both explicitly; the QA table pins them.
- **Display exponent form** (`1e+21`) is JS notation, not
  textbook notation. Cosmetic, deterministic, tested.

## VERIFICATION

- `mise run check` green on the worktree (both gated test islands -
  vitest + Deno - plus lint + build + knip).
- The D6 hard table green, including every position-bearing error
  message asserting kind AND position.
- Knip clean: the evaluator's exports all have consumers (the edge
  tool + both test islands); `MATH_EXPRESSION_MAX_CHARS` is read by
  the parser in its one `_shared` home and imported by the schema
  from there.
- QA use case executed against the dev stack with an appended
  results row before reporting done.

## Round-1 verdicts (adjudicated; recorded so round 2 has provenance)

The round-1 fresh-context reviewer returned PASS-WITH-FIXES (no
blockers). Its seven should-fixes and cheap nits are folded into
the sections above; its five flagged items were adjudicated as
follows:

1. **`round` ties: KEEP half-away-from-zero.** Banker's rounding
   stays rejected; school convention is what the model should
   report.
2. **Literal grammar: ACCEPT `.5`** (leading-dot decimals parse,
   D1 + the QA Literals row); **`1.` stays rejected** - digits are
   optional BEFORE the dot, required AFTER it, which reads clean
   and still catches the trailing-dot typo.
3. **min/max one-arg: KEEP the arity error.** A one-arg min is a
   model mistake worth surfacing, not an identity to paper over.
4. **Agent adoption: STAYS EXCLUDED in v1.** Deliberate omission;
   one line per toolbox if a background agent later needs
   arithmetic.
5. **Overflow assertions: kind + position + message SHAPE** (not
   the full sentence); the property block's overflow guard asserts
   the same triple.
