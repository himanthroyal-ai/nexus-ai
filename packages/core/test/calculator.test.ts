import { describe, expect, it } from 'vitest';
import { calculate, calculatorTool, runTool } from '../src';

describe('calculate', () => {
  it.each([
    ['48271 * 39119', '1888313249'],
    ['2^100', '1267650600228229401496703205376'],
    ['30!', '265252859812191058636308480000000'],
    ['123456789012345678901234567890 * 987654321', '121932631124828532112482853211126352690'],
    ['10 / 4', '2.5'],
    ['12 / 4', '3'],
    ['1 / 3', '0.333333333333333'],
    ['0.1 + 0.2', '0.3'],
    ['2 + 3 * 4', '14'],
    ['(2 + 3) * 4', '20'],
    ['-2^2', '-4'],
    ['2^-1', '0.5'],
    ['2^3^2', '512'],
    ['2**10', '1024'],
    ['7 mod 3', '1'],
    ['-7 mod 3', '2'],
    ['7 % -3', '-2'],
    ['7.5 % 2', '1.5'],
    ['sqrt(16)', '4'],
    ['sqrt(2)', '1.4142135623731'],
    ['sqrt(10^40)', '100000000000000000000'],
    ['round(2.567, 2)', '2.57'],
    ['round(2.5)', '3'],
    ['log(1000)', '3'],
    ['log(8, 2)', '3'],
    ['ln(e)', '1'],
    ['min(3, 1, 2) + max(4, 9)', '10'],
    ['gcd(12, 18) * lcm(4, 6)', '72'],
    ['abs(-5) + floor(2.7) + ceil(0.2) + trunc(-1.9)', '7'],
    ['sign(-3)', '-1'],
    ['pow(3, 4)', '81'],
    ['pi', '3.14159265358979'],
    ['sin(pi / 2)', '1'],
    ['6 × 7', '42'],
    ['10 ÷ 4', '2.5'],
    ['5 − 3', '2'],
    ['2 * π', '6.28318530717959'],
    ['1e3 + 1', '1001'],
    ['1_000_000 * 3', '3000000'],
    ['.5 * 4', '2'],
    ['+3', '3'],
    ['0 * -1.5', '0'],
    ['SQRT(9)', '3'],
  ])('%s = %s', (expression, expected) => {
    expect(calculate(expression)).toBe(expected);
  });

  it.each([
    ['1 / 0', 'Division by zero.'],
    ['5 mod 0', 'Division by zero.'],
    ['sqrt(-1)', 'The square root of a negative number is not real.'],
    ['(-8)^(1/3)', 'A negative number to a fractional power is not real.'],
    ['log(0)', 'A logarithm needs a number above 0.'],
    ['log(8, 1)', 'A logarithm needs a number above 0, and a base above 0 other than 1.'],
    ['asin(2)', 'The result is not a number.'],
    ['10^400 * 1.5', 'The result is too large to work out.'],
    ['1,000 + 1', 'Write numbers without commas (1000, not 1,000).'],
    ['2(3)', 'Put an operator such as * between the parts.'],
    ['2 pi', 'Put an operator such as * between the parts.'],
    ['foo(2)', 'It doesn\'t know "foo". Its functions are'],
    ['(1 + 2', 'The expression ends where it needs ")".'],
    ['1 +', 'The expression ends too soon.'],
    ['1 + )', 'Unexpected ")" at position 5.'],
    ['$5', 'It can\'t read "$" at position 1.'],
    ['9^9^9', 'more than 1000 digits'],
    ['10^1001', 'more than 1000 digits'],
    ['1000!', 'more than 1000 digits'],
    ['3!!!', 'more than 1000 digits'],
    ['2.5!', 'A factorial (!) needs a whole number from 0 up.'],
    ['round(1.5, 20)', 'round takes a number of decimal places from 0 to 15.'],
    ['gcd(1.5, 2)', 'gcd needs whole numbers.'],
    ['min()', 'min takes 1 to 50 arguments, not 0.'],
    ['pow(2)', 'pow takes 2 arguments, not 1.'],
    ['sqrt(1, 2)', 'sqrt takes 1 argument, not 2.'],
    ['sqrt', 'The expression ends where it needs "(".'],
    [`${'('.repeat(70)}1${')'.repeat(70)}`, 'The expression is nested too deeply.'],
    ['1+'.repeat(200) + '1', 'The expression is too long.'],
    ['', 'The expression is empty.'],
  ])('%s fails: %s', (expression, message) => {
    expect(() => calculate(expression)).toThrow(message);
  });

  it('refuses an expression longer than its limit', () => {
    expect(() => calculate('1'.repeat(501))).toThrow('The expression is too long.');
  });
});

describe('calculatorTool', () => {
  it('is offered with one argument, and answers with the sum and its result', async () => {
    expect(calculatorTool.spec.parameters).toMatchObject({
      required: ['expression'],
      additionalProperties: false,
    });
    const call = calculatorTool.check('{"expression":" 48271 * 39119 "}');
    if (!call.ok) throw new Error(call.problem);
    const outcome = await runTool(calculatorTool, call, {
      nonce: 'n0nce1234567890ab',
      signal: new AbortController().signal,
      now: () => new Date(),
    });
    expect(outcome).toMatchObject({
      status: 'succeeded',
      content: '48271 * 39119 = 1888313249',
      result: {
        summary: 'Calculated 48271 * 39119 = 1888313249',
        output: { expression: '48271 * 39119', result: '1888313249' },
      },
    });
  });

  it('tells the model what is wrong with an expression', async () => {
    const call = calculatorTool.check('{"expression":"1/0"}');
    if (!call.ok) throw new Error(call.problem);
    const outcome = await runTool(calculatorTool, call, {
      nonce: 'n0nce1234567890ab',
      signal: new AbortController().signal,
      now: () => new Date(),
    });
    expect(outcome).toMatchObject({
      status: 'failed',
      content: 'The call failed: Division by zero.',
    });
    expect(calculatorTool.check('{"expression":"  "}')).toMatchObject({ ok: false });
  });
});
