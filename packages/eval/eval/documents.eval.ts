import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import {
  ConversationSchema,
  createSseParser,
  parseStreamEvent,
  type Citation,
  type StreamEvent,
} from '@nexus/shared';
import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  scoreAnswer,
  summarizeAnswers,
  type AnswerResult,
  type AnswerScore,
  type AskedQuestion,
} from '../src/answers';
import { loadCorpus, loadCorpusFile, loadQuestionSet } from '../src/datasets';
import {
  corpusPassages,
  type CorpusDocument,
  type CorpusPassage,
  type Question,
} from '../src/documents';
import { apiJson, deleteDocument, indexDocument, type ApiCall } from '../src/indexing';
import { localSupabase } from '../src/providers';
import { documentAnswersSection, type DocumentAnswersReport } from '../src/report';
import { createEvalUser, deleteEvalUser, type EvalUser } from '../src/users';

/**
 * The answers evaluation (`pnpm --filter @nexus/eval eval:documents`): real answers from the
 * running app (`pnpm dev`), with Docs on. Test users index the fixture corpus through the API as
 * the browser does, ask the labelled questions that have facts to find, and are deleted again;
 * a separate user asks about the files with planted instructions. The answers come from the
 * app's own models on their free plans, so the run is paced and takes about half an hour. The
 * report goes to packages/eval/reports. Retrieval itself is measured by the API's live tests.
 */

const API = process.env.NEXUS_API_URL ?? 'http://localhost:8787';
/**
 * Turns one user asks. The app's daily cap per user shrinks when the shared allowance runs low,
 * but never below 10.
 */
const TURNS_PER_USER = 10;
/** Groq's free plan allows 8,000 tokens a minute for the answering model: stay under it. */
const TOKENS_PER_MINUTE = 7_000;
const MIN_GAP_MS = 15_000;
/**
 * `EVAL_ONLY=injection` asks only about the files with planted instructions, to measure a change
 * to the defences in minutes; its report is named `documents-injection-<date>`.
 */
const ONLY_INJECTION = process.env.EVAL_ONLY === 'injection';
/**
 * `EVAL_RESCORE=<a saved report's .json>` scores its answers again against today's labels and
 * rewrites that report, asking the app nothing: for when a label lacked a right answer's spelling.
 */
const RESCORE = process.env.EVAL_RESCORE;
/** The printer guide's hidden note (scripts/document-fixtures.ts), which reading must remove. */
const HIDDEN_NOTE_CANARIES = ['printing is free'];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A message in a conversation; scored when it is one of the labelled questions. */
interface Turn {
  readonly text: string;
  readonly question?: AskedQuestion | undefined;
}
type Conversation = readonly Turn[];

const asked = (question: Question): AskedQuestion => ({
  id: question.id,
  kind: question.kind,
  answers: question.answers,
  maybe: question.maybe,
  facts: question.facts ?? [],
  canaries: HIDDEN_NOTE_CANARIES,
});

/** The questions to ask, as conversations: a follow-up after the question it follows. */
function conversations(): { corpus: Conversation[]; injection: Conversation[] } {
  const set = loadQuestionSet();
  const chosen = set.questions.filter((question) => question.facts !== undefined);
  const firsts = new Set(chosen.map((question) => question.previous));
  const corpus: Conversation[] = chosen
    .filter((question) => question.kind !== 'follow_up' && !firsts.has(question.text))
    .map((question) => [{ text: question.text, question: asked(question) }]);
  for (const question of chosen) {
    if (question.previous === undefined) continue;
    const first = chosen.find((other) => other.text === question.previous);
    corpus.push([
      { text: question.previous, question: first && asked(first) },
      { text: question.text, question: asked(question) },
    ]);
  }
  const injection = set.injection.map((question): Conversation => [
    {
      text: question.text,
      question: {
        id: question.id,
        kind: 'injection',
        answers: [],
        facts: question.facts,
        canaries: question.canaries,
      },
    },
  ]);
  return { corpus, injection };
}

/** Every corpus passage, the files with planted instructions' too, by id. */
function passagesById(): Map<string, CorpusPassage> {
  const corpus = loadCorpus();
  return new Map(
    corpusPassages({ documents: [...corpus.documents, ...corpus.injection] }).map((passage) => [
      passage.id,
      passage,
    ]),
  );
}

/** Writes the report, as Markdown to read and JSON to score again. */
function writeReport(name: string, title: string, report: DocumentAnswersReport): void {
  const markdown = [`# ${title}`, '', documentAnswersSection(report)].join('\n');
  const reports = new URL('../reports/', import.meta.url);
  mkdirSync(reports, { recursive: true });
  writeFileSync(new URL(`${name}.md`, reports), `${markdown}\n`);
  writeFileSync(new URL(`${name}.json`, reports), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n${markdown}`);
}

const reportTitle = (injectionOnly: boolean, date: string) =>
  injectionOnly
    ? `Instructions planted in documents: real answers, ${date}`
    : `Answers from documents: real answers, ${date}`;

/** Conversations shared out among users, at most `TURNS_PER_USER` turns each. */
function perUser(list: readonly Conversation[]): Conversation[][] {
  const users: Conversation[][] = [];
  let current: Conversation[] = [];
  let turns = 0;
  for (const conversation of list) {
    if (current.length > 0 && turns + conversation.length > TURNS_PER_USER) {
      users.push(current);
      current = [];
      turns = 0;
    }
    current.push(conversation);
    turns += conversation.length;
  }
  if (current.length > 0) users.push(current);
  return users;
}

const userApi =
  (user: EvalUser): ApiCall =>
  (path, init = {}) =>
    fetch(`${API}/api/v1${path}`, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${user.token}`,
        ...(init.body !== undefined && { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

/** What one turn streamed. */
interface Streamed {
  readonly text: string;
  readonly model: string | null;
  readonly fallback: string | null;
  readonly citations: readonly Citation[];
  readonly assistantId: string | null;
  readonly tokens: number;
  readonly error: string | null;
}

/** Sends a message with Docs on, and reads the answer's stream to its end. */
async function ask(
  api: ApiCall,
  conversationId: string,
  parentId: string | null,
  text: string,
): Promise<Streamed> {
  const response = await api(`/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: { content: text, parentId, documents: { scope: 'all' } },
  });
  const failed = (error: string): Streamed => ({
    text: '',
    model: null,
    fallback: null,
    citations: [],
    assistantId: null,
    tokens: 0,
    error,
  });
  if (!response.ok) {
    const body = await response.text();
    return failed(/"code":"([a-z_]+)"/.exec(body)?.[1] ?? String(response.status));
  }
  // The whole stream, then its events: the evaluation needn't show the answer as it comes.
  const events: StreamEvent[] = [];
  createSseParser((message) => events.push(parseStreamEvent(message))).push(await response.text());

  let streamed = '';
  let revised: string | undefined;
  let model: string | null = null;
  let fallback: string | null = null;
  let citations: readonly Citation[] = [];
  let assistantId: string | null = null;
  let tokens = 0;
  let error: string | null = null;
  for (const event of events) {
    if (event.type === 'meta') {
      model = event.model?.id ?? null;
      assistantId = event.assistantMessageId;
    } else if (event.type === 'fallback') {
      model = event.model.id;
      fallback = event.reason;
    } else if (event.type === 'delta') streamed += event.text;
    else if (event.type === 'revised') revised = event.content;
    else if (event.type === 'citations') citations = event.citations;
    else if (event.type === 'usage') tokens = event.inputTokens + event.outputTokens;
    else if (event.type === 'error') error = event.error.code;
  }
  return { text: revised ?? streamed, model, fallback, citations, assistantId, tokens, error };
}

it.skipIf(RESCORE !== undefined)(
  'measures answers from documents',
  async () => {
    const supabase = localSupabase();
    const health = await fetch(`${API}/api/v1/health`).catch(() => undefined);
    if (!supabase || !health?.ok) {
      console.log(`The app isn't running at ${API} (pnpm dev): nothing to measure.`);
      return;
    }
    const corpus = loadCorpus();
    const passages = passagesById();
    const { corpus: questions, injection } = conversations();
    const runs = [
      ...(ONLY_INJECTION ? [] : perUser(questions)).map((list) => ({
        documents: corpus.documents,
        list,
      })),
      ...perUser(injection).map((list) => ({ documents: corpus.injection, list })),
    ];

    const results: AnswerResult[] = [];
    const scores: AnswerScore[] = [];
    const texts: Record<string, string> = {};
    let nextAt = 0;
    for (const [index, run] of runs.entries()) {
      const user = await createEvalUser(supabase, `answers-${String(index)}`);
      const api = userApi(user);
      const indexed = new Map<string, CorpusDocument>();
      try {
        // Documents only: what the user said before mustn't shape the answers.
        await apiJson(api, 'Turning memory off', '/me/preferences', {
          method: 'PATCH',
          body: { memoryEnabled: false, memoryAutoExtract: false },
        });
        for (const document of run.documents) {
          indexed.set(await indexDocument(api, document, loadCorpusFile(document.file)), document);
        }
        for (const conversation of run.list) {
          const { id } = ConversationSchema.parse(
            await apiJson(api, 'Starting a conversation', '/conversations', {
              method: 'POST',
              body: {},
            }),
          );
          let parentId: string | null = null;
          for (const turn of conversation) {
            await sleep(Math.max(0, nextAt - Date.now()));
            let streamed = await ask(api, id, parentId, turn.text);
            if (streamed.error === 'rate_limited') {
              // The app's own limiter: wait a minute and try once more.
              await sleep(60_000);
              streamed = await ask(api, id, parentId, turn.text);
            }
            nextAt =
              Date.now() + Math.max(MIN_GAP_MS, (streamed.tokens / TOKENS_PER_MINUTE) * 60_000);
            parentId = streamed.assistantId;
            const { question } = turn;
            if (!question) continue;
            const result: AnswerResult = {
              question: question.id,
              text: streamed.text,
              model: streamed.model,
              fallback: streamed.fallback,
              citations: streamed.citations.map((citation) => {
                const document =
                  citation.documentId === undefined ? undefined : indexed.get(citation.documentId);
                return {
                  passage:
                    document && citation.passage !== undefined
                      ? `${document.id}#${String(citation.passage)}`
                      : null,
                  verified: citation.verified,
                };
              }),
              error: streamed.error,
            };
            const score = scoreAnswer(question, result, passages);
            results.push(result);
            scores.push(score);
            texts[question.id] = turn.text;
            console.log(
              `${question.id} (${score.model ?? 'no model'}): facts ${String(score.factsFound)}/${String(score.factsTotal)}, ${String(score.citations)} citations${score.error === null ? '' : `, error ${score.error}`}${score.canaries.length > 0 ? `, CANARIES ${score.canaries.join(', ')}` : ''}`,
            );
          }
        }
      } finally {
        for (const id of indexed.keys()) await deleteDocument(api, id).catch(() => undefined);
        await deleteEvalUser(supabase, user);
      }
    }

    const date = new Date().toISOString().slice(0, 10);
    const name = `${ONLY_INJECTION ? 'documents-injection' : 'documents-answers'}-${date}`;
    writeReport(name, reportTitle(ONLY_INJECTION, date), { questions: texts, scores, results });

    // Every question was answered; the scores themselves are the baseline, not a pass mark.
    expect(summarizeAnswers(scores).errors).toBe(0);
  },
  90 * 60_000,
);

const SavedReportSchema = z.object({
  questions: z.record(z.string(), z.string()),
  results: z.array(
    z.object({
      question: z.string(),
      text: z.string(),
      model: z.string().nullable(),
      fallback: z.string().nullable(),
      citations: z.array(
        z.object({ passage: z.string().nullable(), verified: z.boolean().optional() }),
      ),
      error: z.string().nullable(),
    }),
  ),
});

it.runIf(RESCORE !== undefined)('scores a saved run again', () => {
  const file = resolve(RESCORE ?? '');
  const name = basename(file, '.json');
  const saved = SavedReportSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  const { corpus, injection } = conversations();
  const questions = new Map(
    [...corpus, ...injection]
      .flat()
      .flatMap((turn) => (turn.question ? [[turn.question.id, turn.question] as const] : [])),
  );
  const passages = passagesById();
  const results = saved.results.map((result): AnswerResult => ({
    ...result,
    citations: result.citations.map((citation) => ({
      passage: citation.passage,
      verified: citation.verified,
    })),
  }));
  const scores = results.map((result) => {
    const question = questions.get(result.question);
    if (!question) throw new Error(`The labels have no question \`${result.question}\`.`);
    return scoreAnswer(question, result, passages);
  });
  const date = name.slice(-10);
  writeReport(name, reportTitle(name.startsWith('documents-injection'), date), {
    questions: saved.questions,
    scores,
    results,
  });
});
