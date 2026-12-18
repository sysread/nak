/**
 * The hard table for the strict math evaluator
 * (supabase/functions/_shared/math-eval.ts), per the plan's D6:
 * docs/dev/plans/math-tool-plan.md. Every error row asserts the
 * exact message per the D3 table (`math: ` prefix included), except
 * overflow rows, which assert kind + position + message shape.
 * Written BEFORE the module existed (tests-first): the suite failed
 * on the missing import until the parser was implemented to green.
 */
import { describe, it, expect } from 'vitest';
import {
  evaluateMath,
  MATH_EXPRESSION_MAX_CHARS,
} from '$shared/math-eval';

type Ok = { value: number; display: string };
type Fail = { kind: string; message: string; position: number };

function ok(expr: string): Ok {
  const r = evaluateMath(expr);
  if (!r.ok) {
    throw new Error(
      `expected ok for ${JSON.stringify(expr)}, got ${r.kind}: ${r.message}`,
    );
  }
  return { value: r.value, display: r.display };
}

function fail(expr: string): Fail {
  const r = evaluateMath(expr);
  if (r.ok) {
    throw new Error(
      `expected failure for ${JSON.stringify(expr)}, got ${r.value}`,
    );
  }
  return r;
}

const AVAILABLE = 'pi, e, sqrt, abs, min, max, round, floor, ceil, ln, log10, exp';

describe('precedence', () => {
  it('1+2*3 = 7', () => expect(ok('1+2*3').value).toBe(7));
  it('(1+2)*3 = 9', () => expect(ok('(1+2)*3').value).toBe(9));
  it('10/4 = 2.5', () => expect(ok('10/4').value).toBe(2.5));
  it('2+3*4-5/2 = 11.5', () => expect(ok('2+3*4-5/2').value).toBe(11.5));
  it('-2^2 = -4 (^ binds tighter than the leading minus)', () =>
    expect(ok('-2^2').value).toBe(-4));
});

describe('associativity', () => {
  it('2^3^2 = 512 (right-assoc ^)', () => expect(ok('2^3^2').value).toBe(512));
  it('2^2^3 = 256', () => expect(ok('2^2^3').value).toBe(256));
  it('1-2-3 = -4 (left-assoc -)', () => expect(ok('1-2-3').value).toBe(-4));
  it('24/4/2 = 3 (left-assoc /)', () => expect(ok('24/4/2').value).toBe(3));
  it('-2^-3 = -0.125', () => expect(ok('-2^-3').value).toBe(-0.125));
});

describe('unary minus chains and unary plus', () => {
  it('--2 = 2', () => expect(ok('--2').value).toBe(2));
  it('-+-2 = 2', () => expect(ok('-+-2').value).toBe(2));
  it('2*-3 = -6', () => expect(ok('2*-3').value).toBe(-6));
  it('2--3 = 5', () => expect(ok('2--3').value).toBe(5));
  it('+2 = 2', () => expect(ok('+2').value).toBe(2));
});

describe('division by zero (position = the zero operand)', () => {
  it('1/0 errors at position 3', () => {
    const r = fail('1/0');
    expect(r.kind).toBe('division by zero');
    expect(r.position).toBe(3);
    expect(r.message).toBe('math: division by zero at position 3');
  });
  it('0/0 errors (NaN is never a value)', () => {
    const r = fail('0/0');
    expect(r.kind).toBe('division by zero');
    expect(r.position).toBe(3);
  });
  it('1/(2-2) errors at the group start (position 3)', () => {
    const r = fail('1/(2-2)');
    expect(r.kind).toBe('division by zero');
    expect(r.position).toBe(3);
  });
  it('5%(3-3) errors (modulo by zero)', () => {
    const r = fail('5%(3-3)');
    expect(r.kind).toBe('division by zero');
    expect(r.position).toBe(3);
  });
  it('0^-1 is a division by zero at the zero left operand', () => {
    const r = fail('0^-1');
    expect(r.kind).toBe('division by zero');
    expect(r.position).toBe(1);
  });
});

describe('domain errors', () => {
  it('sqrt(-1) names the domain and the value', () => {
    const r = fail('sqrt(-1)');
    expect(r.kind).toBe('domain error');
    expect(r.position).toBe(1);
    expect(r.message).toBe('math: domain error at position 1: sqrt requires x >= 0, got -1');
  });
  it('sqrt(0-1) errors at the function name', () => {
    const r = fail('sqrt(0-1)');
    expect(r.kind).toBe('domain error');
    expect(r.position).toBe(1);
  });
  it('ln(0) errors', () => {
    const r = fail('ln(0)');
    expect(r.kind).toBe('domain error');
    expect(r.message).toContain('ln requires x > 0, got 0');
  });
  it('ln(-1) errors', () => expect(fail('ln(-1)').kind).toBe('domain error'));
  it('log10(0) errors', () => expect(fail('log10(0)').kind).toBe('domain error'));
  it('sqrt(abs(-4)) = 2 (abs rescues the domain)', () =>
    expect(ok('sqrt(abs(-4))').value).toBe(2));
  it('sqrt(abs(0)-1) errors', () =>
    expect(fail('sqrt(abs(0)-1)').kind).toBe('domain error'));
  it('(-2)^0.5 is a domain error at the ^ (negative base, non-integer exponent)', () => {
    const r = fail('(-2)^0.5');
    expect(r.kind).toBe('domain error');
    expect(r.position).toBe(5);
  });
});

describe('float precision boundaries', () => {
  it('0.1+0.2: value is the exact double, display is 0.3 (both asserted)', () => {
    const r = ok('0.1+0.2');
    expect(r.value).toBe(0.30000000000000004);
    expect(r.display).toBe('0.3');
  });
  it('sqrt(2)*sqrt(2) displays 2', () => {
    const r = ok('sqrt(2)*sqrt(2)');
    expect(r.display).toBe('2');
    expect(r.value).toBe(2.0000000000000004);
  });
  it('1/3*3 displays 1', () => expect(ok('1/3*3').display).toBe('1'));
  it('2^53+1 drifts to 2^53 - both fields asserted (13th-digit display drift)', () => {
    const r = ok('2^53+1');
    expect(r.value).toBe(9007199254740992);
    expect(r.value).toBe(2 ** 53);
    expect(r.display).toBe('9007199254740000');
  });
  it('2^53 has the same value and display (the drift row teaching)', () => {
    const r = ok('2^53');
    expect(r.value).toBe(9007199254740992);
    expect(r.display).toBe('9007199254740000');
  });
  it('2^39 prints bare (below the 12-digit display threshold)', () => {
    const r = ok('2^39');
    expect(r.value).toBe(549755813888);
    expect(r.display).toBe('549755813888');
  });
});

describe('literals', () => {
  it('.5 = 0.5 (accepted)', () => expect(ok('.5').value).toBe(0.5));
  it('1. is a parse error (trailing dot)', () => {
    const r = fail('1.');
    expect(r.kind).toBe('parse error');
    expect(r.message).toContain('expected digits after the decimal point');
  });
  it('1e9 = 1000000000', () => expect(ok('1e9').value).toBe(1000000000));
  it('1.5e-3 = 0.0015', () => expect(ok('1.5e-3').value).toBe(0.0015));
  it('2E3 = 2000', () => expect(ok('2E3').value).toBe(2000));
  it('.5e2 = 50', () => expect(ok('.5e2').value).toBe(50));
});

describe('overflow (never Infinity, never NaN)', () => {
  it('1e308*10 overflows at the * (kind + position + shape)', () => {
    const r = fail('1e308*10');
    expect(r.kind).toBe('overflow');
    expect(r.position).toBe(6);
    expect(r.message).toMatch(/^math: overflow at position 6: \* produced/);
    expect(r.message).toContain('beyond the double range');
  });
  it('10^400 overflows at the ^', () => {
    const r = fail('10^400');
    expect(r.kind).toBe('overflow');
    expect(r.position).toBe(3);
  });
  it('exp(1000) overflows at the function name', () => {
    const r = fail('exp(1000)');
    expect(r.kind).toBe('overflow');
    expect(r.position).toBe(1);
  });
  it('1e400 is a lex-time parse error (literal beyond the double range)', () => {
    const r = fail('1e400');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(1);
    expect(r.message).toContain('exceeds the double range');
  });
  it('1e308 alone succeeds', () => {
    const r = ok('1e308');
    expect(r.value).toBe(1e308);
    expect(r.display).toBe('1e+308');
  });
});

describe('limits', () => {
  it('a 501-char expression hits the module-level length limit (exact message)', () => {
    const long = '1' + '*2'.repeat(250);
    expect(long.length).toBe(501);
    const r = fail(long);
    expect(r.kind).toBe('limit error');
    expect(r.position).toBe(1);
    expect(r.message).toBe(
      `math: limit error at position 1: expression exceeds ${MATH_EXPRESSION_MAX_CHARS} characters`,
    );
  });
  it('a 500-char expression is accepted (boundary)', () => {
    const boundary = '1234567890+'.repeat(45) + '12345';
    expect(boundary.length).toBe(500);
    expect(evaluateMath(boundary).ok).toBe(true);
  });
  it('51-deep grouping parens hit the depth limit at the 51st (', () => {
    const r = fail('('  .repeat(51) + '1' + ')'.repeat(51));
    expect(r.kind).toBe('limit error');
    expect(r.position).toBe(51);
  });
  it('50-deep grouping parens succeed', () => {
    const r = ok('('.repeat(50) + '1' + ')'.repeat(50));
    expect(r.value).toBe(1);
  });
  it('call parens count toward the same depth counter', () => {
    const r = fail('sqrt('.repeat(51) + '1' + ')'.repeat(51));
    expect(r.kind).toBe('limit error');
  });
  it('the schema cap and the module cap agree', () =>
    expect(MATH_EXPRESSION_MAX_CHARS).toBe(500));
});

describe('malformed input with positions', () => {
  it('2pi: exact D3 teaching message', () => {
    const r = fail('2pi');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(2);
    expect(r.message).toBe(
      'math: parse error at position 2: implicit multiplication is not supported - write an explicit operator (2*pi, not 2pi)',
    );
  });
  it('2(3+4): implicit multiplication at the (', () => {
    const r = fail('2(3+4)');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(2);
    expect(r.message).toContain('implicit multiplication is not supported');
  });
  it('(1+2)(3+4): implicit multiplication at the second (', () => {
    const r = fail('(1+2)(3+4)');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(6);
  });
  it('1 2: adjacent values, exact message says write 1*2', () => {
    const r = fail('1 2');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(3);
    expect(r.message).toBe(
      'math: parse error at position 3: expected an operator between values - write 1*2',
    );
  });
  it('pi(2): a constant is not callable', () => {
    const r = fail('pi(2)');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(1);
    expect(r.message).toContain("'pi' is a constant, not a function");
  });
  it('1+ : unexpected end', () => {
    const r = fail('1+');
    expect(r.kind).toBe('parse error');
    expect(r.message).toContain('unexpected end of expression');
  });
  it('(1+2: unbalanced open paren', () => {
    const r = fail('(1+2');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(5);
  });
  it('1,2: comma outside an argument list', () => {
    const r = fail('1,2');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(2);
  });
  it('1.2.3: parse error (adjacent numbers after the split)', () => {
    const r = fail('1.2.3');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(4);
  });
  it('1e: expected digits in the exponent', () => {
    const r = fail('1e');
    expect(r.kind).toBe('parse error');
    expect(r.message).toContain('expected digits in the exponent');
  });
  it('1e+: same, with a dangling sign', () => {
    const r = fail('1e+');
    expect(r.kind).toBe('parse error');
    expect(r.message).toContain('expected digits in the exponent');
  });
  it('$: unexpected character', () => {
    const r = fail('$');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(1);
  });
  it('2;3: unexpected character at the ;', () => {
    const r = fail('2;3');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(2);
  });
  it('newline: rejected (one expression per call)', () => {
    const r = fail('1\n2');
    expect(r.kind).toBe('parse error');
    expect(r.position).toBe(2);
  });
  it('PI: exact did-you-mean teaching message', () => {
    const r = fail('PI');
    expect(r.kind).toBe('unknown identifier');
    expect(r.position).toBe(1);
    expect(r.message).toBe(
      `math: unknown identifier at position 1: 'PI' - did you mean 'pi'? available: ${AVAILABLE}`,
    );
  });
  it('x: unknown identifier lists the available names (no suggestion)', () => {
    const r = fail('x');
    expect(r.kind).toBe('unknown identifier');
    expect(r.position).toBe(1);
    expect(r.message).toBe(
      `math: unknown identifier at position 1: 'x' - available: ${AVAILABLE}`,
    );
  });
  it('log(2): the ambiguous base name is rejected, not guessed', () => {
    const r = fail('log(2)');
    expect(r.kind).toBe('unknown identifier');
    expect(r.message).not.toContain('did you mean');
    expect(r.message).toContain('log10');
  });
  it('sqrt 2: a function name requires parentheses', () => {
    const r = fail('sqrt 2');
    expect(r.kind).toBe('parse error');
    expect(r.message).toContain("expected '(' after 'sqrt'");
  });
  it('empty input is a parse error, not a crash', () => {
    const r = fail('');
    expect(r.kind).toBe('parse error');
  });
});

describe('modulo semantics pin (JS remainder: sign follows the dividend)', () => {
  it('-7%3 = -1', () => expect(ok('-7%3').value).toBe(-1));
  it('7%-3 = 1', () => expect(ok('7%-3').value).toBe(1));
  it('-7%-3 = -1', () => expect(ok('-7%-3').value).toBe(-1));
});

describe('round semantics pin (half away from zero, NOT Math.round)', () => {
  it('round(2.5) = 3', () => expect(ok('round(2.5)').value).toBe(3));
  it('round(-2.5) = -3 (Math.round would give -2)', () =>
    expect(ok('round(-2.5)').value).toBe(-3));
  it('round(0.5) = 1', () => expect(ok('round(0.5)').value).toBe(1));
  it('round(-0.5) = -1', () => expect(ok('round(-0.5)').value).toBe(-1));
  it('round(2.4) = 2', () => expect(ok('round(2.4)').value).toBe(2));
});

describe('known-answer corpus', () => {
  const rows: Array<[string, number]> = [
    ['2^3^2', 512],
    ['(2+3)*(4-1)', 15],
    ['2+3*4^2', 50],
    ['sqrt(16)+2^5', 36],
    ['abs(-7)-3', 4],
    ['min(3, 1, 2)', 1],
    ['max(-5, -2, -10)', -2],
    ['round(2.7)+floor(2.9)+ceil(2.1)', 8],
    ['ln(exp(1))', 1],
    ['log10(1000)', 3],
    ['(1+2)*(3+4)/(5-3)', 10.5],
    ['-(3-5)^2', -4],
    ['2^-2', 0.25],
    ['1e2+1', 101],
    ['0.5*4', 2],
    ['(2^10)/(2^5)', 32],
    ['exp(0)', 1],
    ['abs(3-9)', 6],
    ['min(2^10, 10^3)', 1000],
    ['sqrt(2)^2', 2.0000000000000004],
  ];
  for (const [expr, expected] of rows) {
    it(`${expr} = ${expected}`, () => expect(ok(expr).value).toBe(expected));
  }
  it('pi and e carry full double precision', () => {
    expect(ok('pi').value).toBe(Math.PI);
    expect(ok('e').value).toBe(Math.E);
    expect(ok('pi*2').value).toBe(Math.PI * 2);
  });
});

describe('property block (seeded, deterministic)', () => {
  // mulberry32: small, fast, seedable - same sequence every run.
  function mulberry32(seed: number): () => number {
    let a = seed;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Magnitudes from 1e-20 to ~1e290: wide enough that * and /
  // overflow naturally, so the overflow guard is exercised, not
  // decorative.
  function randomDouble(rand: () => number): number {
    const exp = Math.floor(rand() * 310) - 20;
    const mantissa = rand() * 2 - 1;
    return mantissa * 10 ** exp;
  }

  const OPS = ['+', '-', '*', '/'] as const;

  it('eval(expr) matches the native double op, and display re-parses to 12 sig figs', () => {
    const rand = mulberry32(0x5eed);
    let compared = 0;
    let overflowed = 0;
    for (let i = 0; i < 200; i++) {
      const a = randomDouble(rand);
      let b = randomDouble(rand);
      if (b === 0) b = 1; // avoid 0-division noise in the generator
      const op = OPS[Math.floor(rand() * OPS.length)];
      const expr = `(${String(a)}) ${op} (${String(b)})`;
      const native =
        op === '+' ? a + b
        : op === '-' ? a - b
        : op === '*' ? a * b
        : a / b;

      const r = evaluateMath(expr);
      if (!Number.isFinite(native)) {
        // Overflow guard: the tool must refuse what the doubles
        // refuse - never compared against a fabricated value.
        expect(r.ok).toBe(false);
        if (!r.ok) {
          expect(r.kind).toBe('overflow');
          expect(r.position).toBeGreaterThanOrEqual(1);
        }
        overflowed++;
        continue;
      }
      expect(r.ok).toBe(true);
      if (!r.ok) return; // narrowed above; unreachable
      expect(r.value).toBe(native);

      // The display round-trip: re-parse the display string and
      // require agreement to 12 significant digits.
      const re = evaluateMath(r.display);
      expect(re.ok).toBe(true);
      if (!re.ok) return;
      const tolerance = Math.abs(native) * 5e-12 || 5e-12;
      expect(Math.abs(re.value - native)).toBeLessThanOrEqual(tolerance);
      compared++;
    }
    // The generator must actually exercise both branches.
    expect(compared).toBeGreaterThan(150);
    expect(overflowed).toBeGreaterThan(0);
  });
});
