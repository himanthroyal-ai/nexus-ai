import { describe, expect, it } from 'vitest';
import { checkNumbers } from '../src/agent/answer-check';

const RESULT = 'The result is 1888313249.';

describe('checkNumbers', () => {
  it('backs a number the model read, however it is grouped', () => {
    for (const answer of [
      'The product is 1,888,313,249.',
      'The product is 1,88,83,13,249.',
      'Das Produkt ist 1.888.313.249.',
      'Le produit est 1\u202F888\u202F313\u202F249.',
      "Das Produkt ist 1'888'313'249.",
    ]) {
      expect(checkNumbers(answer, [RESULT]), answer).toEqual({ checked: 1, unbacked: [] });
    }
  });

  it('finds a number that nothing backs, as written', () => {
    expect(checkNumbers('The product is 1,888,313,250.', [RESULT])).toEqual({
      checked: 1,
      unbacked: ['1,888,313,250'],
    });
    expect(checkNumbers('The product is 18,88,31,249.', [RESULT]).unbacked).toEqual([
      '18,88,31,249',
    ]);
  });

  it('backs a rounded or cut number, but not one with digits its source lacks', () => {
    expect(checkNumbers('About 1.89 billion.', [RESULT]).unbacked).toEqual([]);
    expect(checkNumbers('Over 1.88 billion.', [RESULT]).unbacked).toEqual([]);
    expect(checkNumbers('About 1.87 billion.', [RESULT]).unbacked).toEqual(['1.87 billion']);
    expect(checkNumbers('√2 is 1.414.', ['1.4142135623731']).unbacked).toEqual([]);
    expect(checkNumbers('√2 is 1.4142135623731.', ['1.41']).unbacked).toEqual(['1.4142135623731']);
    expect(checkNumbers('Roughly 123,000 rows.', ['123456']).unbacked).toEqual([]);
  });

  it('reads scale words, percentages and decimal commas', () => {
    expect(checkNumbers('Sales were 4.25 lakh.', ['425000']).unbacked).toEqual([]);
    expect(checkNumbers('Sales were 1.5 crores.', ['15000000']).unbacked).toEqual([]);
    expect(checkNumbers('The rate is 25.5%.', ['0.255']).unbacked).toEqual([]);
    expect(checkNumbers('The share is 0.255.', ['25.5 %']).unbacked).toEqual([]);
    expect(checkNumbers('π ≈ 3,14159.', ['3.14159']).unbacked).toEqual([]);
    expect(checkNumbers('Total: 1.234,56 €.', ['1234.56']).unbacked).toEqual([]);
    expect(checkNumbers('Total: ₹1,23,456.78.', ['123456.78']).unbacked).toEqual([]);
  });

  it('leaves small numbers, years, citations, code and list numbers alone', () => {
    expect(
      checkNumbers(
        [
          'In 2026, 36 people paid 2.5 each [123][4–6].',
          '1. Run `cost(98765)`:',
          '```',
          '45678',
          '```',
        ].join('\n'),
        [],
      ),
    ).toEqual({ checked: 0, unbacked: [] });
    expect(checkNumbers('H2O, COVID19 and Python v3.115 are names.', [])).toEqual({
      checked: 0,
      unbacked: [],
    });
  });

  it('checks a number after a list marker, and one the user wrote is backed', () => {
    expect(checkNumbers('1. 48,271 × 39,119', ['What is 48271 * 39119?'])).toEqual({
      checked: 2,
      unbacked: [],
    });
  });

  it('names each number once, and at most five', () => {
    const answer = '101, 202, 303, 101, 404, 505, 606 and 707.';
    expect(checkNumbers(answer, [])).toEqual({
      checked: 8,
      unbacked: ['101', '202', '303', '404', '505'],
    });
  });

  it('reads an ambiguous mark either way', () => {
    expect(checkNumbers('It weighs 1,234 kg.', ['1.234 t']).unbacked).toEqual([]);
    expect(checkNumbers('It is 1,234.', ['1234']).unbacked).toEqual([]);
  });
});
