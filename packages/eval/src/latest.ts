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
    date: '2026-12-16',
    report: 'agent-tool-choice-2026-12-16.md',
    measures: [
      { label: 'Recall, messages tuned on', value: '100.0%' },
      { label: 'Precision, the second set held out', value: '97.5%' },
      { label: 'Recall, the second set held out', value: '84.8%' },
      { label: 'Held out, offered exactly what they need', value: '57/64 (89.1%)' },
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
    id: 'summaries',
    name: 'The rolling summary',
    date: '2026-12-16',
    report: 'summaries-after-2026-12-16.md',
    measures: [
      { label: 'Older facts still kept after two folds, run 1', value: '27/28 (96.4%)' },
      { label: 'Older facts still kept after two folds, run 2', value: '24/28 (85.7%)' },
    ],
  },
  {
    id: 'titles',
    name: 'Conversation titles',
    date: '2026-12-16',
    report: 'titles-after-2026-12-16.md',
    measures: [
      { label: 'Good titles of 40 tuned on, run 1', value: '38' },
      { label: 'Good titles of 30 held out, run 1', value: '28' },
    ],
  },
  {
    id: 'memory-signals',
    name: 'The memory quick check in other languages',
    date: '2026-12-16',
    report: 'memory-signals-after-2026-12-16.md',
    measures: [
      { label: 'Worth remembering, held out, let through', value: '16/17 (94.1%)' },
      { label: 'New phrasings, held out, let through', value: '13/15 (86.7%)' },
      { label: 'Nothing lasting, held out, let through anyway', value: '0/17 (0.0%)' },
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
  {
    id: 'self-knowledge',
    name: 'What NEXUS knows about itself',
    date: '2026-12-25',
    report: 'self-knowledge-review-final-2026-12-25.md',
    measures: [
      { label: 'Questions answered right', value: '14/18 (78%)' },
      { label: 'Before the facts were added', value: '6/18 (33%)' },
    ],
  },
];
