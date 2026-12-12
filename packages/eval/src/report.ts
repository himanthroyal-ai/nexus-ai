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
