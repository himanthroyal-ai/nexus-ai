/**
 * The answer checked against what the model read (ARCHITECTURE §5.3, Reflect). After a run that
 * worked something out with a tool, a number the answer states should be one the model read:
 * in a tool's result, in a call it made, or in the conversation. A number found nowhere was
 * worked out or misquoted by the model itself, and the model is asked to check it once more.
 *
 * Numbers match by value, however they are written: grouped as 1,888,313,249 or 18,88,31,249,
 * with a decimal comma, as a percentage, or with a scale word ("1.89 billion"). One written
 * with fewer digits than its source matches what it rounds or cuts to.
 */

/** A number as written, read every way it may be meant. */
interface FoundNumber {
  /** As written, with its percent sign or scale word. */
  readonly text: string;
  readonly readings: readonly Reading[];
  /** Written as a plain four-digit integer from 1000 to 2999: most likely a year. */
  readonly yearLike: boolean;
}

interface Reading {
  readonly value: number;
  /** The place of its last digit: 0.01 for 3.14, 1 for 1,234, 10 million for "1.89 billion". */
  readonly unit: number;
  /** Its significant digits: a round number's trailing zeros (123,000) don't count. */
  readonly digits: number;
}

const SCALES: Readonly<Record<string, number>> = {
  thousand: 1e3,
  lakh: 1e5,
  million: 1e6,
  crore: 1e7,
  billion: 1e9,
  trillion: 1e12,
};

/**
 * A number: digits with group or decimal marks between them (commas, dots, apostrophes and the
 * spaces that group digits), then a percent sign or a scale word. A digit stuck to a letter
 * ("H2O", "v3") is part of a name, not a number.
 */
const NUMBER =
  /(?<![\p{L}\p{N}_.,])(\d(?:[\d.,'\u00A0\u202F]*\d)?)(\s?%)?(?:\s(thousand|lakh|million|crore|billion|trillion)s?(?!\p{L}))?/giu;

/** Code, citation marks and list numbers: numbers that are no claim. */
const NOT_CLAIMS = [
  /```[\s\S]*?(?:```|$)/g,
  /`[^`\n]*`/g,
  /\[\d+(?:\s*[,–-]\s*\d+)*\]/g,
  /^[ \t]*\d{1,3}[.)](?=\s)/gm,
];

/** Every number in the text. */
function numbersIn(text: string): FoundNumber[] {
  const found: FoundNumber[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const [whole, raw = '', percent, scale] = match;
    const factor = scale === undefined ? 1 : (SCALES[scale.toLowerCase()] ?? 1);
    const readings = readingsOf(raw).flatMap((reading) => {
      const scaled = scaleReading(reading, factor);
      // "25%" may be the 0.25 a tool worked out, or 25 itself.
      return percent === undefined ? [scaled] : [scaled, scaleReading(scaled, 0.01)];
    });
    if (readings.length === 0) continue;
    const yearLike =
      percent === undefined &&
      scale === undefined &&
      /^\d{4}$/.test(raw) &&
      Number(raw) >= 1000 &&
      Number(raw) <= 2999;
    found.push({ text: whole.trim(), readings, yearLike });
  }
  return found;
}

function scaleReading(reading: Reading, factor: number): Reading {
  return { value: reading.value * factor, unit: reading.unit * factor, digits: reading.digits };
}

/**
 * What the digits may mean. A mark that groups digits (1,234,567 or 12,34,567 or 1.234.567)
 * is dropped; a lone mark may instead be a decimal one (3,14 or 3.14), and 1,234 may be either.
 * With both marks, the last is the decimal one.
 */
function readingsOf(raw: string): Reading[] {
  const plain = raw.replace(/['\u00A0\u202F]/g, '');
  const commas = plain.split(',').length - 1;
  const dots = plain.split('.').length - 1;
  const texts = new Set<string>();
  if (commas === 0 && dots === 0) {
    texts.add(plain);
  } else if (commas > 0 && dots > 0) {
    const decimal = plain.lastIndexOf(',') > plain.lastIndexOf('.') ? ',' : '.';
    const [whole = '', fraction = '', ...rest] = plain.split(decimal);
    const groups = whole.split(decimal === ',' ? '.' : ',');
    if (rest.length === 0 && grouped(groups)) texts.add(`${groups.join('')}.${fraction}`);
  } else {
    const parts = plain.split(commas > 0 ? ',' : '.');
    if (grouped(parts)) texts.add(parts.join(''));
    if (parts.length === 2) texts.add(parts.join('.'));
  }
  return [...texts].flatMap((text) => {
    const reading = readingOf(text);
    return reading ? [reading] : [];
  });
}

/** Digit groups as they are written: 1 to 3 digits, then groups of 2 or 3 ending with 3. */
function grouped(parts: readonly string[]): boolean {
  const [first = '', ...rest] = parts;
  return (
    rest.length > 0 &&
    first.length >= 1 &&
    first.length <= 3 &&
    rest.every((part) => part.length === 2 || part.length === 3) &&
    rest.at(-1)?.length === 3
  );
}

/** The most digits a round number has before its zeros, as in 1,250,000. */
const ROUND_DIGITS = 3;

/** A plain number such as "1234" or "3.14", with its precision. */
function readingOf(text: string): Reading | undefined {
  if (!/^\d+(?:\.\d+)?$/.test(text)) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value)) return undefined;
  const [whole = '', fraction = ''] = text.split('.');
  if (fraction !== '') {
    const significant = `${whole}${fraction}`.replace(/^0+/, '');
    return { value, unit: 10 ** -fraction.length, digits: Math.max(1, significant.length) };
  }
  const trimmed = whole.replace(/^0+/, '');
  const rounded = trimmed.replace(/0+$/, '');
  // Zeros after at most three other digits round the number; after more, they are digits.
  const zeros = rounded.length <= ROUND_DIGITS ? trimmed.length - rounded.length : 0;
  return {
    value,
    unit: 10 ** zeros,
    digits: Math.max(1, trimmed.length - zeros),
  };
}

/** The fewest significant digits a number needs before it is checked: 36 or 2.5 is left be. */
const CHECKED_DIGITS = 3;

/** The most numbers a check names. */
const MAX_NAMED = 5;

/** Whether a source's reading backs the answer's: the same value, or what it rounds or cuts to. */
function backs(source: Reading, claim: Reading): boolean {
  const difference = Math.abs(source.value - claim.value);
  // The same value: within half the last digit of the finer one, whatever floating point did.
  if (difference <= Math.min(source.unit, claim.unit) / 2) return true;
  return claim.digits < source.digits && difference <= claim.unit * (1 + 1e-9);
}

/**
 * The numbers an answer states, as checked: three significant digits or more, and not years.
 * Small numbers and dates are rarely worked out wrongly, and often come from general knowledge.
 */
function claimsIn(answer: string): FoundNumber[] {
  const text = NOT_CLAIMS.reduce((current, pattern) => current.replace(pattern, ' '), answer);
  return numbersIn(text).filter(
    (found) =>
      !found.yearLike && found.readings.some((reading) => reading.digits >= CHECKED_DIGITS),
  );
}

export interface NumberCheck {
  /** How many numbers in the answer were checked. */
  readonly checked: number;
  /** Those that nothing the model read backs, as written: at most 5. */
  readonly unbacked: readonly string[];
}

/** Checks the numbers an answer states against the texts the model read. */
export function checkNumbers(answer: string, sources: readonly string[]): NumberCheck {
  const claims = claimsIn(answer);
  if (claims.length === 0) return { checked: 0, unbacked: [] };
  const known = sources.flatMap((source) => numbersIn(source).flatMap((found) => found.readings));
  const unbacked: string[] = [];
  for (const claim of claims) {
    const backed = claim.readings.some((reading) => known.some((source) => backs(source, reading)));
    if (!backed && !unbacked.includes(claim.text)) unbacked.push(claim.text);
    if (unbacked.length === MAX_NAMED) break;
  }
  return { checked: claims.length, unbacked };
}
