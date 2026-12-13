import { z } from 'zod';
import { defineTool, ToolError, type Tool } from './tools';

/**
 * Exact arithmetic for the agent (Phase 7): a parser, so nothing is ever run as code (SECURITY
 * §7). Whole numbers stay exact however large they grow, up to `MAX_DIGITS` digits: sums,
 * products, powers, factorials, remainders, and divisions that come out even. Anything else is
 * worked out in floating point and given to 15 significant digits.
 */
export const CALCULATOR_LIMITS = {
  maxExpressionChars: 500,
  maxTokens: 300,
  /** Brackets, signs and powers nested this deep, at most. */
  maxDepth: 60,
  /** A whole-number result this long, at most. */
  maxDigits: 1000,
} as const;

type Value =
  | { readonly kind: 'int'; readonly value: bigint }
  | { readonly kind: 'float'; readonly value: number };

const int = (value: bigint): Value => ({ kind: 'int', value });
const magnitude = (x: bigint): bigint => (x < 0n ? -x : x);

function float(value: number): Value {
  if (Number.isNaN(value)) throw new ToolError('The result is not a number.');
  if (!Number.isFinite(value)) throw new ToolError('The result is too large to work out.');
  return { kind: 'float', value };
}

const asNumber = (value: Value): number =>
  value.kind === 'int' ? Number(value.value) : value.value;

type Token =
  | { readonly type: 'number'; readonly value: Value; readonly at: number }
  | { readonly type: 'name'; readonly name: string; readonly at: number }
  | { readonly type: 'op'; readonly op: string; readonly at: number };

const SYMBOLS: Readonly<Record<string, string>> = {
  '×': '*',
  '·': '*',
  '÷': '/',
  '−': '-',
  '–': '-',
  π: 'pi',
};

/** The expression as tokens: numbers, names and operators. */
function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  const pattern =
    /\s+|(\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(\*\*|[-+*/%^!(),])|(.)/gsu;
  for (const match of expression.matchAll(pattern)) {
    const [whole, number, name, op, other] = match;
    const at = match.index;
    if (number !== undefined) {
      tokens.push({ type: 'number', value: numberValue(number.replaceAll('_', '')), at });
    } else if (name !== undefined) {
      tokens.push({ type: 'name', name: name.toLowerCase(), at });
    } else if (op !== undefined) {
      tokens.push({ type: 'op', op: op === '**' ? '^' : op, at });
    } else if (other !== undefined) {
      const symbol = SYMBOLS[other];
      if (symbol === undefined) {
        throw new ToolError(
          `It can't read ${JSON.stringify(other)} at position ${String(at + 1)}.`,
        );
      }
      tokens.push(
        symbol === 'pi' ? { type: 'name', name: 'pi', at } : { type: 'op', op: symbol, at },
      );
    } else if (whole.trim() !== '') {
      throw new ToolError(`It can't read ${JSON.stringify(whole)}.`);
    }
    if (tokens.length > CALCULATOR_LIMITS.maxTokens)
      throw new ToolError('The expression is too long.');
  }
  return tokens;
}

function numberValue(text: string): Value {
  if (/^\d+$/.test(text)) return int(BigInt(text));
  return float(Number(text));
}

const TOO_MANY_DIGITS =
  `The result has more than ${String(CALCULATOR_LIMITS.maxDigits)} digits, ` + 'too many to show.';

/** A whole number of at most `maxDigits` digits, or a ToolError. */
function checked(value: bigint): Value {
  if (value.toString().replace('-', '').length > CALCULATOR_LIMITS.maxDigits) {
    throw new ToolError(TOO_MANY_DIGITS);
  }
  return int(value);
}

type Unary = (x: Value) => Value;

const viaFloat =
  (fn: (x: number) => number): Unary =>
  (x) =>
    float(fn(asNumber(x)));

const keepsInt =
  (whole: (x: bigint) => bigint, other: (x: number) => number): Unary =>
  (x) =>
    x.kind === 'int' ? int(whole(x.value)) : float(other(x.value));

const UNARY: Readonly<Record<string, Unary>> = {
  abs: keepsInt(magnitude, Math.abs),
  sign: keepsInt((x) => (x > 0n ? 1n : x < 0n ? -1n : 0n), Math.sign),
  floor: keepsInt((x) => x, Math.floor),
  ceil: keepsInt((x) => x, Math.ceil),
  trunc: keepsInt((x) => x, Math.trunc),
  sqrt: (x) => {
    if (asNumber(x) < 0) throw new ToolError('The square root of a negative number is not real.');
    if (x.kind === 'int') {
      const root = integerSqrt(x.value);
      if (root * root === x.value) return int(root);
    }
    return float(Math.sqrt(asNumber(x)));
  },
  cbrt: viaFloat(Math.cbrt),
  exp: viaFloat(Math.exp),
  ln: positive(Math.log),
  log10: positive(Math.log10),
  log2: positive(Math.log2),
  sin: viaFloat(Math.sin),
  cos: viaFloat(Math.cos),
  tan: viaFloat(Math.tan),
  asin: viaFloat(Math.asin),
  acos: viaFloat(Math.acos),
  atan: viaFloat(Math.atan),
  sinh: viaFloat(Math.sinh),
  cosh: viaFloat(Math.cosh),
  tanh: viaFloat(Math.tanh),
};

function positive(fn: (x: number) => number): Unary {
  return (x) => {
    if (!(asNumber(x) > 0)) throw new ToolError('A logarithm needs a number above 0.');
    return float(fn(asNumber(x)));
  };
}

const CONSTANTS: Readonly<Record<string, Value>> = {
  pi: { kind: 'float', value: Math.PI },
  e: { kind: 'float', value: Math.E },
  tau: { kind: 'float', value: 2 * Math.PI },
};

/** Functions with more than one argument, or a choice of how many. */
const MULTI = ['log', 'round', 'min', 'max', 'pow', 'gcd', 'lcm'] as const;

export const CALCULATOR_FUNCTIONS = [...Object.keys(UNARY), ...MULTI].sort();

function integerSqrt(value: bigint): bigint {
  if (value < 2n) return value;
  let x = BigInt(Math.floor(Math.sqrt(Number(value))));
  // Newton's method, from a close first guess, settles in a step or two.
  for (;;) {
    const next = (x + value / x) >> 1n;
    if (next >= x) {
      while (x * x > value) x -= 1n;
      while ((x + 1n) * (x + 1n) <= value) x += 1n;
      return x;
    }
    x = next;
  }
}

function add(a: Value, b: Value): Value {
  return a.kind === 'int' && b.kind === 'int'
    ? checked(a.value + b.value)
    : float(asNumber(a) + asNumber(b));
}

function subtract(a: Value, b: Value): Value {
  return a.kind === 'int' && b.kind === 'int'
    ? checked(a.value - b.value)
    : float(asNumber(a) - asNumber(b));
}

function multiply(a: Value, b: Value): Value {
  return a.kind === 'int' && b.kind === 'int'
    ? checked(a.value * b.value)
    : float(asNumber(a) * asNumber(b));
}

function divide(a: Value, b: Value): Value {
  if (asNumber(b) === 0) throw new ToolError('Division by zero.');
  if (a.kind === 'int' && b.kind === 'int' && a.value % b.value === 0n) {
    return int(a.value / b.value);
  }
  return float(asNumber(a) / asNumber(b));
}

/** The remainder after floored division: its sign is the divisor's, so -7 mod 3 is 2. */
function remainder(a: Value, b: Value): Value {
  if (asNumber(b) === 0) throw new ToolError('Division by zero.');
  if (a.kind === 'int' && b.kind === 'int') {
    const r = a.value % b.value;
    return int(r !== 0n && r < 0n !== b.value < 0n ? r + b.value : r);
  }
  const x = asNumber(a);
  const y = asNumber(b);
  return float(x - y * Math.floor(x / y));
}

function power(a: Value, b: Value): Value {
  if (a.kind === 'int' && b.kind === 'int' && b.value >= 0n) {
    const base = magnitude(a.value);
    // Checked before working it out, so 9^9^9 is refused rather than computed.
    const digits = base <= 1n ? 1 : Number(b.value) * Math.log10(Number(base));
    if (digits > CALCULATOR_LIMITS.maxDigits + 1) throw new ToolError(TOO_MANY_DIGITS);
    return checked(a.value ** b.value);
  }
  const result = Math.pow(asNumber(a), asNumber(b));
  if (Number.isNaN(result))
    throw new ToolError('A negative number to a fractional power is not real.');
  return float(result);
}

function factorial(a: Value): Value {
  if (a.kind !== 'int' || a.value < 0n) {
    throw new ToolError('A factorial (!) needs a whole number from 0 up.');
  }
  // 450! is the last with at most 1,000 digits; stopping early keeps a huge n from looping.
  if (a.value > 450n) throw new ToolError(TOO_MANY_DIGITS);
  let result = 1n;
  for (let n = 2n; n <= a.value; n++) result *= n;
  return checked(result);
}

function gcd(a: bigint, b: bigint): bigint {
  let x = magnitude(a);
  let y = magnitude(b);
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

function lcm(a: bigint, b: bigint): bigint {
  return a === 0n || b === 0n ? 0n : magnitude(a) * (magnitude(b) / gcd(a, b));
}

function wholeNumbers(name: string, values: readonly Value[]): bigint[] {
  return values.map((value) => {
    if (value.kind !== 'int') throw new ToolError(`${name} needs whole numbers.`);
    return value.value;
  });
}

function callMulti(name: (typeof MULTI)[number], args: readonly Value[]): Value {
  const count = (min: number, max: number) => {
    if (args.length < min || args.length > max) {
      const wanted = min === max ? String(min) : `${String(min)} to ${String(max)}`;
      throw new ToolError(`${name} takes ${wanted} arguments, not ${String(args.length)}.`);
    }
  };
  const [first, second] = args;
  switch (name) {
    case 'log': {
      count(1, 2);
      if (first === undefined) break;
      if (second === undefined) return positive(Math.log10)(first);
      if (!(asNumber(first) > 0) || !(asNumber(second) > 0) || asNumber(second) === 1) {
        throw new ToolError('A logarithm needs a number above 0, and a base above 0 other than 1.');
      }
      return float(Math.log(asNumber(first)) / Math.log(asNumber(second)));
    }
    case 'round': {
      count(1, 2);
      if (first === undefined) break;
      const digits = second === undefined ? 0 : asNumber(second);
      if (!Number.isInteger(digits) || digits < 0 || digits > 15) {
        throw new ToolError('round takes a number of decimal places from 0 to 15.');
      }
      if (first.kind === 'int') return first;
      const factor = 10 ** digits;
      return float(Math.round(first.value * factor) / factor);
    }
    case 'pow':
      count(2, 2);
      if (first === undefined || second === undefined) break;
      return power(first, second);
    case 'min':
    case 'max': {
      count(1, 50);
      const pick = (a: Value, b: Value) =>
        (name === 'min' ? asNumber(b) < asNumber(a) : asNumber(b) > asNumber(a)) ? b : a;
      return args.reduce(pick);
    }
    case 'gcd':
    case 'lcm': {
      count(2, 50);
      return checked(wholeNumbers(name, args).reduce(name === 'gcd' ? gcd : lcm));
    }
  }
  throw new ToolError(`${name} needs an argument.`);
}

/** A recursive-descent parser that works the value out as it reads. */
class Parser {
  private readonly tokens: readonly Token[];
  private position = 0;
  private depth = 0;

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  parse(): Value {
    if (this.tokens.length === 0) throw new ToolError('The expression is empty.');
    const value = this.sum();
    const next = this.peek();
    if (next !== undefined) throw new ToolError(this.unexpected(next));
    return value;
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private isOp(op: string): boolean {
    const token = this.peek();
    return token?.type === 'op' && token.op === op;
  }

  private nested<T>(read: () => T): T {
    this.depth += 1;
    if (this.depth > CALCULATOR_LIMITS.maxDepth)
      throw new ToolError('The expression is nested too deeply.');
    try {
      return read();
    } finally {
      this.depth -= 1;
    }
  }

  private sum(): Value {
    let value = this.product();
    for (;;) {
      if (this.isOp('+')) {
        this.position += 1;
        value = add(value, this.product());
      } else if (this.isOp('-')) {
        this.position += 1;
        value = subtract(value, this.product());
      } else {
        return value;
      }
    }
  }

  private product(): Value {
    let value = this.unary();
    for (;;) {
      const token = this.peek();
      const op =
        token?.type === 'op' ? token.op : token?.type === 'name' && token.name === 'mod' ? '%' : '';
      if (op === '*' || op === '/' || op === '%') {
        this.position += 1;
        const right = this.unary();
        value =
          op === '*'
            ? multiply(value, right)
            : op === '/'
              ? divide(value, right)
              : remainder(value, right);
      } else {
        return value;
      }
    }
  }

  private unary(): Value {
    return this.nested(() => {
      if (this.isOp('-')) {
        this.position += 1;
        return subtract(int(0n), this.unary());
      }
      if (this.isOp('+')) {
        this.position += 1;
        return this.unary();
      }
      const base = this.postfix();
      if (!this.isOp('^')) return base;
      this.position += 1;
      return power(base, this.unary());
    });
  }

  private postfix(): Value {
    let value = this.primary();
    while (this.isOp('!')) {
      this.position += 1;
      value = factorial(value);
    }
    return value;
  }

  private primary(): Value {
    const token = this.peek();
    if (token === undefined) throw new ToolError('The expression ends too soon.');
    this.position += 1;
    if (token.type === 'number') return token.value;
    if (token.type === 'op') {
      if (token.op !== '(') throw new ToolError(this.unexpected(token));
      const value = this.nested(() => this.sum());
      this.expect(')');
      return value;
    }
    const constant = CONSTANTS[token.name];
    if (constant !== undefined) return constant;
    const unary = UNARY[token.name];
    const multi = MULTI.find((name) => name === token.name);
    if (unary === undefined && multi === undefined) {
      throw new ToolError(
        `It doesn't know ${JSON.stringify(token.name)}. Its functions are ` +
          `${CALCULATOR_FUNCTIONS.join(', ')}, and its constants pi and e.`,
      );
    }
    this.expect('(');
    const args = this.arguments();
    if (multi !== undefined) return callMulti(multi, args);
    const [only] = args;
    if (args.length !== 1 || only === undefined || unary === undefined) {
      throw new ToolError(`${token.name} takes 1 argument, not ${String(args.length)}.`);
    }
    return unary(only);
  }

  private arguments(): Value[] {
    const args: Value[] = [];
    if (this.isOp(')')) {
      this.position += 1;
      return args;
    }
    for (;;) {
      args.push(this.nested(() => this.sum()));
      if (this.isOp(',')) {
        this.position += 1;
        continue;
      }
      this.expect(')');
      return args;
    }
  }

  private expect(op: string): void {
    const token = this.peek();
    if (token?.type === 'op' && token.op === op) {
      this.position += 1;
      return;
    }
    throw new ToolError(
      token === undefined
        ? `The expression ends where it needs ${JSON.stringify(op)}.`
        : this.unexpected(token),
    );
  }

  private unexpected(token: Token): string {
    const text =
      token.type === 'number' ? 'a number' : token.type === 'name' ? token.name : token.op;
    const hint =
      token.type === 'op' && token.op === ','
        ? ' Write numbers without commas (1000, not 1,000).'
        : token.type === 'number' || token.type === 'name' || token.op === '('
          ? ' Put an operator such as * between the parts.'
          : '';
    return `Unexpected ${JSON.stringify(text)} at position ${String(token.at + 1)}.${hint}`;
  }
}

/** A value as the calculator gives it: every digit of a whole number, else 15 significant. */
export function formatValue(value: Value): string {
  if (value.kind === 'int') return value.value.toString();
  const rounded = Number(value.value.toPrecision(15));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** Works an expression out, or throws a ToolError that says what is wrong with it. */
export function calculate(expression: string): string {
  if (expression.length > CALCULATOR_LIMITS.maxExpressionChars) {
    throw new ToolError('The expression is too long.');
  }
  return formatValue(new Parser(tokenize(expression)).parse());
}

const CalculatorArguments = z.strictObject({
  expression: z
    .string()
    .trim()
    .min(1)
    .max(CALCULATOR_LIMITS.maxExpressionChars)
    .describe('The expression, such as "48271 * 39119" or "sqrt(2) * (3 + 4)^2".'),
});

export const calculatorTool: Tool = defineTool({
  name: 'calculator',
  version: 1,
  description:
    'Works out arithmetic exactly. Use it for any calculation with more than a couple of ' +
    'small numbers, rather than working it out yourself. It knows + - * / ^ (power), mod, ! ' +
    `(factorial), brackets, the constants pi and e, and ${CALCULATOR_FUNCTIONS.join(', ')}. ` +
    'Angles are in radians; log is base 10 unless given a base, as in log(8, 2). For a ' +
    'percentage, multiply: 15% of 240 is 0.15 * 240. Whole numbers stay exact up to 1,000 ' +
    'digits.',
  permission: 'read_only',
  arguments: CalculatorArguments,
  timeoutMs: 1_000,
  maxResultChars: 2_000,
  maxRequests: 0,
  run: ({ expression }) => {
    const result = calculate(expression);
    return Promise.resolve({
      text: `${expression} = ${result}`,
      summary: `Calculated ${clipped(expression, 60)} = ${clipped(result, 40)}`,
      output: { expression, result },
    });
  },
});

function clipped(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
