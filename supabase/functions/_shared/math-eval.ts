// Strict arithmetic expression evaluator, shared browser+edge via
// the $shared alias - the cooklang-parse precedent: the spec is
// small and stable enough that a dependency-free inline parser is
// cheaper to reason about than tracking a third-party evaluator.
// Pure: no imports, no I/O, never throws - evaluateMath returns a
// result union and the caller (the venice `math` tool) converts
// failures to thrown single-line errors that become the tool result
// the model reads.
//
// The core contract (feedback report d9aa15e2): validate the
// grammar FULLY before any arithmetic runs - parsing builds an AST
// first, then a separate pass evaluates it, so a domain error can
// never mask a trailing syntax error ("sqrt(-1) + 2pi" reports the
// parse error). Every failure carries a kind, a 1-based position
// into the submitted string, and a single-line message that teaches
// the fix. The evaluator never produces Infinity or NaN: a
// non-finite intermediate is an `overflow` error naming the
// operator that produced it, because a tool result that says
// "Infinity" is a confidently-wrong-number emission waiting to
// happen.

// One source of truth for the expression cap: the wire schema
// (src/lib/tools/math.schema.ts) imports this constant for its
// maxLength, and the length gate below reads it. The chat path's
// validateToolArgs intercepts over-long and empty input from the
// schema bounds before execute() runs; this check is module-level
// defense in depth for direct callers.
export const MATH_EXPRESSION_MAX_CHARS = 500;

// Nesting limit: counts currently-open parentheses (grouping and
// call parens alike) during the descent. Each open paren adds a
// constant number of descent frames, so this bounds the parser's
// own recursion depth against hostile deep-nesting input.
export const MAX_PAREN_DEPTH = 50;

export type MathErrorKind =
  | 'parse error'
  | 'unknown identifier'
  | 'arity error'
  | 'division by zero'
  | 'domain error'
  | 'overflow'
  | 'limit error';

export type MathFailure = {
  ok: false;
  kind: MathErrorKind;
  position: number;
  message: string;
};

export type MathSuccess = {
  ok: true;
  value: number;
  display: string;
};

export type MathResult = MathSuccess | MathFailure;

function failure(
  kind: MathErrorKind,
  position: number,
  explanation: string,
): MathFailure {
  // Division by zero carries no explanation clause - the kind and
  // position say it all.
  const suffix = explanation ? `: ${explanation}` : '';
  return {
    ok: false,
    kind,
    position,
    message: `math: ${kind} at position ${position}${suffix}`,
  };
}

// 12 significant digits: past the noise floor of ordinary double
// arithmetic (the binary-representation dust in 0.1+0.2 starts
// around the 17th digit) but short of the ~16-digit exact double
// ceiling, so genuine drift still shows in the raw `value`.
function formatDisplay(value: number): string {
  return String(Number(value.toPrecision(12)));
}

// ----------------------------------------------------------------
// Functions and constants (the whole v1 surface; see the plan D2)
// ----------------------------------------------------------------

type FnSpec = {
  minArgs: number;
  maxArgs: number | null; // null = variadic, unbounded
  // Returns the domain-error explanation, or null when every
  // argument is in domain.
  domain?: (args: number[]) => string | null;
  apply: (args: number[]) => number;
};

function roundHalfAwayFromZero(x: number): number {
  // Deliberately NOT Math.round, which rounds half toward
  // +Infinity (Math.round(-2.5) === -2). School convention:
  // halves round away from zero.
  const sign = x < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(x));
}

const FUNCTIONS: Record<string, FnSpec> = {
  sqrt: {
    minArgs: 1,
    maxArgs: 1,
    domain: ([x]) =>
      x >= 0 ? null : `sqrt requires x >= 0, got ${x}`,
    apply: ([x]) => Math.sqrt(x),
  },
  abs: { minArgs: 1, maxArgs: 1, apply: ([x]) => Math.abs(x) },
  min: { minArgs: 2, maxArgs: null, apply: (a) => Math.min(...a) },
  max: { minArgs: 2, maxArgs: null, apply: (a) => Math.max(...a) },
  round: { minArgs: 1, maxArgs: 1, apply: ([x]) => roundHalfAwayFromZero(x) },
  floor: { minArgs: 1, maxArgs: 1, apply: ([x]) => Math.floor(x) },
  ceil: { minArgs: 1, maxArgs: 1, apply: ([x]) => Math.ceil(x) },
  ln: {
    minArgs: 1,
    maxArgs: 1,
    domain: ([x]) => (x > 0 ? null : `ln requires x > 0, got ${x}`),
    apply: ([x]) => Math.log(x),
  },
  log10: {
    minArgs: 1,
    maxArgs: 1,
    domain: ([x]) => (x > 0 ? null : `log10 requires x > 0, got ${x}`),
    apply: ([x]) => Math.log10(x),
  },
  exp: { minArgs: 1, maxArgs: 1, apply: ([x]) => Math.exp(x) },
};

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

// The available-names list in unknown-identifier messages - the D2
// table order (constants, then functions), so tests and messages
// agree.
const AVAILABLE_NAMES = Object.keys(CONSTANTS)
  .concat(Object.keys(FUNCTIONS))
  .join(', ');

// ----------------------------------------------------------------
// Lexer
// ----------------------------------------------------------------

type Tok =
  | { t: 'num'; pos: number; text: string; num: number }
  | { t: 'ident'; pos: number; text: string }
  | { t: 'op'; pos: number; text: string }
  | { t: 'lparen'; pos: number }
  | { t: 'rparen'; pos: number }
  | { t: 'comma'; pos: number };

function isDigit(c: string): boolean {
  return c >= '0' && c <= '9';
}

// NUMBER := (digit+ '.' digit+ | '.' digit+ | digit+)
//           ([eE] ('+'|'-')? digit+)?
// Leading digit optional (.5 parses); trailing dot alone is an
// error (2.5 yes, 2. no). A literal whose magnitude is not
// representable (1e400) is a parse error here, before any operator
// could silently turn it into Infinity.
function lexNumber(src: string, start: number): { tok: Tok; next: number } | MathFailure {
  let i = start;
  let sawDigits = false;
  while (i < src.length && isDigit(src[i])) {
    i++;
    sawDigits = true;
  }
  if (src[i] === '.') {
    const dotPos = i + 1; // 1-based position of the dot
    i++;
    let fracDigits = 0;
    while (i < src.length && isDigit(src[i])) {
      i++;
      fracDigits++;
    }
    if (fracDigits === 0) {
      return failure(
        'parse error',
        dotPos,
        'expected digits after the decimal point',
      );
    }
  } else if (!sawDigits) {
    // Can only happen via the '.' entry point: '.' with no digit
    // after it.
    return failure(
      'parse error',
      start + 1,
      'expected digits after the decimal point',
    );
  }
  if (src[i] === 'e' || src[i] === 'E') {
    const expPos = i + 1;
    i++;
    if (src[i] === '+' || src[i] === '-') i++;
    let expDigits = 0;
    while (i < src.length && isDigit(src[i])) {
      i++;
      expDigits++;
    }
    if (expDigits === 0) {
      return failure('parse error', expPos, 'expected digits in the exponent');
    }
  }
  const text = src.slice(start, i);
  const num = parseFloat(text);
  if (!Number.isFinite(num)) {
    return failure(
      'parse error',
      start + 1,
      `literal ${text} exceeds the double range`,
    );
  }
  return { tok: { t: 'num', pos: start + 1, text, num }, next: i };
}

function tokenize(src: string): Tok[] | MathFailure {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    if (c === '\n' || c === '\r') {
      return failure(
        'parse error',
        i + 1,
        'unexpected character (newline - one expression per call)',
      );
    }
    if (isDigit(c) || c === '.') {
      const r = lexNumber(src, i);
      if ('ok' in r) return r;
      toks.push(r.tok);
      i = r.next;
      continue;
    }
    if (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z') {
      let j = i + 1;
      while (j < src.length && /[a-zA-Z0-9]/.test(src[j])) j++;
      toks.push({ t: 'ident', pos: i + 1, text: src.slice(i, j) });
      i = j;
      continue;
    }
    if ('+-*/%^'.includes(c)) {
      toks.push({ t: 'op', pos: i + 1, text: c });
      i++;
      continue;
    }
    if (c === '(') {
      toks.push({ t: 'lparen', pos: i + 1 });
      i++;
      continue;
    }
    if (c === ')') {
      toks.push({ t: 'rparen', pos: i + 1 });
      i++;
      continue;
    }
    if (c === ',') {
      toks.push({ t: 'comma', pos: i + 1 });
      i++;
      continue;
    }
    return failure('parse error', i + 1, `unexpected character '${c}'`);
  }
  return toks;
}

// ----------------------------------------------------------------
// Parser (recursive descent -> AST; grammar in the plan D1)
// ----------------------------------------------------------------

type Node =
  | { t: 'num'; v: number; pos: number }
  | { t: 'const'; name: string; pos: number }
  | { t: 'neg'; e: Node; pos: number }
  // Grouping parens: an identity wrapper whose pos is the '(' - so
  // a grouped operand reports the group's start, not its first
  // inner token (`1/(2-2)` points at char 3, the '(').
  | { t: 'group'; e: Node; pos: number }
  | { t: 'bin'; op: string; l: Node; r: Node; opPos: number }
  | { t: 'call'; name: string; args: Node[]; pos: number };

// expr   := term (('+'|'-') term)*      term  := unary (('*'|'/'|'%') unary)*
// unary  := ('-'|'+') unary | power     power := atom ('^' unary)?
// atom   := NUMBER | IDENT | IDENT '(' args ')' | '(' expr ')'
//
// ^ is RIGHT-associative structurally: power recurses into unary
// for its right operand, so 2^3^2 groups as 2^(3^2). A leading
// unary minus parses through `unary` (looser than ^ on its left:
// -2^2 = -(2^2)), while the exponent position accepts a full
// `unary`, so 2^-3 works.
//
// Every parse function returns Node | MathFailure; the `'ok' in x`
// test discriminates (nodes have no `ok` key).
class Parser {
  private toks: Tok[];
  private i = 0;
  private src: string;

  constructor(src: string, toks: Tok[]) {
    this.src = src;
    this.toks = toks;
  }

  private peek(): Tok | undefined {
    return this.toks[this.i];
  }

  private last(): Tok | undefined {
    return this.toks[this.i - 1];
  }

  private unexpectedEnd(): MathFailure {
    return failure(
      'parse error',
      this.src.length + 1,
      'unexpected end of expression',
    );
  }

  // After a value, the next token must be an operator or a
  // structural closer. A value-start token (number, identifier,
  // open paren) is juxtaposition - rejected with a teaching
  // message, never guessed (is `1/2x` (1/2)x or 1/(2x)? Strictly
  // ambiguous, so strictly rejected).
  private adjacencyError(stray: Tok): MathFailure {
    const prev = this.last();
    if (stray.t === 'num' && prev && prev.t === 'num') {
      return failure(
        'parse error',
        stray.pos,
        `expected an operator between values - write ${prev.text}*${stray.text}`,
      );
    }
    return failure(
      'parse error',
      stray.pos,
      'implicit multiplication is not supported - write an explicit operator (2*pi, not 2pi)',
    );
  }

  private startsValue(tok: Tok | undefined): boolean {
    return tok !== undefined &&
      (tok.t === 'num' || tok.t === 'ident' || tok.t === 'lparen');
  }

  parseExpression(depth: number): Node | MathFailure {
    let left = this.parseTerm(depth);
    if ('ok' in left) return left;
    for (;;) {
      const tok = this.peek();
      if (tok && tok.t === 'op' && (tok.text === '+' || tok.text === '-')) {
        this.i++;
        const right = this.parseTerm(depth);
        if ('ok' in right) return right;
        left = { t: 'bin', op: tok.text, l: left, r: right, opPos: tok.pos };
        continue;
      }
      if (this.startsValue(tok)) return this.adjacencyError(tok!);
      return left;
    }
  }

  private parseTerm(depth: number): Node | MathFailure {
    let left = this.parseUnary(depth);
    if ('ok' in left) return left;
    for (;;) {
      const tok = this.peek();
      if (tok && tok.t === 'op' && (tok.text === '*' || tok.text === '/' || tok.text === '%')) {
        this.i++;
        const right = this.parseUnary(depth);
        if ('ok' in right) return right;
        left = { t: 'bin', op: tok.text, l: left, r: right, opPos: tok.pos };
        continue;
      }
      if (this.startsValue(tok)) return this.adjacencyError(tok!);
      return left;
    }
  }

  private parseUnary(depth: number): Node | MathFailure {
    const tok = this.peek();
    if (tok && tok.t === 'op' && (tok.text === '-' || tok.text === '+')) {
      this.i++;
      const operand = this.parseUnary(depth);
      if ('ok' in operand) return operand;
      if (tok.text === '-') return { t: 'neg', e: operand, pos: tok.pos };
      return operand; // unary plus is the identity
    }
    return this.parsePower(depth);
  }

  private parsePower(depth: number): Node | MathFailure {
    const base = this.parseAtom(depth);
    if ('ok' in base) return base;
    const tok = this.peek();
    if (tok && tok.t === 'op' && tok.text === '^') {
      this.i++;
      const exp = this.parseUnary(depth); // right-assoc: exponent parses a full unary
      if ('ok' in exp) return exp;
      return { t: 'bin', op: '^', l: base, r: exp, opPos: tok.pos };
    }
    return base;
  }

  private parseAtom(depth: number): Node | MathFailure {
    const tok = this.peek();
    if (!tok) return this.unexpectedEnd();
    if (tok.t === 'num') {
      this.i++;
      return { t: 'num', v: tok.num, pos: tok.pos };
    }
    if (tok.t === 'lparen') {
      const limit = this.checkDepth(tok.pos, depth);
      if (limit) return limit;
      this.i++;
      const inner = this.parseExpression(depth + 1);
      if ('ok' in inner) return inner;
      const close = this.peek();
      if (!close) return this.unexpectedEnd();
      if (close.t !== 'rparen') {
        return failure('parse error', close.pos, `unexpected '${closeText(close)}'`);
      }
      this.i++;
      return { t: 'group', e: inner, pos: tok.pos };
    }
    if (tok.t === 'ident') {
      this.i++;
      const name = tok.text;
      if (name in CONSTANTS) {
        // A constant is not callable: pi(2) teaches the explicit
        // operator instead of silently becoming pi*2 (or a call).
        if (this.peek()?.t === 'lparen') {
          return failure(
            'parse error',
            tok.pos,
            `'${name}' is a constant, not a function - implicit multiplication is not supported (write ${name}*2)`,
          );
        }
        return { t: 'const', name, pos: tok.pos };
      }
      const fn = FUNCTIONS[name];
      if (fn) {
        const open = this.peek();
        if (!open) return this.unexpectedEnd();
        if (open.t !== 'lparen') {
          return failure(
            'parse error',
            open.pos,
            `expected '(' after '${name}'`,
          );
        }
        const limit = this.checkDepth(open.pos, depth);
        if (limit) return limit;
        this.i++;
        const args: Node[] = [];
        for (;;) {
          const arg = this.parseExpression(depth + 1);
          if ('ok' in arg) return arg;
          args.push(arg);
          const sep = this.peek();
          if (!sep) return this.unexpectedEnd();
          if (sep.t === 'comma') {
            this.i++;
            continue;
          }
          if (sep.t === 'rparen') {
            this.i++;
            break;
          }
          return failure('parse error', sep.pos, `unexpected '${closeText(sep)}'`);
        }
        if (args.length < fn.minArgs || (fn.maxArgs !== null && args.length > fn.maxArgs)) {
          const expected = fn.maxArgs === null
            ? `at least ${fn.minArgs} arguments`
            : fn.minArgs === fn.maxArgs
              ? `exactly ${fn.minArgs} argument${fn.minArgs === 1 ? '' : 's'}`
              : `${fn.minArgs} to ${fn.maxArgs} arguments`;
          return failure(
            'arity error',
            tok.pos,
            `${name} expects ${expected}, got ${args.length}`,
          );
        }
        return { t: 'call', name, args, pos: tok.pos };
      }
      // Unknown name - including case mismatches (the lexer takes
      // both cases precisely so 'PI' reaches this teaching error
      // instead of dying as an invalid-character lexer error).
      const lower = name.toLowerCase();
      const suggestion = Object.keys(FUNCTIONS)
        .concat(Object.keys(CONSTANTS))
        .find((n) => n.toLowerCase() === lower && n !== name);
      const suffix = suggestion
        ? ` - did you mean '${suggestion}'? available: ${AVAILABLE_NAMES}`
        : ` - available: ${AVAILABLE_NAMES}`;
      return failure(
        'unknown identifier',
        tok.pos,
        `'${name}'${suffix}`,
      );
    }
    return failure('parse error', tok.pos, `unexpected '${closeText(tok)}'`);
  }

  // Entering a grouping or call paren: the depth counter counts
  // currently-open parens. Exceeding the limit is a limit error at
  // the offending '('. Returns the failure, or null to proceed.
  private checkDepth(pos: number, depth: number): MathFailure | null {
    if (depth + 1 > MAX_PAREN_DEPTH) {
      return failure(
        'limit error',
        pos,
        `nesting exceeds ${MAX_PAREN_DEPTH} levels`,
      );
    }
    return null;
  }

  parse(): Node | MathFailure {
    if (this.toks.length === 0) return this.unexpectedEnd();
    const result = this.parseExpression(0);
    if ('ok' in result) return result;
    const tok = this.peek();
    if (tok) {
      return failure('parse error', tok.pos, `unexpected '${closeText(tok)}'`);
    }
    return result;
  }
}

function closeText(tok: Tok): string {
  if (tok.t === 'lparen') return '(';
  if (tok.t === 'rparen') return ')';
  if (tok.t === 'comma') return ',';
  return tok.text;
}

// ----------------------------------------------------------------
// Evaluator (second pass - the grammar is already validated)
// ----------------------------------------------------------------

// A node's start position in the source: where the div-zero
// convention points (the zero operand's first character).
function nodeStart(n: Node): number {
  switch (n.t) {
    case 'num':
      return n.pos;
    case 'const':
      return n.pos;
    case 'neg':
      return n.pos;
    case 'group':
      return n.pos;
    case 'bin':
      return nodeStart(n.l);
    case 'call':
      return n.pos;
  }
}

function evalNode(n: Node): { value: number } | MathFailure {
  switch (n.t) {
    case 'num':
      return { value: n.v };
    case 'const':
      return { value: CONSTANTS[n.name] };
    case 'group': {
      const inner = evalNode(n.e);
      if ('ok' in inner) return inner;
      return { value: inner.value };
    }
    case 'neg': {
      const inner = evalNode(n.e);
      if ('ok' in inner) return inner;
      // Negating a finite double cannot overflow.
      return { value: -inner.value };
    }
    case 'bin': {
      const l = evalNode(n.l);
      if ('ok' in l) return l;
      const r = evalNode(n.r);
      if ('ok' in r) return r;
      const a = l.value;
      const b = r.value;
      let v: number;
      switch (n.op) {
        case '+':
          v = a + b;
          break;
        case '-':
          v = a - b;
          break;
        case '*':
          v = a * b;
          break;
        case '/':
        case '%':
          // Position convention: the ZERO OPERAND's start (the
          // right operand here) - it is what the model needs to
          // see to fix `1/(2-2)`.
          if (b === 0) {
            return failure('division by zero', nodeStart(n.r), '');
          }
          v = n.op === '/' ? a / b : a % b;
          break;
        case '^': {
          // 0^-1 is division by zero wearing a hat: the zero
          // operand is the LEFT one here.
          if (a === 0 && b < 0) {
            return failure('division by zero', nodeStart(n.l), '');
          }
          // A negative base with a non-integer exponent is NaN in
          // IEEE - refused as a domain error rather than emitted.
          if (a < 0 && !Number.isInteger(b)) {
            return failure(
              'domain error',
              n.opPos,
              `^ of a negative base requires an integer exponent (got ${a}^${b})`,
            );
          }
          v = Math.pow(a, b);
          break;
        }
        default:
          return failure('parse error', n.opPos, `unknown operator '${n.op}'`);
      }
      if (!Number.isFinite(v)) {
        return failure(
          'overflow',
          n.opPos,
          `${n.op} produced a magnitude beyond the double range (~1.8e308)`,
        );
      }
      return { value: v };
    }
    case 'call': {
      const values: number[] = [];
      for (const arg of n.args) {
        const v = evalNode(arg);
        if ('ok' in v) return v;
        values.push(v.value);
      }
      const fn = FUNCTIONS[n.name];
      if (fn.domain) {
        const violation = fn.domain(values);
        if (violation) return failure('domain error', n.pos, violation);
      }
      const out = fn.apply(values);
      if (!Number.isFinite(out)) {
        return failure(
          'overflow',
          n.pos,
          `${n.name} produced a magnitude beyond the double range (~1.8e308)`,
        );
      }
      return { value: out };
    }
  }
}

// ----------------------------------------------------------------
// Entry point
// ----------------------------------------------------------------

export function evaluateMath(src: string): MathResult {
  if (src.length > MATH_EXPRESSION_MAX_CHARS) {
    return failure(
      'limit error',
      1,
      `expression exceeds ${MATH_EXPRESSION_MAX_CHARS} characters`,
    );
  }
  const toks = tokenize(src);
  if (!Array.isArray(toks)) return toks;
  const parsed = new Parser(src, toks).parse();
  if ('ok' in parsed) return parsed;
  const evaluated = evalNode(parsed);
  if ('ok' in evaluated) return evaluated;
  return {
    ok: true,
    value: evaluated.value,
    display: formatDisplay(evaluated.value),
  };
}
