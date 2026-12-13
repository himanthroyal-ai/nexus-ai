/**
 * A document's language, for full-text search (`documents.fts_config`, DATABASE_DESIGN §3.4) and
 * for the reranker, which reads only English and Chinese (ARCHITECTURE §9). A small guess from
 * scripts and common words: when unsure, 'simple' search treats every word as written.
 */
export interface DetectedLanguage {
  /** An ISO 639-1 code, or null when unsure. */
  readonly language: string | null;
  /** A Postgres text search configuration from the allow-list (`private.text_search_config`). */
  readonly ftsConfig: string;
}

const UNSURE: DetectedLanguage = { language: null, ftsConfig: 'simple' };

/** The commonest words of languages written in Latin letters. */
const LATIN: Readonly<Record<string, { code: string; words: readonly string[] }>> = {
  english: {
    code: 'en',
    words: [
      'the',
      'and',
      'of',
      'to',
      'in',
      'is',
      'that',
      'for',
      'it',
      'with',
      'as',
      'was',
      'on',
      'are',
      'be',
      'this',
      'by',
      'not',
      'or',
      'have',
      'from',
      'at',
      'which',
      'you',
    ],
  },
  french: {
    code: 'fr',
    words: [
      'le',
      'la',
      'les',
      'et',
      'des',
      'est',
      'un',
      'une',
      'du',
      'que',
      'dans',
      'pour',
      'pas',
      'sur',
      'au',
      'qui',
      'par',
      'avec',
      'ce',
      'il',
      'sont',
      'ne',
      'se',
      'plus',
    ],
  },
  german: {
    code: 'de',
    words: [
      'der',
      'die',
      'und',
      'das',
      'ist',
      'nicht',
      'zu',
      'den',
      'von',
      'mit',
      'sich',
      'des',
      'auf',
      'für',
      'im',
      'ein',
      'eine',
      'dem',
      'auch',
      'es',
      'an',
      'als',
      'wird',
      'sie',
    ],
  },
  spanish: {
    code: 'es',
    words: [
      'el',
      'la',
      'de',
      'que',
      'y',
      'los',
      'las',
      'en',
      'un',
      'una',
      'es',
      'por',
      'con',
      'para',
      'del',
      'se',
      'no',
      'su',
      'al',
      'lo',
      'como',
      'más',
      'pero',
      'sus',
    ],
  },
  portuguese: {
    code: 'pt',
    words: [
      'o',
      'a',
      'os',
      'as',
      'de',
      'que',
      'e',
      'do',
      'da',
      'em',
      'um',
      'uma',
      'para',
      'com',
      'não',
      'por',
      'mais',
      'dos',
      'das',
      'se',
      'na',
      'no',
      'ao',
      'é',
    ],
  },
  italian: {
    code: 'it',
    words: [
      'il',
      'la',
      'di',
      'che',
      'e',
      'le',
      'un',
      'una',
      'per',
      'non',
      'sono',
      'del',
      'della',
      'con',
      'gli',
      'si',
      'da',
      'in',
      'al',
      'lo',
      'come',
      'più',
      'ma',
      'nel',
    ],
  },
  dutch: {
    code: 'nl',
    words: [
      'de',
      'het',
      'een',
      'en',
      'van',
      'is',
      'dat',
      'niet',
      'op',
      'te',
      'zijn',
      'met',
      'voor',
      'die',
      'er',
      'aan',
      'ook',
      'als',
      'maar',
      'om',
      'dan',
      'bij',
      'door',
      'wordt',
    ],
  },
  indonesian: {
    code: 'id',
    words: [
      'yang',
      'dan',
      'di',
      'ini',
      'itu',
      'dengan',
      'untuk',
      'tidak',
      'dari',
      'dalam',
      'akan',
      'pada',
      'juga',
      'ke',
      'karena',
      'ada',
      'bisa',
      'oleh',
      'atau',
      'sebagai',
      'saya',
      'mereka',
      'kami',
      'kita',
    ],
  },
  swedish: {
    code: 'sv',
    words: [
      'och',
      'att',
      'det',
      'som',
      'en',
      'på',
      'är',
      'av',
      'för',
      'med',
      'till',
      'den',
      'har',
      'de',
      'inte',
      'om',
      'ett',
      'var',
      'jag',
      'men',
      'så',
      'vi',
      'kan',
      'sig',
    ],
  },
  turkish: {
    code: 'tr',
    words: [
      've',
      'bir',
      'bu',
      'da',
      'de',
      'için',
      'ile',
      'olarak',
      'çok',
      'daha',
      'ama',
      'gibi',
      'en',
      'ne',
      'o',
      'var',
      'olan',
      'kadar',
      'sonra',
      'her',
      'mi',
      'değil',
      'şey',
      'ben',
    ],
  },
};

/** Scripts with one language we can stem, with words that confirm it. */
const SCRIPTS: readonly {
  readonly script: RegExp;
  readonly config: string;
  readonly code: string;
  readonly words?: readonly string[];
}[] = [
  {
    script: /\p{Script=Devanagari}/u,
    config: 'hindi',
    code: 'hi',
    words: ['है', 'के', 'में', 'की', 'और', 'से', 'को', 'का', 'एक', 'यह', 'हैं', 'पर'],
  },
  { script: /\p{Script=Tamil}/u, config: 'tamil', code: 'ta' },
  {
    script: /\p{Script=Arabic}/u,
    config: 'arabic',
    code: 'ar',
    words: ['في', 'من', 'على', 'إلى', 'أن', 'هذا', 'التي', 'الذي', 'عن', 'مع'],
  },
  { script: /\p{Script=Greek}/u, config: 'greek', code: 'el' },
  {
    script: /\p{Script=Cyrillic}/u,
    config: 'russian',
    code: 'ru',
    words: ['и', 'в', 'не', 'на', 'что', 'с', 'это', 'как', 'по', 'он', 'но', 'из'],
  },
  { script: /\p{Script=Armenian}/u, config: 'armenian', code: 'hy' },
];

const SAMPLE_CHARS = 20_000;
/** Below this many words, a guess is too weak to stem by. */
const MIN_WORDS = 20;
/** The share of words that must be a language's common words. */
const MIN_SHARE = 0.12;

/** The language of `text`, judged from its first 20,000 characters. */
export function detectLanguage(text: string): DetectedLanguage {
  const sample = text.slice(0, SAMPLE_CHARS);
  const words = sample.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
  if (words.length < MIN_WORDS) return UNSURE;

  // The script most letters are written in.
  let latin = 0;
  const others = SCRIPTS.map(() => 0);
  for (const character of sample) {
    if (/\p{Script=Latin}/u.test(character)) latin += 1;
    else {
      const index = SCRIPTS.findIndex((entry) => entry.script.test(character));
      if (index >= 0) others[index] = (others[index] ?? 0) + 1;
    }
  }
  const letters = (sample.match(/\p{L}/gu) ?? []).length;
  const top = others.reduce(
    (best, count, index) => (count > (others[best] ?? 0) ? index : best),
    0,
  );
  const topCount = others[top] ?? 0;

  if (topCount > latin && topCount >= letters / 2) {
    const entry = SCRIPTS[top];
    if (!entry) return UNSURE;
    if (entry.words) {
      const known = new Set(entry.words);
      const hits = words.filter((word) => known.has(word)).length;
      if (hits / words.length < MIN_SHARE / 2) return UNSURE;
    }
    return { language: entry.code, ftsConfig: entry.config };
  }
  if (latin < letters / 2) return UNSURE;

  let best: { config: string; code: string; share: number } | undefined;
  for (const [config, { code, words: common }] of Object.entries(LATIN)) {
    const known = new Set(common);
    const share = words.filter((word) => known.has(word)).length / words.length;
    if (!best || share > best.share) best = { config, code, share };
  }
  return best && best.share >= MIN_SHARE ? { language: best.code, ftsConfig: best.config } : UNSURE;
}
