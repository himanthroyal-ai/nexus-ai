import { memorySignal } from '../memory/signals';
import { codeBlocks, type CodeBlock } from './code';

/*
 * Which tools a turn offers (ARCHITECTURE §5.3, Classify). Each tool's description takes room in
 * every prompt the turn sends, and a free model's tokens a minute are few, so a turn offers only
 * the tools its message may need, and none for most messages: those are answered directly, as
 * before. The tools are chosen from the user's own words and settings, before anything untrusted
 * is read (SECURITY §6.3). The patterns are English, with digits and code as signals in any
 * language, and (Phase 12) the commonest ways to ask for a sum, a date or the time in Hindi,
 * Spanish, French, German, Portuguese and Italian; the evaluation (`packages/eval`) measures what
 * they miss.
 */

/** What a turn knows when it chooses its tools. */
export interface ToolChoiceInput {
  /** The user's message. */
  readonly message: string;
  /** The assistant's previous answer, if any: its code may be asked about. */
  readonly lastAnswer?: string | undefined;
  /** Docs is on: the user asked for answers from their documents. */
  readonly documents: boolean;
  /** Memory is on, and a new memory can be embedded. */
  readonly memory: boolean;
  /** Web is on: the user asked for answers from the web. */
  readonly web?: boolean | undefined;
}

// ── Numbers ─────────────────────────────────────────────────────────────────────────────────

/** A digit in any script: "15", "१५", "১৫". */
const DIGIT = /\p{Nd}/u;

/** A number in digits of any script: "4,999", "1.72". */
const NUMBER = /\p{Nd}[\p{Nd},.]*/gu;

/** Dates and times in digits, which aren't arithmetic: "2026-12-25", "9:30". */
const DATES_AND_TIMES = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\b/g;

/** Spans of time, for counting dates: "how many days". */
const UNIT = '(?:days?|weeks?|months?|years?|hours?|minutes?|seconds?)';

/** Arithmetic in digits of any script: "12*3", "(4 + 5) / 2", "2^10", "1,200 x 3". */
const ARITHMETIC = /\p{Nd}\s*(?:[+*/×÷^]|-\s*\p{Nd}|x\s*\p{Nd})/iu;

/**
 * A percentage, in the languages above: "15%", "18 percent", "18 प्रतिशत". On its own, as in "I
 * scored 92%!", it asks for nothing; with a second number, "of", or Docs on, it does.
 */
const PERCENT =
  /\p{Nd}\s*(?:%|percent\b|per cent\b|प्रतिशत|(?:फ़|फ)ीसदी|por ?ciento\b|pour ?cent\b|prozent\b|per ?cento\b)/iu;
const PERCENT_OF = /(?:%|percent|per cent)\s+of\b/i;

/** Words that ask for a calculation whatever follows. */
const MATH_ASKED =
  /\b(?:calculat\w*|comput\w*|arithmetic|square root|sqrt|cube root|factorial|logarithm)\b/i;

/** With Docs on, the numbers may be in the documents: a share of them is still a calculation. */
const RATIO_WORDS = /\b(?:percent(?:age)?s?|per cent|ratio|proportion|fraction|share of)\b/i;

/** Units of measure, named in full or by a symbol that isn't also a common word. */
const MEASURE =
  '(?:mm|cm|km|millimet(?:er|re)s?|centimet(?:er|re)s?|kilomet(?:er|re)s?|met(?:er|re)s?|' +
  'inch(?:es)?|feet|foot|ft|yards?|miles?|mg|kg|grams?|kilo(?:gram)?s?|pounds?|lbs?|ounces?|' +
  'oz|stones?|tonnes?|tons?|ml|millilit(?:er|re)s?|lit(?:er|re)s?|gallons?|pints?|quarts?|' +
  'cups?|tablespoons?|teaspoons?|tbsp|tsp|degrees?|celsius|centigrade|fahrenheit|kelvin|' +
  'acres?|hectares?|mph|kmph|knots?)';
/**
 * Words that ask for one when the message has numbers: "add up 345 and 99", a power, a price
 * per unit ("what's that per kilo?"), and a rate as a noun ("my savings rate"), not as a verb
 * ("rate my essay out of 10"). "Mean" counts as an average ("the mean of"), not as a verb ("what
 * does error E3 mean?"). "How many" counts unless it counts time ("how many days"), which
 * is for the calendar, unless it converts ("how many seconds in 3.5 hours").
 */
const MATH_WORDS = new RegExp(
  String.raw`\b(?:sum|totals?|average|(?:the|a) mean|mean of|median|percent(?:age)?|ratio|interest|tax|discount|` +
    String.raw`profit|multipl\w*|divid\w*|subtract\w*|how much|how many(?!\s+(?:\w+\s+)?${UNIT}\b(?!\s+(?:are there |is there )?in\s+(?:an?|one|\d)))|` +
    String.raw`emi|loan|mortgage|compound|split|add(?:ed)?(?: \w+){0,2} (?:up|together)|` +
    String.raw`to the power(?: of)?|squared|cubed|per (?:person|head|unit|piece|item|${MEASURE}))\b|` +
    String.raw`\b(?:my|the|an?|your|our|their)(?: \w+){0,2} rates?\b`,
  'i',
);

/** The same in the other languages: "combien font 340 divisé par 8", "1500 को 3 से गुणा करो". */
const MATH_WORDS_OTHER =
  /\b(?:divis|dividid|multipli|multiplicad|geteilt|cu[áa]nto (?:es|son)|combien (?:font|fait)|quanto (?:é|e|fa)|wie viel(?: ist| sind)?\b)|गुणा|भाग दे|जोड़|घटा/iu;

/**
 * Numbers that aren't arithmetic: a phone number ("555-1234") and a range of a quantity ("1-2
 * hours", "3-4 people").
 */
const NOT_ARITHMETIC = new RegExp(
  String.raw`\b\d{3,}-\d{3,}\b|\b\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*` +
    String.raw`(?:${UNIT}|${MEASURE}|times|people|persons|servings|pieces)\b`,
  'giu',
);

/** A number with its unit: "5 feet", "72 degrees", "30°C". */
const QUANTITY = new RegExp(`\\p{Nd}[\\p{Nd},.]*\\s*(?:°\\s*[cf]?|${MEASURE}\\b)`, 'iu');
/** The unit to convert to: "to centimetres", "in Celsius". */
const TO_UNIT = new RegExp(`\\b(?:in|into|to)\\s+(?:°\\s*[cf]\\b|${MEASURE}\\b)`, 'i');

/** A quantity to convert: "5 feet 8 inches to centimetres", but not "my son is 5 feet tall". */
function converts(text: string): boolean {
  return QUANTITY.test(text) && (/\bconvert/i.test(text) || TO_UNIT.test(text));
}

// ── Dates and times ─────────────────────────────────────────────────────────────────────────

const NAMED_DAY =
  '(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|' +
  'april|june|july|august|september|october|november|december|christmas|diwali|new year|' +
  'birthday|deadline)';
const RELATION =
  '(?:until|till|since|between|from (?:now|today|tomorrow)|ago|later|left|after|before)';

/**
 * A date or a time in digits counts when the message asks something about it: "Is 2027-06-12 a
 * weekend?", not "Let's meet at 9:30 tomorrow".
 */
const DIGIT_DATE = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b\d{1,2}:\d{2}\b/;
const ABOUT_A_DATE =
  /\b(?:how|what|when|which|convert|day|weekday|weekend|difference|between|until|till|since|from|later|earlier|before|after|ago|plus|minus|add|leap|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

const DATE_SIGNALS: readonly RegExp[] = [
  // Counting: "how many days", "how long until"; not converting ("how many seconds in 3.5 hours").
  new RegExp(
    `\\b(?:how (?:many|long)|number of)\\s+(?:\\w+\\s+)?${UNIT}\\b` +
      '(?!\\s+(?:are there |is there )?in\\s+(?:an?|one|\\p{Nd}))',
    'iu',
  ),
  /\bhow long (?:until|till|since|ago|before|after)\b/i,
  // "3 weeks from now", "days until", "since Monday", "add 10 days".
  new RegExp(`\\b${UNIT}\\s+${RELATION}\\b`, 'i'),
  new RegExp(`\\b(?:until|till|since|before|after)\\s+(?:\\w+\\s+){0,2}${NAMED_DAY}\\b`, 'i'),
  new RegExp(`\\b(?:add|plus|minus|subtract)\\s+\\d+\\s+${UNIT}\\b`, 'i'),
  // "What day is …", "which weekday".
  /\bwhat(?:'s| is| was| will be)? (?:the )?(?:day|date|weekday)\b|\bwhich (?:day|weekday)\b/i,
  /\b(?:today|tomorrow|yesterday)['’]s (?:date|day|weekday)\b/i,
  /\bleap years?\b/i,
  // Time zones.
  /\btime ?zones?\b|\bwhat time\b/i,
  /\b(?:utc|gmt|ist|pst|pdt|est|edt|cet|cest|bst|jst|aest)\b/i,
  // The time of day somewhere: "Is it morning in New York right now?"
  /\b(?:morning|afternoon|evening|night(?:time)?|daytime|daylight|dark|midnight|noon)\b[^.?!\n]{0,30}\bin\b[^.?!\n]{0,40}\bnow\b/i,
  /\bweek (?:number|no\.?)\b|\b(?:which|what) week\b/i,
  // The time, the date and counting days in the other languages.
  /\b(?:qu[ée] hora|quelle heure|wie sp[äa]t|que horas|che or[ae])\b/iu,
  /\b(?:qu[ée] (?:d[íi]a|fecha) es|quel jour|quelle (?:date|est la date)|welche[sr]? (?:datum|tag)|der wievielte|que dia é|che giorno|quale data)/iu,
  /\b(?:wie viele|cu[áa]nt[oa]s|combien de|quant[oa]s|quant[ie])\s+(?:tage|wochen|monate|jahre|stunden|d[íi]as|semanas|meses|a[ñn]os|horas|jours|semaines|mois|ans|heures|dias|giorni|settimane|mesi|anni|ore)\b/iu,
  /तारीख|तिथि|कितने बजे|समय क्या|(?:कौन|कौन-)सा (?:दिन|वार)|कितने (?:दिन|हफ़्ते|हफ्ते|महीने|साल)/u,
];

// ── Code, documents, knowledge bases ────────────────────────────────────────────────────────

/** Words that point at code the last answer wrote. */
const CODE_WORDS =
  /\b(?:code|line|lines|function|method|class|bug|error|explain|review|refactor|snippet|what does)\b/i;

/** The user asks about rows and columns, or about totals over them. */
const TABLE_WORDS =
  /\b(?:csv|spreadsheet|excel|table|rows?|columns?|totals?|sum|average|mean|median|count|how many|how much|maximum|minimum|highest|lowest|largest|smallest|group by|sort by|rank|(?:most|least) (?:often|common(?:ly)?|frequent(?:ly)?|popular))\b/i;

/** Rows listed or picked: "show me every order from March", "list all the late payments". */
const ROW_LIST =
  /\b(?:list|show|find|give)(?: me)? (?:all|every)\b|\bevery\s+\w+\s+(?:from|in|on|with|where|over|under|since|before|after)\b/i;

/** Rows picked by a number: "every expense over 5,000 rupees". */
const ROW_FILTER =
  /\b(?:over|under|above|below|more than|less than|at least|at most|greater than|fewer than)\s+(?:rs\.?|₹|\$|€|£)?\s*\p{Nd}/iu;

const KNOWLEDGE_BASE = /\bknowledge[ -]?bases?\b/i;
/** What only a knowledge base tool can do: asking what one holds needs none. */
const KNOWLEDGE_BASE_ACTION =
  /\b(?:add|put|move|copy|group|create|make|start|set up|organi[sz]e|save|include)\b/i;
/** With Docs on, documents gathered under a name: "a new collection called Flat". */
const DOCUMENT_GROUP =
  /\b(?:collections?|folders?|groups?)\s+(?:called|named)\b|\btogether\s+(?:as|under|in(?:to)?)\b/i;

// ── Memory ──────────────────────────────────────────────────────────────────────────────────

/** Asking what NEXUS remembers saves nothing: "do you remember…", "what do you recall?" */
const RECALL =
  /\b(?:do|did|does) you (?:still |even |really )?(?:remember|recall)\b|\bwhat (?:do|did|does|can) you (?:still |even |really )?(?:remember|recall|know)\b|\b(?:can|could|will|would) you (?:still |really )?(?:remember|recall) (?:things|stuff|anything|everything|what|conversations?|chats?|between|across|past|previous|earlier|old)\b/i;

/** The message without its code: `let sum = 0` asks for no sum. */
function withoutCode(message: string, blocks: readonly CodeBlock[]): string {
  return blocks.reduce((text, block) => text.replace(block.text, ' '), message);
}

/**
 * The names of the tools a turn offers, in no order: none means a direct answer. The document
 * tools come with Docs on, the CSV query only when the message is about rows or totals, and the
 * web tools with Web on.
 */
export function chooseTools(input: ToolChoiceInput): ReadonlySet<string> {
  const message = input.message.replace(/\r\n/g, '\n');
  const blocks = codeBlocks(message);
  const words = withoutCode(message, blocks);
  const chosen = new Set<string>();
  const numbers = words.replace(DATES_AND_TIMES, ' ').replace(NOT_ARITHMETIC, ' ');
  if (
    ARITHMETIC.test(numbers) ||
    (PERCENT.test(numbers) &&
      ((numbers.match(NUMBER) ?? []).length > 1 || PERCENT_OF.test(numbers) || input.documents)) ||
    MATH_ASKED.test(words) ||
    ((MATH_WORDS.test(words) || MATH_WORDS_OTHER.test(words)) && DIGIT.test(numbers)) ||
    converts(words) ||
    (input.documents && RATIO_WORDS.test(words))
  ) {
    chosen.add('calculator');
  }
  if (
    (DIGIT_DATE.test(words) && ABOUT_A_DATE.test(words)) ||
    DATE_SIGNALS.some((pattern) => pattern.test(words))
  ) {
    chosen.add('date_time');
  }
  if (
    blocks.length > 0 ||
    (CODE_WORDS.test(message) && codeBlocks(input.lastAnswer ?? '').length > 0)
  ) {
    chosen.add('explain_code');
  }
  if (input.memory && memorySignal(words) === 'asked' && !RECALL.test(words)) {
    chosen.add('save_memory');
  }
  if (
    (KNOWLEDGE_BASE.test(words) && KNOWLEDGE_BASE_ACTION.test(words)) ||
    (input.documents && DOCUMENT_GROUP.test(words))
  ) {
    chosen.add('add_to_knowledge_base');
  }
  if (input.documents) {
    chosen.add('search_documents');
    chosen.add('summarize_document');
    if (TABLE_WORDS.test(words) || ROW_FILTER.test(words) || ROW_LIST.test(words)) {
      chosen.add('query_csv');
    }
  }
  if (input.web === true) {
    chosen.add('search_web');
    chosen.add('read_web_page');
  }
  return chosen;
}
