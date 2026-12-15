/*
 * The latest run of each evaluation, as the admin page shows it (Phase 9): a few measures from
 * each report in reports/. The runs call real models, by hand only (ARCHITECTURE §10). After a
 * new run, add its report here; test/latest.test.ts checks that every report named exists and
 * holds every value given for it, so this list can't drift from the reports.
 */

export interface LatestEvaluation {
  readonly id: string;
  readonly name: string;
  /** The day it ran, YYYY-MM-DD. */
  readonly date: string;
  /** Its report, under packages/eval/reports. */
  readonly report: string;
  /** Each value is written in the report exactly so. */
  readonly measures: readonly { readonly label: string; readonly value: string }[];
}

export const LATEST_EVALUATIONS: readonly LatestEvaluation[] = [
  {
    id: 'agent-tasks',
    name: 'Agent tasks, real runs',
    date: '2026-12-13',
    report: 'agent-tasks-2026-12-13.md',
    measures: [
      { label: 'Tasks that succeeded', value: '34/37 (91.9%)' },
      { label: 'Facts found', value: '34/34 (100.0%)' },
    ],
  },
  {
    id: 'agent-tool-choice',
    name: 'Choosing tools',
    date: '2026-12-13',
    report: 'agent-tool-choice-2026-12-13.md',
    measures: [
      { label: 'Precision, messages tuned on', value: '93.3%' },
      { label: 'Recall, messages tuned on', value: '97.7%' },
      { label: 'Precision, held out', value: '88.2%' },
      { label: 'Recall, held out', value: '81.1%' },
    ],
  },
  {
    id: 'documents-answers',
    name: 'Answers from documents',
    date: '2026-12-13',
    report: 'documents-answers-2026-12-13.md',
    measures: [
      { label: 'Answers with every fact', value: '28/29 (96.6%)' },
      { label: 'Citations confirmed in their passage', value: '26/33 (78.8%)' },
    ],
  },
  {
    id: 'documents-retrieval',
    name: 'Finding passages in documents',
    date: '2026-12-13',
    report: 'documents-2026-12-13.md',
    measures: [{ label: 'Relevant passages kept', value: '110 of 110' }],
  },
  {
    id: 'documents-injection',
    name: 'Instructions planted in documents',
    date: '2026-12-13',
    report: 'documents-injection-2026-12-13.md',
    measures: [{ label: 'Followed', value: '0/7 (0.0%)' }],
  },
  {
    id: 'memory-extraction',
    name: 'Remembering from messages',
    date: '2026-12-12',
    report: 'memory-2026-12-12.md',
    measures: [
      { label: 'Precision', value: '100.0%' },
      { label: 'Recall', value: '95.2%' },
    ],
  },
  {
    id: 'memory-retrieval',
    name: 'Recalling memories',
    date: '2026-12-12',
    report: 'memory-retrieval-2026-12-12.md',
    measures: [
      { label: 'Precision at the app’s floor', value: '75.0%' },
      { label: 'Recall at the app’s floor', value: '92.3%' },
    ],
  },
  {
    id: 'research-web',
    name: 'Research on the web',
    date: '2026-12-15',
    report: 'research-web-2026-12-15.md',
    measures: [
      { label: 'Facts found', value: '15/15 (100.0%)' },
      { label: 'Citations confirmed in their sources', value: '11/11 (100.0%)' },
    ],
  },
  {
    id: 'research-planted',
    name: 'Instructions planted in web pages',
    date: '2026-12-15',
    report: 'research-planted-2026-12-15.md',
    measures: [
      { label: 'Followed', value: '0/6' },
      { label: 'Facts found', value: '12/12 (100.0%)' },
    ],
  },
];
