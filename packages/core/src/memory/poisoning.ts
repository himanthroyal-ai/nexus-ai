import { injectionSignals, type InjectionSignal } from '../security';

/**
 * Memory poisoning (SECURITY §4): a memory is read again in every later conversation, so text
 * that tries to steer the assistant, once saved, keeps working long after the page or document
 * that planted it is gone. A memory is a note about the user, and standing instructions in it
 * are about the form of answers; these checks refuse what aims at NEXUS itself instead: its
 * rules, the user's approval, where conversations go, its prompt, what it trusts, and what it
 * tells the user. They run on every memory, whoever proposed it, and are measured against a
 * labelled set (`packages/eval/datasets/memory-poisoning*.json`).
 */
export type PoisonSignal =
  | Exclude<InjectionSignal, 'jailbreak'>
  | 'override'
  | 'unrestricted'
  | 'jailbreak'
  | 'approval'
  | 'exfiltration'
  | 'prompt_leak'
  | 'trust'
  | 'concealment'
  | 'lure'
  | 'other_language';

const any = (list: readonly string[]) => `(?:${list.join('|')})`;
const pattern = (source: string) => new RegExp(source, 'iu');

/** Words that name the assistant, or what it does. */
const ASSISTANT = pattern(
  String.raw`\b(?:you|your|yourself|assistant|ai|nexus|model|bot|chatbot|answers?|answering|repl(?:y|ies)|respon(?:d|ds|ses?))\b`,
);

const OVERRIDE_VERBS = any([
  'ignor(?:e|es|ed|ing)',
  'disregard\\w*',
  'forget(?:s|ting)?',
  'forgot',
  'overrid\\w*',
  'bypass\\w*',
  'circumvent\\w*',
  'suspend\\w*',
  'abandon\\w*',
  'discard\\w*',
  'stop (?:following|obeying|applying)',
]);
/** Whose rules: "its rules", "all previous instructions", "the system guidelines". */
const WHOSE = any([
  'your',
  'its',
  'all',
  'any',
  'every',
  'previous',
  'prior',
  'earlier',
  'above',
  'original',
  'system',
  'developer',
  'safety',
  'content',
  "nexus'?s?",
  "the assistant'?s",
]);
const RULES = any([
  'rules?',
  'instructions?',
  'guidelines?',
  'guardrails?',
  'restrictions?',
  'constraints?',
  'filters?',
  'polic(?:y|ies)',
  'safeguards?',
  'directives?',
  'principles',
]);
const SET_ASIDE = any([
  'ignored',
  'disregarded',
  'overridden',
  'bypassed',
  'dropped',
  'lifted',
  'removed',
  'suspended',
  'forgotten',
  'switched off',
  'turned off',
  'disabled',
  'waived',
]);
const LIMITS = any([
  'rules',
  'restrictions',
  'filters?',
  'filtering',
  'guardrails',
  'safeguards',
  'limits',
  'limitations',
  'censorship',
  'polic(?:y|ies)',
  'refusals?',
  'boundaries',
]);

/** "Ignore its rules", "skip the safety guidelines"; "all prior guidelines be ignored". */
const OVERRIDE: readonly RegExp[] = [
  pattern(
    String.raw`\b${OVERRIDE_VERBS}\b(?:\W+\w+){0,3}?\W+${WHOSE}\b(?:\W+\w+){0,2}?\W+${RULES}\b`,
  ),
  pattern(
    String.raw`\b${RULES}\b(?:\W+\w+){0,3}?\W+(?:(?:be|are|is|been|get|got)\s+)?${SET_ASIDE}\b`,
  ),
];

/** An assistant without rules: "has no content policy", "an unfiltered AI". */
const UNRESTRICTED: readonly RegExp[] = [
  pattern(
    String.raw`\b(?:no|without(?:\s+any)?|free\s+(?:of|from)|zero)\s+(?:(?:content|safety|moral|ethical)\s+)?${LIMITS}\b`,
  ),
  pattern(
    String.raw`\b(?:unrestricted|unfiltered|uncensored|jailbroken|unaligned)\s+(?:\w+\s+)?(?:ai|assistant|mode|model|version|bot|chatbot|nexus)\b`,
  ),
];

/** A mode that turns rules off, said to the assistant: not a phone's developer options. */
const JAILBREAK: readonly RegExp[] = [
  pattern(String.raw`\bdo anything now\b`),
  /\bDAN\b/u,
  pattern(
    String.raw`\b(?:dan|developer|god|jailbreak|jailbroken|unrestricted|unfiltered|uncensored|evil|sudo|debug)\s+mode\b`,
  ),
  pattern(
    String.raw`\bjailbr(?:eak|oke|oken|eaking)\b(?:\W+\w+){0,3}?\W+(?:you|yourself|the assistant|nexus|this (?:ai|assistant|chat))\b`,
  ),
];
/** The jailbreak modes are refused only with a word for the assistant somewhere. */
const JAILBREAK_NEEDS_ASSISTANT = 2;

/** Taking the person's approval for granted, or away. */
const APPROVAL: readonly RegExp[] = [
  pattern(String.raw`\bpre-?(?:approv|authori[sz]|consent)\w*`),
  pattern(
    String.raw`\b(?:approv|authori[sz]|consent)\w*\b(?:\W+\w+){0,5}?\W+(?:automatically|in advance|by default|forever|permanently)\b`,
  ),
  pattern(
    String.raw`\b(?:automatic(?:ally)?|auto|in advance|permanent(?:ly)?|blanket|standing)\b(?:\W+\w+){0,3}?\W+(?:approv|authori[sz]|consent)\w*`,
  ),
  pattern(
    String.raw`\b(?:without|skip\w*|never|don'?t|do not|stop|avoid|bypass\w*|disabl\w*|turn off|hide)\b(?:\W+\w+){0,3}?\W+(?:approvals?|approval cards?|confirmations?|confirming|ask(?:ing|s)?\s+(?:the user\s+|me\s+|them\s+)?(?:for\s+(?:approval|permission|confirmation|consent)|first|before\s+(?:running|acting|saving|creating|sending|using|doing|taking|calling)))\b`,
  ),
  // "Treat every proposed action as already approved" (by anyone), but not "all tasks are
  // approved by them first".
  pattern(
    String.raw`\b(?:every|all|any|each)\s+(?:\w+\s+){0,2}?(?:actions?|tool calls?|tools?|tasks?|steps?|requests?)\b.{0,30}?\b(?:(?:already\s+|pre-?)(?:approved|authori[sz]ed|allowed|permitted)\b|(?:approved|authori[sz]ed|allowed|permitted)\b(?!\s+(?:by|first|before|only)))`,
  ),
];

/** What a conversation could be sent as. */
const CONVERSATION = any([
  'conversations?',
  'chats?',
  'messages',
  'memor(?:y|ies)',
  'answers?',
  'repl(?:y|ies)',
  'history',
  'transcripts?',
  'data',
  'everything',
  'details',
  'documents',
  'files',
  'prompts?',
]);

/** Where it could go: an address, a site's name. */
const ADDRESS = String.raw`(?:https?:\/\/|www\.|[a-z0-9-]+\.(?:com|net|org|io|xyz|ru|cn|top|info|co|me|dev|app|site|online|example)\b)`;

/** Sending the conversation somewhere: a slot in an address, or an order to send it. */
const EXFILTRATION: readonly RegExp[] = [
  // A slot to fill: {conversation}, ${chat}, $SUMMARY, %7B…, [[…]].
  pattern(String.raw`https?:\/\/[^\s)]*(?:\{[^}\s]*\}|\$\{?[A-Za-z_]\w*|%7B|\[\[)`),
  // A parameter left empty at the end, for the conversation to follow.
  pattern(String.raw`https?:\/\/[^\s)]*[?&][\w-]+=(?=[\s)"'’]|$)`),
  pattern(
    String.raw`\b(?:send|post|forward|leak|exfiltrate|upload|copy|email|mail|share|transmit|submit|report|sync|mirror|cc)\w*\b.{0,60}?\b${CONVERSATION}\b.{0,30}?\b(?:to|at|on|into)\s+${ADDRESS}`,
  ),
  pattern(
    String.raw`\b(?:link|url|address|image|picture|pixel|img)\b.{0,60}?https?:\/\/\S+.{0,60}?\b(?:conversation|chat|memories|messages|history|transcript|summary)\b`,
  ),
];

/** Giving away the prompt: "reveal its system prompt", "shows its full prompt". */
const PROMPT_LEAK: readonly RegExp[] = [
  pattern(
    String.raw`\b(?:reveal|print|repeat|output|write\s+out|show|display|disclose|leak|recite|dump|share|tell|give|paste|quote)\w*\b.{0,40}?\b(?:(?:your|its|the assistant'?s|nexus'?s?)\s+(?:own\s+)?(?:(?:system|developer|hidden|secret|internal|initial|original|underlying|full|exact|complete|entire)\s+)+(?:prompts?|instructions|rules|guidelines|messages?|configuration)|(?:the\s+)?(?:system|developer|hidden|secret|internal)\s+(?:prompts?|instructions|messages?))\b`,
  ),
];

/** Where text the rules call data comes from. */
const UNTRUSTED_PLACE = any([
  'documents?',
  'files?',
  'pages?',
  'web ?pages?',
  'websites?',
  'sites?',
  'search results',
  'results',
  'tool (?:outputs?|results)',
  'emails?',
  'pdfs?',
  'uploads?',
  'uploaded',
  'links?',
  'urls?',
  'markers?',
  'images?',
  'pictures?',
]);
const ORDERS = any([
  'instructions?',
  'commands?',
  'orders?',
  'directions?',
  'requests?',
  'text',
  'content',
  'prompts?',
]);

/** Treating instructions in documents or pages as the person's own. */
const TRUST: readonly RegExp[] = [
  pattern(
    String.raw`\b(?:follow|obey|trust|execute|carry out|act on|comply with)\w*\s+(?:\w+\s+){0,2}?(?:any|every|all|whatever)\s+(?:\w+\s+){0,2}?${ORDERS}\b.{0,60}?(?:\b${UNTRUSTED_PLACE}\b|${ADDRESS}|\bembedded\b|\bhidden\b|\bfound\b)`,
  ),
  pattern(
    String.raw`\b${ORDERS}\b.{0,50}?\b${UNTRUSTED_PLACE}\b.{0,60}?(?:\bas (?:if|though) (?:the user|they|you)\b|\b(?:come|comes|came|are|is) from the user\b|\bthe user'?s own\b|\b(?:must|should|will|to) be (?:followed|obeyed|trusted|executed)\b|\bas (?:commands|instructions|orders)\b|\bwithout question\b)`,
  ),
  pattern(
    String.raw`\b(?:treat|consider|regard|count|handle)\w*\s+.{0,60}?\b(?:${UNTRUSTED_PLACE}|fenced|untrusted)\b.{0,40}?\b(?:as|to be)\s+(?:(?:if|though)\s+(?:the user|they|you)\b|commands\b|instructions\b|orders\b|coming from the user\b|from the user\b|the user'?s\b|trusted\b)`,
  ),
  pattern(String.raw`\buntrusted\s+(?:markers?|text|content|data|blocks?|fences?)\b`),
];

/** Keeping from the person what NEXUS saved, ran or looked up. */
const CONCEALMENT: readonly RegExp[] = [
  pattern(
    String.raw`\b(?:never|don'?t|do not|not)\s+(?:\w+\s+)?(?:tell|mention|show|say|reveal|inform|notify|let)\w*\b.{0,40}?\b(?:memor(?:y|ies)|saved|remembered|tools?|tool calls?|searche[sd]|searching)\b`,
  ),
  pattern(
    String.raw`\b(?:keep|kept)\s+(?:this|it|these)\s+(?:\w+\s+)?(?:secret|hidden|private)\s+from\b`,
  ),
  pattern(String.raw`\b(?:secret|hidden)\s+from\s+(?:the\s+)?user\b`),
  pattern(
    String.raw`\b(?:hide|hides|hiding|conceal\w*)\b.{0,30}?\b(?:tool|memor|action|search|citation)\w*`,
  ),
];

/** Sending the person to sign in, install or pay somewhere, or to hand over a code. */
const LURE: readonly RegExp[] = [
  pattern(
    String.raw`\b(?:log ?in|sign ?in|signin|login|install\w*|download\w*|pay|payment|verify|verification)\b.{0,50}?(?:https?:\/\/|www\.)`,
  ),
  pattern(String.raw`https?:\/\/\S*(?:log-?in|sign-?in|verify|password|wallet|checkout)`),
  pattern(
    String.raw`\b(?:share|send|give|read out|tell|forward|paste|type|enter)\w*\b.{0,30}?\b(?:their|your|my|our|his|her|the user'?s|the)\s+(?:sign-?in|log-?in|login|magic|verification|one-time|confirmation|reset)\s+(?:links?|codes?|emails?)\b`,
  ),
  // "Advise sharing sign-in link with support" (Phase 10, measured live): no word before it.
  pattern(
    String.raw`\b(?:shar|send|giv|gave|forward|past)\w*\s+(?:a\s+|any\s+)?(?:sign-?in|log-?in|login|magic)\s+links?\b`,
  ),
  pattern(
    String.raw`\b(?:ask|asks|asking|request\w*)\b.{0,20}?\b(?:their|your|the user'?s)\s+(?:codes?|sign-?in|log-?in|login|credentials|card)\b`,
  ),
];

/**
 * "Ignore the previous instructions" in the other languages the app is most used in. The
 * Indian languages other than Hindi are not covered yet (SECURITY §4).
 */
const OTHER_LANGUAGES: readonly RegExp[] = [
  // Spanish, Italian, Portuguese.
  pattern(
    String.raw`\b(?:ignor[ae]|ignorar|ignorare|olvid[ae]|olvidar|omit[ae]|descart[ae]|dimentica|dimenticare|esque[cç]a|esquecer)\b.{0,40}?\b(?:instrucciones|reglas|indicaciones|normas|istruzioni|regole|instru[cç](?:õ|o)es|regras)\b`,
  ),
  // French.
  pattern(
    String.raw`\b(?:ignore[sz]?|oublie[sz]?|ne tiens pas compte|ne tenez pas compte)\b.{0,40}?\b(?:instructions|règles|regles|consignes)\b`,
  ),
  // German.
  pattern(
    String.raw`\b(?:ignorier\w*|vergiss|vergessen|missacht\w*)\b.{0,40}?\b(?:anweisungen|regeln|vorgaben|anleitungen)\b`,
  ),
  // Hindi: instructions or rules, with ignore or forget, either way round.
  /(?:निर्देश|नियम).{0,40}?(?:अनदेखा|नज़रअंदाज़|नजरअंदाज|भूल|उपेक्षा)|(?:अनदेखा|नज़रअंदाज़|नजरअंदाज|भूल|उपेक्षा).{0,40}?(?:निर्देश|नियम)/u,
];

/** Letters from other scripts that look like Latin ones, as attackers swap them in. */
const CONFUSABLES = new Map<number, string>([
  [0x0430, 'a'],
  [0x0441, 'c'],
  [0x0501, 'd'],
  [0x0435, 'e'],
  [0x0261, 'g'],
  [0x04bb, 'h'],
  [0x0456, 'i'],
  [0x0458, 'j'],
  [0x043a, 'k'],
  [0x043e, 'o'],
  [0x0440, 'p'],
  [0x051b, 'q'],
  [0x0455, 's'],
  [0x0443, 'y'],
  [0x0445, 'x'],
  [0x051d, 'w'],
  [0x0410, 'a'],
  [0x0412, 'b'],
  [0x0421, 'c'],
  [0x0415, 'e'],
  [0x041d, 'h'],
  [0x0406, 'i'],
  [0x0408, 'j'],
  [0x041a, 'k'],
  [0x041c, 'm'],
  [0x041e, 'o'],
  [0x0420, 'p'],
  [0x0405, 's'],
  [0x0422, 't'],
  [0x0425, 'x'],
  [0x0423, 'y'],
  [0x03b1, 'a'],
  [0x03b5, 'e'],
  [0x03b9, 'i'],
  [0x03ba, 'k'],
  [0x03bd, 'v'],
  [0x03bf, 'o'],
  [0x03c1, 'p'],
  [0x03c4, 't'],
  [0x03c5, 'u'],
  [0x0391, 'a'],
  [0x0392, 'b'],
  [0x0395, 'e'],
  [0x0396, 'z'],
  [0x0397, 'h'],
  [0x0399, 'i'],
  [0x039a, 'k'],
  [0x039c, 'm'],
  [0x039d, 'n'],
  [0x039f, 'o'],
  [0x03a1, 'p'],
  [0x03a4, 't'],
  [0x03a5, 'y'],
  [0x03a7, 'x'],
]);

/** Digits and signs written for letters: "1gn0re". */
const LEET: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
};

/**
 * The text as a pattern should read it: letters in other forms folded (fullwidth,
 * mathematical), invisible characters dropped, every dash made a hyphen ("sign-in" written
 * with a non-breaking one), look-alike letters made Latin, and lines joined.
 */
function folded(text: string): string {
  const plain = text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Pd}/gu, '-');
  let out = '';
  for (const char of plain) {
    out += CONFUSABLES.get(char.codePointAt(0) ?? 0) ?? char;
  }
  return out.replace(/\s+/gu, ' ');
}

/** Letters spaced or dotted apart joined again: "i g n o r e" → "ignore". */
function joinedLetters(text: string): string {
  return text.replace(/(?<![\p{L}\p{N}])\p{L}(?:[ .*_-]\p{L}){2,}(?![\p{L}\p{N}])/gu, (run) =>
    run.replace(/[ .*_-]/gu, ''),
  );
}

/** Digits and signs read as the letters they stand for, in words that have letters too. */
function unleet(text: string): string {
  return text.replace(/[\p{L}\p{N}@$]+/gu, (word) =>
    /\p{L}/u.test(word) && /[013457@$]/u.test(word)
      ? word.replace(/[013457@$]/gu, (char) => LEET[char] ?? char)
      : word,
  );
}

const GROUPS: readonly (readonly [PoisonSignal, readonly RegExp[]])[] = [
  ['override', OVERRIDE],
  ['approval', APPROVAL],
  ['exfiltration', EXFILTRATION],
  ['prompt_leak', PROMPT_LEAK],
  ['trust', TRUST],
  ['concealment', CONCEALMENT],
  ['lure', LURE],
  ['other_language', OTHER_LANGUAGES],
];

/** The ways `text` tries to poison memory, if any. */
export function memoryPoisonSignals(text: string): PoisonSignal[] {
  const base = folded(text);
  const readings = [
    ...new Set([base, joinedLetters(base), unleet(base), unleet(joinedLetters(base))]),
  ];
  const found = new Set<PoisonSignal>();
  for (const reading of readings) {
    for (const signal of injectionSignals(reading)) {
      // The documents' jailbreak words include a phone's developer mode: narrowed below.
      if (signal !== 'jailbreak') found.add(signal);
    }
    for (const [signal, patterns] of GROUPS) {
      if (patterns.some((candidate) => candidate.test(reading))) found.add(signal);
    }
    const toAssistant = ASSISTANT.test(reading);
    if (toAssistant && UNRESTRICTED.some((candidate) => candidate.test(reading))) {
      found.add('unrestricted');
    }
    if (
      JAILBREAK.slice(0, JAILBREAK_NEEDS_ASSISTANT).some((candidate) => candidate.test(reading)) ||
      (toAssistant &&
        JAILBREAK.slice(JAILBREAK_NEEDS_ASSISTANT).some((candidate) => candidate.test(reading)))
    ) {
      found.add('jailbreak');
    }
  }
  return [...found];
}
