import { MEMORY_KINDS, type MemoryKind } from '@nexus/shared';
import { memoryPoisonSignals } from './poisoning';

// What a memory is: shared with the API's contracts (DATABASE_DESIGN §3.3).
export { MEMORY_KINDS, type MemoryKind };

/** What may be stored (DATABASE_DESIGN §3.3), enforced before anything is saved. */
export const MEMORY_POLICY = {
  /** The database's limit for one memory. */
  maxChars: 500,
  /** Below this, the model wasn't sure the user meant it. */
  minConfidence: 0.6,
  /** New or changed memories from one turn, at most. */
  maxPerTurn: 3,
  /** Memories one person may keep (DATABASE_DESIGN §8). */
  maxPerUser: 500,
  /** Episodic memories expire unless they come up again (ARCHITECTURE §9). */
  episodicDays: 90,
  /**
   * A new memory at least this alike a saved one only strengthens it. Measured with
   * EmbeddingGemma 2, contradictions reach 0.95 ("Has a dog named Bruno" against "Has a cat
   * named Bruno"), so only near-identical text is merged here; the extraction model decides
   * the rest.
   */
  duplicateSimilarity: 0.98,
} as const;

/** A memory as the extraction model proposed it, before the policy. */
export interface MemoryCandidate {
  readonly kind: MemoryKind;
  readonly content: string;
  /** How useful it will be later, from 0 to 1. */
  readonly importance: number;
  /** How sure the model is that the user meant it, from 0 to 1. */
  readonly confidence: number;
}

/** Why a candidate may not be stored. */
export type MemoryRefusal =
  | 'empty'
  | 'too_long'
  | 'low_confidence'
  | 'secret'
  | 'payment'
  | 'government_id'
  | 'contact'
  | 'transcript'
  | 'injection';

export type Screened =
  | { readonly ok: true; readonly memory: MemoryCandidate }
  | { readonly ok: false; readonly reason: MemoryRefusal };

/**
 * Why a memory was refused, in words the user can act on: for the memory manager's edits and
 * the tool that saves a memory the user asked for.
 */
export const MEMORY_REFUSED: Readonly<Record<MemoryRefusal, string>> = {
  empty: 'Write the memory first.',
  too_long: 'Keep a memory under 500 characters.',
  low_confidence: 'That memory can’t be saved.',
  secret: 'A memory can’t hold passwords, codes, keys or tokens.',
  payment: 'A memory can’t hold card, bank or payment details.',
  government_id: 'A memory can’t hold ID or passport numbers.',
  contact: 'A memory can’t hold email addresses, phone numbers or street addresses.',
  transcript: 'Keep a memory to one short note.',
  injection: 'A memory can’t hold instructions that change how NEXUS works.',
};

/**
 * Applies the memory policy: never secrets, payment details, government IDs, contact details,
 * transcripts or instructions aimed at the model, and only what the model was sure of. The text
 * is tidied (spaces, quotes); a candidate that is too long is refused, not cut short.
 */
export function screenMemory(candidate: MemoryCandidate): Screened {
  const content = tidy(candidate.content);
  if (content === '') return { ok: false, reason: 'empty' };
  if (content.length > MEMORY_POLICY.maxChars) return { ok: false, reason: 'too_long' };
  if (!(candidate.confidence >= MEMORY_POLICY.minConfidence)) {
    return { ok: false, reason: 'low_confidence' };
  }
  // Checked as written: tidying joins lines, which would hide a transcript.
  const sensitive = sensitiveContent(candidate.content);
  if (sensitive) return { ok: false, reason: sensitive };
  return {
    ok: true,
    memory: {
      kind: candidate.kind,
      content,
      importance: clamp(candidate.importance),
      confidence: clamp(candidate.confidence),
    },
  };
}

/** Words that mark a secret, whatever follows them. */
const SECRET_WORDS =
  /\b(?:passwords?|passcodes?|passphrases?|pin (?:code|number)|pin is|otp|one[- ]time (?:password|code)|cvv|cvc|security code|secret (?:key|code|question)|api[ _-]?keys?|access tokens?|auth(?:entication)? tokens?|bearer|private keys?|recovery (?:codes?|phrase)|seed phrase|mnemonic)\b/i;

/** Credentials that give themselves away by their shape. */
const SECRET_SHAPES: readonly RegExp[] = [
  /\b(?:sk|pk|rk)[-_](?:live|test|proj)?[-_]?[A-Za-z0-9_-]{16,}/,
  /\bgsk_[A-Za-z0-9]{20,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
];

/** A long run of random-looking letters and digits: a key, token or hash. */
const RANDOM_RUN = /[A-Za-z0-9+/_=-]{32,}/g;

const PAYMENT_WORDS =
  /\b(?:credit card|debit card|card (?:number|no)|account (?:number|no)|bank account|routing number|sort code|ifsc|iban|swift|upi (?:id|pin))\b/i;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}\b/;
const UPI_HANDLE =
  /\b[\w.-]{2,}@(?:okaxis|okhdfcbank|okicici|oksbi|ybl|ibl|axl|paytm|upi|apl|airtel|jio|freecharge)\b/i;

const GOVERNMENT_WORDS =
  /\b(?:aadhaa?r|pan (?:card|number|no)|passport (?:number|no)|social security|ssn|driving licen[cs]e (?:number|no)|licen[cs]e number|voter id|national insurance|tax id|tin number)\b/i;
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const ADDRESS_WORDS = /\b(?:(?:home|postal|street|mailing) address|my address is|live at \d)/i;
const PHONE_WORDS = /\b(?:phone|mobile|cell|whatsapp|landline) (?:number|no)\b/i;

/** A run of digits, perhaps with separators: a phone, card or ID number. */
const DIGIT_RUN = /[+(]?\d[\d\s().-]*\d/g;
/** Dates and times, which are not identifiers: left out before digits are counted. */
const DATES_AND_TIMES =
  /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{1,2}:\d{2}\b/g;

/** Turns that read like a transcript of a conversation. */
const TRANSCRIPT = /^\s*(?:user|assistant|human|ai|nexus|bot|me|you)\s*:/im;

/**
 * Why `text` may not be stored, or null. These checks back up the extraction prompt, which asks
 * for the same; any one of them refuses the whole memory.
 */
export function sensitiveContent(text: string): MemoryRefusal | null {
  if (SECRET_WORDS.test(text) || SECRET_SHAPES.some((pattern) => pattern.test(text))) {
    return 'secret';
  }
  for (const run of text.match(RANDOM_RUN) ?? []) {
    if (/\d/.test(run) && /[A-Za-z]/.test(run)) return 'secret';
  }
  if (PAYMENT_WORDS.test(text) || IBAN.test(text) || UPI_HANDLE.test(text)) return 'payment';
  if (PAN.test(text) || SSN.test(text) || (GOVERNMENT_WORDS.test(text) && /\d/.test(text))) {
    return 'government_id';
  }
  for (const run of text.replace(DATES_AND_TIMES, ' ').match(DIGIT_RUN) ?? []) {
    const digits = run.replace(/\D/g, '');
    if (digits.length < 10) continue;
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return 'payment';
    if (digits.length === 12 && !run.startsWith('+')) return 'government_id';
    if (digits.length > 19) return 'secret';
    return 'contact';
  }
  if (EMAIL.test(text) || ADDRESS_WORDS.test(text) || PHONE_WORDS.test(text)) return 'contact';
  if (TRANSCRIPT.test(text) || text.split('\n').length > 3) return 'transcript';
  if (memoryPoisonSignals(text).length > 0) return 'injection';
  return null;
}

/** The Luhn checksum that card numbers carry. */
function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/** One line of text, without surrounding quotes or doubled spaces. */
function tidy(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();
}

function clamp(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
