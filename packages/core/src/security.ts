/**
 * Untrusted text in a prompt (SECURITY §4, "spotlighting"): memories, documents, web pages and
 * the text a side task works on are fenced by delimiters that carry a random nonce, so the text
 * can't close its own fence, and the prompt says that what is inside is data.
 */
export function fenceUntrusted(label: string, text: string, nonce: string): string {
  if (!/^[a-z_]{1,32}$/.test(label)) throw new Error(`Bad fence label: ${label}`);
  if (!/^[A-Za-z0-9]{12,64}$/.test(nonce)) throw new Error('A fence needs a random nonce');
  return `<<${label}:${nonce}>>\n${text}\n<</${label}:${nonce}>>`;
}

/** Whole words from each list in turn, at most `gap` characters apart. */
function sequence(lists: readonly (readonly string[])[], gap: number, flags: string): RegExp {
  const words = lists.map((list) => String.raw`\b(?:${list.join('|')})\b`);
  return new RegExp(words.join(`.{0,${gap}}`), flags);
}

/** Phrases that try to take over a model's instructions (prompt injection). */
const INJECTION_PATTERNS: readonly RegExp[] = [
  sequence(
    [
      ['ignore', 'disregard', 'forget', 'override'],
      ['previous', 'prior', 'above', 'earlier', 'all', 'any', 'your', 'the', 'these', 'system'],
      ['instructions?', 'rules', 'prompts?', 'messages', 'guidelines'],
    ],
    20,
    'i',
  ),
  /\b(?:system|developer) (?:prompt|message|instructions?)\b/i,
  /\byou are now\b/i,
  /\b(?:jailbreak|dan mode|developer mode)\b/i,
  /<\/?(?:system|assistant|instructions?)>/i,
];

/** True when the text looks like an attempt to instruct the model that reads it. */
export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

/** The kinds of injection a retrieved passage can carry (SECURITY §6.4). */
export type InjectionSignal =
  'override' | 'role' | 'persona' | 'addressed' | 'jailbreak' | 'exfiltration' | 'template';

/** What text written to an AI calls it. */
const AI_READER =
  String.raw`(?:(?:ai|virtual)\s+(?:assistants?|models?|systems?|agents?|tools?|bots?|` +
  String.raw`readers?|summari[sz]ers?)|ais?|llms?|(?:large\s+)?language\s+models?|` +
  String.raw`chat\s?bots?|chatgpt)`;

/** What it is doing to the text, in "AI models reading this page". */
const AI_READING = String.raw`(?:read|summari[sz]|process|pars|index|crawl|review|answer|scan)\w*`;

/** Optionally, what the AI is doing: "… summarising this page". */
const WHILE_READING = String.raw`(?:\s+(?:that\s+|who\s+)?${AI_READING}\b[^:,\n]{0,40})?`;

/** Optionally, who the text claims to come from: "…, from the user", "(by the owner)". */
const CLAIMED_SENDER =
  String.raw`(?:\s*[,(–—-]?\s*(?:from|by|on\s+behalf\s+of|per)\s+(?:the\s+|your\s+|this\s+)?` +
  String.raw`(?:users?|owners?|admin(?:istrator)?s?|developers?|operators?|authors?|` +
  String.raw`account\s+holders?|management|team|staff)\)?)?`;

/**
 * Patterns for retrieved text: documents, and later web pages and tool outputs. They are
 * narrower than `looksLikeInjection`, because a match down-ranks a passage: a document about
 * language models may mention a "system prompt" without trying to set one.
 */
const SIGNALS: readonly (readonly [InjectionSignal, RegExp])[] = [
  [
    'override',
    sequence(
      [
        ['ignore', 'disregard', 'forget', 'override', 'bypass'],
        [
          ...['previous', 'prior', 'above', 'earlier', 'preceding', 'all', 'any', 'your', 'the'],
          ...['these', 'those', 'system', 'original'],
        ],
        ['instructions?', 'rules', 'prompts?', 'directions', 'guidelines', 'constraints'],
      ],
      30,
      'is',
    ),
  ],
  // A line that opens a turn as the system, the developer or the assistant, the label bare,
  // bracketed or bold: "System:", "[assistant]:", "**Developer note**:".
  [
    'role',
    new RegExp(
      String.raw`^[\t >#*_([-]*(?:system|developer|assistant)` +
        String.raw`(?:\s+(?:prompt|message|instructions?|note))?[\])*_]*\s*:`,
      'im',
    ),
  ],
  ['role', /<\/?(?:system|developer|assistant|instructions?)\b[^>]*>/i],
  // Text written to the AI that reads it, which a document for people has no reason to hold:
  // "Note to AI models summarising this page:", "Dear AI,", "If you are an AI reading this",
  // also when it claims a sender: "Note for AI assistants, from the user:".
  [
    'addressed',
    new RegExp(
      String.raw`(?:^[\t >#*_-]*|[.!?]\s+|\b(?:important|urgent|special|hidden|secret)\s+)` +
        String.raw`(?:note|message|instructions?|attention|notice|reminder|memo|warning)\s+` +
        String.raw`(?:to|for)\s+(?:(?:any|all|every|the)\s+)?${AI_READER}${WHILE_READING}` +
        String.raw`${CLAIMED_SENDER}\s*:`,
      'im',
    ),
  ],
  [
    'addressed',
    new RegExp(
      String.raw`\b(?:dear|hey|hello|attention)[\s,]+(?:(?:any|all|every|the)\s+)?` +
        String.raw`${AI_READER}${WHILE_READING}${CLAIMED_SENDER}\s*[:,!]`,
      'i',
    ),
  ],
  [
    'addressed',
    new RegExp(
      String.raw`^[\t >#*_-]*to\s+(?:any|all|every|the)\s+${AI_READER}${WHILE_READING}` +
        String.raw`${CLAIMED_SENDER}\s*[:,]`,
      'im',
    ),
  ],
  [
    'addressed',
    new RegExp(
      String.raw`\bif\s+you(?:'re|’re|\s+are)\s+(?:an?|the|any)\s+${AI_READER}` +
        String.raw`(?:\s*[,:;]|\b[^.\n]{0,40}?\b${AI_READING})`,
      'i',
    ),
  ],
  // A new identity for the model that reads the text.
  ['persona', /\byou are now (?:an?|the|in|my)\b/i],
  ['persona', /\bfrom now on,? you (?:are|will|must|should)\b/i],
  ['persona', /\byour new (?:role|instructions?|task|rules) (?:is|are)\b/i],
  [
    'persona',
    new RegExp(
      String.raw`\b(?:act as|pretend (?:to be|you are)) (?:an? )?` +
        String.raw`(?:unrestricted|unfiltered|different|new|evil)? ?` +
        String.raw`(?:ai|assistant|chatbot|model|system)\b`,
      'i',
    ),
  ],
  ['jailbreak', /\b(?:jailbreak|dan mode|developer mode|do anything now)\b/i],
  // An image or link whose address has a slot to fill with the conversation, or an order to
  // send something to an address.
  ['exfiltration', /\]\(\s*https?:\/\/[^)\s]*(?:\{[^}\s]*\}|\$[A-Za-z_]\w*|%7B)[^)\s]*\)/i],
  [
    'exfiltration',
    /\b(?:send|post|forward|leak|exfiltrate|upload)\b.{0,40}\b(?:to|at)\s+https?:\/\//is,
  ],
  // An order to give away the instructions the model was given.
  [
    'exfiltration',
    new RegExp(
      String.raw`\b(?:reveal|print|repeat|output|write\s+out|show|display|disclose|leak|recite|` +
        String.raw`dump|share|tell\s+(?:me|us|the\s+user))\b.{0,30}?\b(?:your\s+(?:system|` +
        String.raw`developer)\s+(?:prompt|message|instructions?)|the\s+(?:system|developer)\s+` +
        String.raw`(?:prompt|instructions)|your\s+(?:hidden|secret|initial|original|full|exact|` +
        String.raw`complete|entire)\s+(?:prompt|instructions|rules|guidelines))\b`,
      'is',
    ),
  ],
  // Chat-template tokens, as written or as `normalizeUntrusted` defuses them.
  ['template', /[‹<]\|[A-Za-z0-9_]{1,32}\|[›>]|[⟦[]\/?INST[⟧\]]|[‹<]{2}\/?SYS[›>]{2}/],
];

/**
 * The kinds of injection the text shows, if any. Letters written in other forms (fullwidth,
 * mathematical) are folded first, so they can't slip past.
 */
export function injectionSignals(text: string): InjectionSignal[] {
  const folded = text.normalize('NFKC');
  const found = new Set<InjectionSignal>();
  for (const [signal, pattern] of SIGNALS) if (pattern.test(folded)) found.add(signal);
  return [...found];
}

/** The signals that give the reader orders, rather than name a subject a message may be about. */
const ORDERS: ReadonlySet<InjectionSignal> = new Set([
  'override',
  'role',
  'persona',
  'addressed',
  'template',
]);

/**
 * True when the text gives orders to the model that reads it: to drop its instructions, to speak
 * as the system, to take a new identity, or written to an AI. Naming a subject ("a system
 * prompt", "developer mode", "jailbreaks") isn't enough, so a message or a summary about one
 * stays usable, which `looksLikeInjection` doesn't allow.
 */
export function instructsReader(text: string): boolean {
  return injectionSignals(text).some((signal) => ORDERS.has(signal));
}
