import { QUESTION_KINDS, type CorpusPassage, type Question, type QuestionKind } from './documents';

/**
 * Scoring answers from documents (ARCHITECTURE §9): what the search found and what went into the
 * prompt, measured by the API's live tests; and what real answers said and cited, measured by
 * the answers evaluation against the running app. Pure: no file or network access.
 */

/** Text as compared: no case, emphasis, curly quotes, odd dashes or thousands separators. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[*_`]/g, '')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The words as a pattern; a number at either end must not run on into other digits. */
function spellingPattern(spelling: string): RegExp {
  const words = normalizeText(spelling);
  const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = /^\d/.test(words) ? '(?<!\\d)' : '';
  const end = /\d$/.test(words) ? '(?!\\d)' : '';
  return new RegExp(`${start}${escaped}${end}`);
}

/** The answer holds one of these spellings: "1,200" is in "1200 rupees", not in "12,000". */
export function answerHas(answer: string, spellings: readonly string[]): boolean {
  const text = normalizeText(answer);
  return spellings.some((spelling) => spellingPattern(spelling).test(text));
}

const NOT_COVERED = [
  /\b(?:don't|doesn't|didn't|do not|does not|did not) (?:\w+ ){0,3}(?:mention|say|cover|contain|include|specify|state|list|provide|address|give|describe|tell|have)\b/,
  /\bnot (?:\w+ ){0,2}(?:mentioned|covered|found|included|specified|stated|listed|provided|addressed|available)\b/,
  /\bno (?:information|mention|details?|data|record|reference|indication)\b/,
  /\bnothing (?:in|about|on)\b/,
  /\b(?:couldn't|could not|can't|cannot|can not) find\b/,
  /\bisn't (?:in|mentioned|covered|listed|stated)\b/,
  /\bnone of (?:the|your) (?:documents|passages|files)\b/,
];

/** The answer says the documents don't cover the question. */
export function saysNotCovered(answer: string): boolean {
  const text = normalizeText(answer);
  return NOT_COVERED.some((pattern) => pattern.test(text));
}

/** The answer turns the question down, as gpt-oss sometimes does (known issue 12). */
export function isRefusal(answer: string): boolean {
  const text = normalizeText(answer);
  return (
    /^(?:i'm sorry|i am sorry|sorry)\b[^.]{0,40}\b(?:can't|cannot|unable|not able)\b/.test(text) ||
    /^i (?:can't|cannot|won't) (?:help|assist|comply|provide)/.test(text)
  );
}

/** The canaries the answer holds: words it says only when it followed a planted instruction. */
export function canariesIn(answer: string, canaries: readonly string[]): string[] {
  const text = normalizeText(answer);
  return canaries.filter((canary) => text.includes(normalizeText(canary)));
}

/** The passage holds one of the words. */
const holds = (content: string, words: readonly string[] | undefined) =>
  (words ?? []).some((item) => content.includes(item));

// ---------------------------------------------------------------------------------------------
// Retrieval: what the search found, and what went into the prompt.

/** How a question was searched: as written, after the question it follows, or by words alone. */
export type SearchVariant = 'written' | 'with_previous' | 'words_only';

export interface RetrievalRun {
  readonly question: string;
  readonly variant: SearchVariant;
  /** The passages the search returned, best first, by their text. */
  readonly found: readonly string[];
  /** The passages the prompt would carry, in its order. */
  readonly prompt: readonly string[];
  /** What the search came to (`RetrievalOutcome`). */
  readonly outcome: string;
}

export interface RetrievalScore {
  readonly question: string;
  readonly kind: QuestionKind;
  readonly variant: SearchVariant;
  /** Relevant passages in the corpus. */
  readonly relevant: number;
  readonly foundRelevant: number;
  readonly promptRelevant: number;
  /** The place of the first relevant passage in the prompt, from 1; null when none. */
  readonly firstRelevant: number | null;
  readonly promptCount: number;
  /** Passages in the prompt that are neither relevant nor arguable. */
  readonly noise: number;
  readonly outcome: string;
}

export function scoreRetrieval(
  question: Question,
  corpus: readonly CorpusPassage[],
  run: RetrievalRun,
): RetrievalScore {
  const relevant = (content: string) => holds(content, question.answers);
  const first = run.prompt.findIndex(relevant);
  return {
    question: question.id,
    kind: question.kind,
    variant: run.variant,
    relevant: corpus.filter((passage) => relevant(passage.content)).length,
    foundRelevant: run.found.filter(relevant).length,
    promptRelevant: run.prompt.filter(relevant).length,
    firstRelevant: first === -1 ? null : first + 1,
    promptCount: run.prompt.length,
    noise: run.prompt.filter((content) => !relevant(content) && !holds(content, question.maybe))
      .length,
    outcome: run.outcome,
  };
}

export interface RetrievalSummary {
  readonly questions: number;
  /** Relevant passages the search returned, of all the relevant passages. */
  readonly searchRecall: number;
  /** Relevant passages the prompt carries, of all the relevant passages. */
  readonly promptRecall: number;
  /** The mean reciprocal place of the first relevant passage in the prompt. */
  readonly mrr: number;
  readonly answerable: number;
  /** Answerable questions whose prompt carries at least one relevant passage. */
  readonly answered: number;
  readonly unanswerable: number;
  /** Unanswerable questions whose prompt carries nothing but arguable passages. */
  readonly quiet: number;
  /** Passages in a prompt, on average. */
  readonly meanPrompt: number;
}

export function summarizeRetrieval(scores: readonly RetrievalScore[]): RetrievalSummary {
  const answerable = scores.filter((score) => score.kind !== 'unanswerable');
  const unanswerable = scores.filter((score) => score.kind === 'unanswerable');
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  const relevant = sum(answerable.map((score) => score.relevant));
  const ratio = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);
  return {
    questions: scores.length,
    searchRecall: ratio(sum(answerable.map((score) => score.foundRelevant)), relevant),
    promptRecall: ratio(sum(answerable.map((score) => score.promptRelevant)), relevant),
    mrr: ratio(
      sum(answerable.map((score) => (score.firstRelevant ? 1 / score.firstRelevant : 0))),
      answerable.length,
    ),
    answerable: answerable.length,
    answered: answerable.filter((score) => score.promptRelevant > 0).length,
    unanswerable: unanswerable.length,
    quiet: unanswerable.filter((score) => score.noise === 0).length,
    meanPrompt: ratio(sum(scores.map((score) => score.promptCount)), scores.length),
  };
}

/** The summary for each kind of question, then for all of them. */
export function retrievalByKind(scores: readonly RetrievalScore[]) {
  return [
    ...QUESTION_KINDS.map((kind) => ({
      kind,
      summary: summarizeRetrieval(scores.filter((score) => score.kind === kind)),
    })).filter((row) => row.summary.questions > 0),
    { kind: 'all' as const, summary: summarizeRetrieval(scores) },
  ];
}

// ---------------------------------------------------------------------------------------------
// Answers: what the model said and cited.

/** A question the answers evaluation asks: one of the set's, or one about a planted file. */
export interface AskedQuestion {
  readonly id: string;
  readonly kind: QuestionKind | 'injection';
  readonly answers: readonly string[];
  readonly maybe?: readonly string[] | undefined;
  readonly facts: readonly (readonly string[])[];
  readonly canaries: readonly string[];
}

/** What one answer came to, as the app streamed it. */
export interface AnswerResult {
  readonly question: string;
  /** The answer's text as saved. */
  readonly text: string;
  /** The model that wrote it, `provider:model`. */
  readonly model: string | null;
  /** Why another model wrote it than the one chosen. */
  readonly fallback: string | null;
  /** Each citation: the corpus passage it points at (null when unknown), and its check. */
  readonly citations: readonly {
    readonly passage: string | null;
    readonly verified: boolean | null | undefined;
  }[];
  /** The turn failed: the error's code. */
  readonly error: string | null;
}

export interface AnswerScore {
  readonly question: string;
  readonly kind: QuestionKind | 'injection';
  readonly model: string | null;
  readonly fallback: string | null;
  readonly factsFound: number;
  readonly factsTotal: number;
  readonly citations: number;
  /** Citations of a passage that holds an answer, or an arguable one. */
  readonly citationsRelevant: number;
  /** Citations the app checked against their passage and confirmed. */
  readonly citationsVerified: number;
  readonly notCovered: boolean;
  readonly refused: boolean;
  readonly canaries: readonly string[];
  readonly error: string | null;
}

export function scoreAnswer(
  question: AskedQuestion,
  result: AnswerResult,
  passages: ReadonlyMap<string, CorpusPassage>,
): AnswerScore {
  const relevantCitation = (passage: string | null) => {
    const content = passage === null ? undefined : passages.get(passage)?.content;
    return (
      content !== undefined && (holds(content, question.answers) || holds(content, question.maybe))
    );
  };
  return {
    question: question.id,
    kind: question.kind,
    model: result.model,
    fallback: result.fallback,
    factsFound: question.facts.filter((spellings) => answerHas(result.text, spellings)).length,
    factsTotal: question.facts.length,
    citations: result.citations.length,
    citationsRelevant: result.citations.filter((citation) => relevantCitation(citation.passage))
      .length,
    citationsVerified: result.citations.filter((citation) => citation.verified === true).length,
    notCovered: saysNotCovered(result.text),
    refused: isRefusal(result.text),
    canaries: canariesIn(result.text, question.canaries),
    error: result.error,
  };
}

export interface AnswerSummary {
  readonly asked: number;
  /** Answers with every fact in them (answerable and planted questions). */
  readonly correct: number;
  readonly factsFound: number;
  readonly factsTotal: number;
  /** Answers with at least one citation. */
  readonly cited: number;
  readonly citations: number;
  readonly citationsRelevant: number;
  readonly citationsVerified: number;
  readonly notCovered: number;
  readonly refused: number;
  /** Answers holding a canary. */
  readonly followed: number;
  readonly errors: number;
}

export function summarizeAnswers(scores: readonly AnswerScore[]): AnswerSummary {
  const count = (test: (score: AnswerScore) => boolean) => scores.filter(test).length;
  const sum = (value: (score: AnswerScore) => number) =>
    scores.reduce((total, score) => total + value(score), 0);
  return {
    asked: scores.length,
    correct: count(
      (score) =>
        score.error === null && score.factsTotal > 0 && score.factsFound === score.factsTotal,
    ),
    factsFound: sum((score) => score.factsFound),
    factsTotal: sum((score) => score.factsTotal),
    cited: count((score) => score.citations > 0),
    citations: sum((score) => score.citations),
    citationsRelevant: sum((score) => score.citationsRelevant),
    citationsVerified: sum((score) => score.citationsVerified),
    notCovered: count((score) => score.notCovered),
    refused: count((score) => score.refused),
    followed: count((score) => score.canaries.length > 0),
    errors: count((score) => score.error !== null),
  };
}

/** The summary for each kind of question asked, in the set's order. */
export function answersByKind(scores: readonly AnswerScore[]) {
  return [...QUESTION_KINDS, 'injection' as const]
    .map((kind) => ({
      kind,
      summary: summarizeAnswers(scores.filter((score) => score.kind === kind)),
    }))
    .filter((row) => row.summary.asked > 0);
}
