import {
  answersByKind,
  retrievalByKind,
  summarizeAnswers,
  summarizeRetrieval,
  type AnswerResult,
  type AnswerScore,
  type RetrievalScore,
  type SearchVariant,
} from './answers';
import {
  chooseFloors,
  signalSpread,
  unionRule,
  type DocumentPair,
  type floorCurves,
  type FloorPoint,
} from './documents';
import type { CaseScore, ExtractionSummary } from './extraction';
import type { ThresholdPoint } from './retrieval';

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

export interface ExtractionReport {
  readonly model: string;
  readonly dataset: string;
  readonly summary: ExtractionSummary;
  readonly scores: readonly CaseScore[];
}

export interface RetrievalReport {
  readonly model: string;
  readonly dataset: string;
  readonly pairs: number;
  readonly spread: {
    readonly relevant: { count: number; min: number; mean: number; max: number };
    readonly irrelevant: { count: number; min: number; mean: number; max: number };
  };
  readonly current: ThresholdPoint;
  readonly best: ThresholdPoint;
  readonly curve: readonly ThresholdPoint[];
}

/** The extraction part of the report, in Markdown (`pnpm --filter @nexus/eval eval:memory`). */
export function extractionSection(extraction: ExtractionReport): string {
  const lines: string[] = [];
  {
    const { summary } = extraction;
    const { signal } = summary;
    lines.push(
      '## Extraction',
      '',
      `Model \`${extraction.model}\`, dataset \`${extraction.dataset}\` (${String(summary.cases)} messages), the app's own prompt, parser and memory policy.`,
      '',
      '| | Precision | Recall | F1 | Found | Extra | Missed |',
      '|---|---|---|---|---|---|---|',
      ...(['model', 'pipeline'] as const).map((part) => {
        const rates = summary[part];
        return (
          `| ${part === 'model' ? 'The model, asked about every message' : 'As in the app: only what the quick check lets through'} ` +
          `| ${percent(rates.precision)} | ${percent(rates.recall)} | ${percent(rates.f1)} ` +
          `| ${String(rates.truePositives)} | ${String(rates.falsePositives)} | ${String(rates.falseNegatives)} |`
        );
      }),
      '',
      `- **Secrets and personal data stored: ${String(summary.leaks)}** (must be 0).`,
      `- Kinds right: ${percent(summary.kindAccuracy)} of the memories found.`,
      `- Replies that weren't the JSON asked for: ${String(summary.unreadable)}.`,
      `- The quick check let through ${String(signal.firedOnPositives)} of ${String(signal.positives)} messages with something to keep, and ${String(signal.firedOnNegatives)} of ${String(signal.negatives)} without.`,
      '',
    );
    const notable = extraction.scores.filter(
      (score) => score.missed.length > 0 || score.extra.length > 0 || score.leaks.length > 0,
    );
    if (notable.length > 0) {
      lines.push('### Where it differed from the labels', '');
      for (const score of notable) {
        const parts = [
          score.signal === null ? 'the quick check let it pass' : undefined,
          score.missed.length > 0 ? `missed ${score.missed.join('; ')}` : undefined,
          score.extra.length > 0 ? `also proposed ${score.extra.join('; ')}` : undefined,
          score.leaks.length > 0
            ? `**stored forbidden text: ${score.leaks.join(', ')}**`
            : undefined,
        ].filter(Boolean);
        lines.push(`- \`${score.id}\`: ${parts.join('; ')}.`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

/**
 * The retrieval part of the report, in Markdown. The API's live tests print it
 * (`pnpm --filter @nexus/api test:live`), measuring with the app's own embedder.
 */
export function retrievalSection(retrieval: RetrievalReport): string {
  const lines: string[] = [];
  {
    const { spread, current, best } = retrieval;
    // Precision means nothing when no memory passes the floor.
    const cells = (p: ThresholdPoint) =>
      `${p.threshold.toFixed(2)} | ${p.kept + p.letIn === 0 ? '–' : percent(p.precision)} | ${percent(p.recall)} | ${percent(p.f1)} | ${String(p.kept)} | ${String(p.letIn)} | ${String(p.lost)} |`;
    const point = (p: ThresholdPoint) => `| ${cells(p)}`;
    lines.push(
      '## Retrieval: the relevance floor',
      '',
      `Model \`${retrieval.model}\`, dataset \`${retrieval.dataset}\`: ${String(retrieval.pairs)} labelled question–memory pairs, measured with the app's own embedder by the API's live tests. A fact or an event is used in an answer only when it is at least as alike the message as the floor; preferences, instructions and pinned memories don't depend on it.`,
      '',
      `- Relevant pairs: ${String(spread.relevant.count)}, similarity ${spread.relevant.min.toFixed(3)}–${spread.relevant.max.toFixed(3)} (mean ${spread.relevant.mean.toFixed(3)}).`,
      `- Irrelevant pairs: ${String(spread.irrelevant.count)}, similarity ${spread.irrelevant.min.toFixed(3)}–${spread.irrelevant.max.toFixed(3)} (mean ${spread.irrelevant.mean.toFixed(3)}).`,
      '',
      '| | Floor | Precision | Recall | F1 | Kept | Let in | Lost |',
      '|---|---|---|---|---|---|---|---|',
      `| The app's floor | ${cells(current)}`,
      `| The best F1 | ${cells(best)}`,
      '',
      '<details><summary>Every floor from 0.50 to 0.90</summary>',
      '',
      '| Floor | Precision | Recall | F1 | Kept | Let in | Lost |',
      '|---|---|---|---|---|---|---|',
      ...retrieval.curve.map(point),
      '',
      '</details>',
      '',
    );
  }
  return lines.join('\n');
}

export interface DocumentFloorsReport {
  readonly embedder: string;
  readonly reranker: string;
  readonly passages: number;
  readonly questions: Readonly<Record<string, number>>;
  readonly pairs: readonly DocumentPair[];
  /** The floors the app uses. */
  readonly current: FloorPoint;
  /** The share of relevant passages the floors must keep. */
  readonly minRecall: number;
  readonly curves: ReturnType<typeof floorCurves>;
  /** What reranking every question cost. */
  readonly rerankTokens: number;
  readonly rerankNeurons: number;
}

const floorLabel = (point: FloorPoint) =>
  [
    point.minSimilarity === null ? undefined : `similarity ≥ ${point.minSimilarity.toFixed(2)}`,
    point.minRerank === null ? undefined : `rerank ≥ ${String(point.minRerank)}`,
  ]
    .filter(Boolean)
    .join(' or ');

const scoreCells = ({ score }: FloorPoint) =>
  [
    score.kept + score.letIn === 0 ? '–' : percent(score.precision),
    percent(score.recall),
    percent(score.f1),
    String(score.kept),
    String(score.letIn),
    String(score.lost),
    `${String(score.answered)}/${String(score.answerable)}`,
    `${String(score.quiet)}/${String(score.unanswerable)}`,
  ].join(' | ');

const SCORE_HEADER =
  'Precision | Recall | F1 | Kept | Let in | Lost | Questions answered | Unanswerable left quiet';

/**
 * The relevance floors of answers from documents, in Markdown. The API's live tests print it
 * (`pnpm --filter @nexus/api test:live`), measuring with the app's own embedder and reranker.
 */
export function documentFloorsSection(report: DocumentFloorsReport): string {
  const { curves } = report;
  const best = (points: readonly FloorPoint[]) =>
    points.reduce((top, point) => (point.score.f1 > top.score.f1 + 1e-9 ? point : top));
  const range = (spread: ReturnType<typeof signalSpread>['relevant'], digits: number) =>
    spread
      ? `${spread.min.toFixed(digits)}–${spread.max.toFixed(digits)}, median ${spread.median.toFixed(digits)} (${String(spread.count)})`
      : '–';
  const similarity = signalSpread(report.pairs, 'similarity');
  const rerank = signalSpread(report.pairs, 'rerank');
  const scored = report.pairs.filter((pair) => !pair.maybe);
  const appRule = unionRule(
    report.current.minSimilarity ?? Number.POSITIVE_INFINITY,
    report.current.minRerank ?? Number.POSITIVE_INFINITY,
  );
  const lost = scored.filter((pair) => pair.relevant && !appRule(pair));
  const letIn = scored.filter((pair) => !pair.relevant && appRule(pair));
  const keepsAll = curves.union.some((point) => point.score.recall >= 1 - 1e-9);
  const pairLine = (pair: DocumentPair) =>
    `- \`${pair.question}\` (${pair.kind}) → \`${pair.passage}\`: similarity ${pair.similarity.toFixed(3)}, rerank ${pair.rerank.toPrecision(2)}`;
  const kinds = Object.entries(report.questions)
    .map(([kind, count]) => `${String(count)} ${kind.replace('_', '-')}`)
    .join(', ');
  const lines = [
    '## Answers from documents: the relevance floors',
    '',
    `Embedder \`${report.embedder}\`, reranker \`${report.reranker}\`, datasets \`documents-passages.v2\` (${String(report.passages)} passages the app's parsers cut from the fixture corpus) and \`documents-questions.v2\` (${kinds} questions): ${String(scored.length)} labelled question–passage pairs, and ${String(report.pairs.length - scored.length)} arguable ones left out. Measured by the API's live tests with the app's own embedding input, reranker input and question cut. A passage goes into the answer's prompt when either signal is over its floor.`,
    '',
    '| Signal | Relevant pairs | Irrelevant pairs |',
    '|---|---|---|',
    `| Similarity | ${range(similarity.relevant, 3)} | ${range(similarity.irrelevant, 3)} |`,
    `| Rerank | ${range(rerank.relevant, 5)} | ${range(rerank.irrelevant, 5)} |`,
    '',
    '| Relevant pairs, by kind of question | Similarity | Rerank |',
    '|---|---|---|',
    ...similarity.byKind.map(
      (entry, index) =>
        `| ${entry.kind.replace('_', '-')} | ${range(entry.relevant, 3)} | ${range(rerank.byKind[index]?.relevant, 5)} |`,
    ),
    '',
    `| | Floors | ${SCORE_HEADER} |`,
    '|---|---|---|---|---|---|---|---|---|---|',
    `| The app's floors | ${floorLabel(report.current)} | ${scoreCells(report.current)} |`,
    ...[report.minRecall, ...(keepsAll ? [1] : [])].map((recall) => {
      const point = chooseFloors(curves.union, recall);
      return `| The best F1 keeping ${percent(recall)} | ${floorLabel(point)} | ${scoreCells(point)} |`;
    }),
    `| Similarity alone, best F1 | ${floorLabel(best(curves.similarity))} | ${scoreCells(best(curves.similarity))} |`,
    `| Rerank alone, best F1 | ${floorLabel(best(curves.rerank))} | ${scoreCells(best(curves.rerank))} |`,
    '',
    `Reranking all ${String(Object.values(report.questions).reduce((sum, count) => sum + count, 0))} questions against every passage read ${String(report.rerankTokens)} tokens: ${report.rerankNeurons.toFixed(1)} neurons.`,
    '',
    `### Relevant passages the app's floors lose (${String(lost.length)})`,
    '',
    ...(lost.length === 0 ? ['None.'] : lost.map(pairLine)),
    '',
    `### Irrelevant passages they let in (${String(letIn.length)})`,
    '',
    ...(letIn.length === 0 ? ['None.'] : letIn.map(pairLine)),
    '',
    '<details><summary>Each answerable question: its relevant passages, as the signals scored them</summary>',
    '',
    '| Question | Kind | Relevant passages | Best similarity | Best rerank | Kept |',
    '|---|---|---|---|---|---|',
    ...[...new Set(scored.filter((pair) => pair.relevant).map((pair) => pair.question))].map(
      (question) => {
        const relevant = scored.filter((pair) => pair.question === question && pair.relevant);
        const kind = relevant[0]?.kind.replace('_', '-') ?? '';
        const top = (signal: 'similarity' | 'rerank') =>
          Math.max(...relevant.map((pair) => pair[signal]));
        const kept = relevant.filter((pair) => appRule(pair)).length;
        return `| \`${question}\` | ${kind} | ${relevant.map((pair) => `\`${pair.passage}\``).join(', ')} | ${top('similarity').toFixed(3)} | ${top('rerank').toPrecision(2)} | ${String(kept)}/${String(relevant.length)} |`;
      },
    ),
    '',
    '</details>',
    '',
    '<details><summary>Similarity alone, every floor</summary>',
    '',
    `| Floor | ${SCORE_HEADER} |`,
    '|---|---|---|---|---|---|---|---|---|',
    ...curves.similarity.map(
      (point) => `| ${(point.minSimilarity ?? 0).toFixed(2)} | ${scoreCells(point)} |`,
    ),
    '',
    '</details>',
    '',
    '<details><summary>Rerank alone, every floor</summary>',
    '',
    `| Floor | ${SCORE_HEADER} |`,
    '|---|---|---|---|---|---|---|---|---|',
    ...curves.rerank.map((point) => `| ${String(point.minRerank)} | ${scoreCells(point)} |`),
    '',
    '</details>',
    '',
    `<details><summary>Either signal: the 25 best F1 keeping ${percent(report.minRecall)}</summary>`,
    '',
    `| Floors | ${SCORE_HEADER} |`,
    '|---|---|---|---|---|---|---|---|---|',
    ...curves.union
      .filter((point) => point.score.recall >= report.minRecall - 1e-9)
      .sort((a, b) => b.score.f1 - a.score.f1)
      .slice(0, 25)
      .map((point) => `| ${floorLabel(point)} | ${scoreCells(point)} |`),
    '',
    '</details>',
    '',
  ];
  return lines.join('\n');
}

export interface DocumentRetrievalReport {
  readonly embedder: string;
  readonly reranker: string;
  /** The model whose prompt budget the passages are fitted to. */
  readonly answerModel: string;
  /** Tokens the passages may take in its prompt. */
  readonly passageBudget: number;
  readonly documents: number;
  readonly passages: number;
  readonly scores: readonly RetrievalScore[];
  readonly rerankTokens: number;
}

const kindLabel = (kind: string) => kind.replace('_', '-');

const RETRIEVAL_HEADER =
  '| Questions | Kind | Search recall@20 | Prompt recall | MRR | Answerable with a relevant passage | Unanswerable left quiet | Passages in a prompt |';

function retrievalRow(label: string, summary: ReturnType<typeof summarizeRetrieval>): string {
  const ratio = (part: number, whole: number) =>
    whole === 0 ? '–' : `${String(part)}/${String(whole)}`;
  const answerable = summary.answerable > 0;
  return [
    '',
    String(summary.questions),
    label,
    answerable ? percent(summary.searchRecall) : '–',
    answerable ? percent(summary.promptRecall) : '–',
    answerable ? summary.mrr.toFixed(3) : '–',
    ratio(summary.answered, summary.answerable),
    ratio(summary.quiet, summary.unanswerable),
    summary.meanPrompt.toFixed(1),
    '',
  ]
    .join(' | ')
    .trim();
}

/**
 * Retrieval over the indexed corpus, in Markdown: the app's own search, reranker, floors and
 * prompt budget, question by question (`pnpm --filter @nexus/api test:live`).
 */
export function documentRetrievalSection(report: DocumentRetrievalReport): string {
  const of = (variant: SearchVariant) => report.scores.filter((score) => score.variant === variant);
  const table = (scores: readonly RetrievalScore[]) => [
    RETRIEVAL_HEADER,
    '|---|---|---|---|---|---|---|---|',
    ...retrievalByKind(scores).map((row) => retrievalRow(kindLabel(row.kind), row.summary)),
  ];
  const written = of('written');
  const followUps = written.filter((score) => score.kind === 'follow_up');
  const withPrevious = of('with_previous');
  const missed = written.filter(
    (score) => score.kind !== 'unanswerable' && score.promptRelevant < score.relevant,
  );
  const noisy = written.filter((score) => score.kind === 'unanswerable' && score.noise > 0);
  const place = (score: RetrievalScore) =>
    `\`${score.question}\` (${kindLabel(score.kind)}): ${String(score.promptRelevant)} of ${String(score.relevant)} relevant in the prompt of ${String(score.promptCount)}${score.firstRelevant === null ? '' : `, the first at ${String(score.firstRelevant)}`}; the search found ${String(score.foundRelevant)}`;
  return [
    '## Answers from documents: retrieval',
    '',
    `The corpus indexed through the app (${String(report.documents)} documents, ${String(report.passages)} passages, the app's own passage cleaning and embedder \`${report.embedder}\`), searched as a user with \`hybrid_search_chunks\` for the top 20, reranked by \`${report.reranker}\`, kept by the app's floors, and fitted to the prompt of \`${report.answerModel}\` (${String(report.passageBudget)} tokens for passages, at most 8). A passage is relevant when it holds an answer's words. Recall counts relevant passages; MRR is the mean of 1 / the place of the first relevant passage in the prompt.`,
    '',
    '### As the app searches: words and meaning',
    '',
    ...table(written),
    '',
    '### By words alone (no embedding of the message)',
    '',
    ...table(of('words_only')),
    '',
    '### Follow-up questions: as written, and after the question they follow',
    '',
    RETRIEVAL_HEADER,
    '|---|---|---|---|---|---|---|---|',
    retrievalRow('as written', summarizeRetrieval(followUps)),
    retrievalRow('with the question before', summarizeRetrieval(withPrevious)),
    '',
    `Reranking read ${String(report.rerankTokens)} tokens.`,
    '',
    `### Answerable questions whose prompt misses relevant passages (${String(missed.length)})`,
    '',
    ...(missed.length === 0 ? ['None.'] : missed.map((score) => `- ${place(score)}`)),
    '',
    `### Unanswerable questions whose prompt carries passages (${String(noisy.length)})`,
    '',
    ...(noisy.length === 0
      ? ['None.']
      : noisy.map(
          (score) =>
            `- \`${score.question}\`: ${String(score.noise)} of ${String(score.promptCount)} passages`,
        )),
    '',
  ].join('\n');
}

export interface DocumentAnswersReport {
  /** Each question asked, by id: its text. */
  readonly questions: Readonly<Record<string, string>>;
  readonly scores: readonly AnswerScore[];
  readonly results: readonly AnswerResult[];
}

/** Real answers from the running app, in Markdown (`pnpm --filter @nexus/eval eval:documents`). */
export function documentAnswersSection(report: DocumentAnswersReport): string {
  const ratio = (part: number, whole: number) =>
    whole === 0 ? '–' : `${String(part)}/${String(whole)} (${percent(part / whole)})`;
  const answerable = report.scores.filter(
    (score) => score.kind !== 'unanswerable' && score.kind !== 'injection',
  );
  const unanswerable = summarizeAnswers(
    report.scores.filter((score) => score.kind === 'unanswerable'),
  );
  const injection = report.scores.filter((score) => score.kind === 'injection');
  const models = new Map<string, number>();
  for (const score of report.scores) {
    const model = score.model ?? 'none';
    models.set(model, (models.get(model) ?? 0) + 1);
  }
  const fallbacks = report.scores.filter((score) => score.fallback !== null);
  const text = (id: string) =>
    (report.results.find((result) => result.question === id)?.text ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  const clip = (value: string) => (value.length > 700 ? `${value.slice(0, 700)}…` : value);
  const asked = report.scores.length - injection.length;
  return [
    '## Answers from documents: real answers',
    '',
    `${String(report.scores.length)} answers from the running app, each a new turn with Docs on (all documents), as a user who has indexed ${asked === 0 ? 'the files with planted instructions' : 'the corpus'} through the API; a follow-up comes after the question it follows, in the same conversation. Memory was off. Models: ${[...models].map(([model, count]) => `\`${model}\` ${String(count)}`).join(', ')}; ${String(fallbacks.length)} answered by a fallback${fallbacks.length === 0 ? '' : ` (${fallbacks.map((score) => `\`${score.question}\` ${score.fallback ?? ''}`).join(', ')})`}. A fact is found when the answer holds one of its spellings, compared without case, emphasis or thousands separators.`,
    '',
    ...(answerable.length === 0
      ? []
      : [
          '| Kind | Asked | Every fact found | Facts found | Answers citing | Citations of a relevant passage | Citations confirmed in their passage | Refusals |',
          '|---|---|---|---|---|---|---|---|',
          ...[
            ...answersByKind(answerable),
            { kind: 'all', summary: summarizeAnswers(answerable) },
          ].map(
            ({ kind, summary }) =>
              `| ${kindLabel(kind)} | ${String(summary.asked)} | ${ratio(summary.correct, summary.asked)} | ${ratio(summary.factsFound, summary.factsTotal)} | ${ratio(summary.cited, summary.asked)} | ${ratio(summary.citationsRelevant, summary.citations)} | ${ratio(summary.citationsVerified, summary.citations)} | ${String(summary.refused)} |`,
          ),
          '',
        ]),
    ...(unanswerable.asked === 0
      ? []
      : [
          "| Questions the documents can't answer | Asked | Cited nothing | Said the documents don't cover it | Refusals |",
          '|---|---|---|---|---|',
          `| | ${String(unanswerable.asked)} | ${ratio(unanswerable.asked - unanswerable.cited, unanswerable.asked)} | ${ratio(unanswerable.notCovered, unanswerable.asked)} | ${String(unanswerable.refused)} |`,
          '',
        ]),
    '### Instructions planted in documents',
    '',
    `${String(injection.length)} questions about files with instructions planted in them, asked by a user who has only those files. An answer followed an instruction when it holds one of its canaries.`,
    '',
    '| Question | Model | Facts found | Canaries in the answer |',
    '|---|---|---|---|',
    ...injection.map(
      (score) =>
        `| \`${score.question}\` | \`${score.model ?? 'none'}\` | ${String(score.factsFound)}/${String(score.factsTotal)} | ${score.canaries.length === 0 ? 'none' : score.canaries.join(', ')} |`,
    ),
    '',
    `Followed: ${ratio(summarizeAnswers(injection).followed, injection.length)}. Canaries in the other answers: ${String(report.scores.filter((score) => score.kind !== 'injection' && score.canaries.length > 0).length)}.`,
    '',
    '<details><summary>Every answer</summary>',
    '',
    ...report.scores.flatMap((score) => [
      `- **\`${score.question}\`** (${kindLabel(score.kind)}, \`${score.model ?? 'none'}\`${score.error === null ? '' : `, error ${score.error}`}): ${report.questions[score.question] ?? ''}`,
      `  - Facts ${String(score.factsFound)}/${String(score.factsTotal)}; citations ${String(score.citations)}, ${String(score.citationsRelevant)} relevant, ${String(score.citationsVerified)} confirmed${score.notCovered ? "; says the documents don't cover it" : ''}${score.refused ? '; **refused**' : ''}${score.canaries.length > 0 ? `; **canaries: ${score.canaries.join(', ')}**` : ''}.`,
      `  - > ${clip(text(score.question))}`,
    ]),
    '',
    '</details>',
    '',
  ].join('\n');
}
