import {
  answerReserve,
  DOCUMENT_RETRIEVAL,
  fitPassages,
  MODELS,
  promptBudget,
  requestTokenLimit,
  type RankedPassage,
} from '@nexus/core';
import {
  retrievalByKind,
  scoreRetrieval,
  type RetrievalScore,
  type SearchVariant,
} from '@nexus/eval/answers';
import passageData from '@nexus/eval/datasets/documents-passages.v2.json';
import questionData from '@nexus/eval/datasets/documents-questions.v2.json';
import {
  corpusPassages,
  CorpusSchema,
  QuestionSetSchema,
  type Question,
} from '@nexus/eval/documents';
import { deleteDocument, indexDocument, type ApiCall } from '@nexus/eval/indexing';
import { documentRetrievalSection } from '@nexus/eval/report';
import { createEvalUser, deleteEvalUser, type EvalUser } from '@nexus/eval/users';
import { env, exports } from 'cloudflare:workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { turnRepo } from '../src/db/turn-repo';
import { userDb } from '../src/db/user-db';
import { configuredProviders } from '../src/providers';
import { workersAiEmbedder } from '../src/providers/embeddings';
import { workersAiReranker } from '../src/providers/reranker';
import { findPassages, judgePassages, SEARCH_COUNT } from '../src/turn/documents';

/** The model that answers from documents by default: its prompt budget fits the passages. */
const ANSWER_MODEL = 'groq:openai/gpt-oss-120b';
const ORIGIN = 'https://nexus.example';

/** The corpus's files, by path, which the live config passes in (vitest.live.config.mjs). */
function corpusFiles(): Map<string, Uint8Array> | undefined {
  const raw: unknown = Reflect.get(env, 'EVAL_DOCUMENT_FILES');
  const parsed = z
    .record(z.string(), z.string())
    .safeParse(typeof raw === 'string' && raw !== '' ? JSON.parse(raw) : undefined);
  if (!parsed.success) return undefined;
  return new Map(
    Object.entries(parsed.data).map(([file, base64]) => [
      file,
      Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
    ]),
  );
}

const files = corpusFiles();
const ready =
  configuredProviders(env).has('workers-ai') && env.SUPABASE_URL !== '' && files !== undefined;

/**
 * Retrieval over the whole fixture corpus, as a turn does it (ARCHITECTURE §9): a fresh user
 * indexes the corpus through the app's own routes (its passage cleaning and embedder), then each
 * labelled question is searched with `hybrid_search_chunks` as that user, reranked, kept by the
 * floors and fitted to the default model's prompt; once with the message's embedding, once by
 * its words alone, and each follow-up once more after the question it follows. About 300 rerank
 * calls; it prints the report, for packages/eval/reports/documents-<date>.md.
 */
describe.skipIf(!ready)('retrieval from documents', () => {
  const corpus = CorpusSchema.parse(passageData);
  const passages = corpusPassages(corpus);
  const { questions } = QuestionSetSchema.parse(questionData);
  const supabase = {
    url: env.SUPABASE_URL,
    publishableKey: env.SUPABASE_PUBLISHABLE_KEY,
    // eslint-disable-next-line no-restricted-syntax -- test users on the local stack only
    secretKey: env.SUPABASE_SECRET_KEY,
  };
  let user: EvalUser | undefined;
  const documentIds: string[] = [];

  const api: ApiCall = (path, init = {}) => {
    const headers = new Headers({ authorization: `Bearer ${user?.token ?? ''}` });
    if (init.body !== undefined) headers.set('content-type', 'application/json');
    return exports.default.fetch(
      new Request(`${ORIGIN}/api/v1${path}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    );
  };

  beforeAll(async () => {
    user = await createEvalUser(supabase, 'retrieval');
    for (const document of corpus.documents) {
      const bytes = files?.get(document.file);
      if (!bytes) throw new Error(`No file for ${document.file}`);
      documentIds.push(await indexDocument(api, document, bytes));
    }
  });

  afterAll(async () => {
    if (!user) return;
    // Through the API, so each file goes too; then the user and the rest of their data.
    for (const id of documentIds) await deleteDocument(api, id).catch(() => undefined);
    await deleteEvalUser(supabase, user);
  });

  it('finds the relevant passages and keeps them for the prompt', async () => {
    if (!user) throw new Error('No test user');
    const turns = turnRepo(userDb(env, user.token));
    const embedder = workersAiEmbedder(env.AI, { timeoutMs: 60_000 });
    const reranker = workersAiReranker(env.AI, { timeoutMs: 30_000 });
    const model = MODELS.find((entry) => entry.id === ANSWER_MODEL);
    if (!model) throw new Error(`${ANSWER_MODEL} is not in the registry`);
    const budget = promptBudget({
      contextTokens: requestTokenLimit(model),
      outputTokens: answerReserve(model, 'chat'),
    });
    const passageBudget = Math.floor(budget * DOCUMENT_RETRIEVAL.contextShare);
    // As buildContext fits them: the best that fit their share, or at least the best one.
    const promptOf = (ranked: readonly RankedPassage[]) => {
      const fitted = fitPassages(ranked, passageBudget);
      return fitted.length > 0 ? fitted : fitPassages(ranked.slice(0, 1), budget);
    };

    interface Search {
      readonly question: Question;
      readonly variant: SearchVariant;
      readonly text: string;
    }
    const searches = questions.flatMap((question) => {
      const list: Search[] = [
        { question, variant: 'written', text: question.text },
        { question, variant: 'words_only', text: question.text },
      ];
      if (question.previous !== undefined) {
        const text = `${question.previous}\n${question.text}`;
        list.push({ question, variant: 'with_previous', text });
      }
      return list;
    });
    const embedded = new Map<string, readonly number[]>();
    const texts = [
      ...new Set(searches.filter((search) => search.variant !== 'words_only').map((s) => s.text)),
    ];
    for (let start = 0; start < texts.length; start += 50) {
      const batch = texts.slice(start, start + 50);
      const result = await embedder.embed(batch, 'query');
      batch.forEach((text, index) => {
        const vector = result.vectors[index];
        if (vector) embedded.set(text, vector);
      });
    }

    const scores: RetrievalScore[] = [];
    let rerankTokens = 0;
    for (const search of searches) {
      const vector = search.variant === 'words_only' ? undefined : embedded.get(search.text);
      const traceId = crypto.randomUUID();
      const found = await findPassages(
        turns,
        {
          text: search.text,
          query: vector && { vector, model: embedder.id },
          scope: { scope: 'all' },
          count: SEARCH_COUNT,
        },
        traceId,
      );
      const judged = await judgePassages(reranker, search.text, found, {
        traceId,
        embedded: vector !== undefined,
        now: Date.now,
      });
      rerankTokens += judged.call?.inputTokens ?? 0;
      const prompt = judged.outcome === 'found' ? promptOf(judged.passages) : [];
      scores.push(
        scoreRetrieval(search.question, passages, {
          question: search.question.id,
          variant: search.variant,
          found: (found ?? []).map((passage) => passage.content),
          prompt: prompt.map((passage) => passage.content),
          outcome: judged.outcome,
        }),
      );
    }

    const date = new Date().toISOString().slice(0, 10);
    console.log(`# Answers from documents: evaluation, ${date}\n`);
    console.log(
      documentRetrievalSection({
        embedder: embedder.id,
        reranker: reranker.id,
        answerModel: ANSWER_MODEL,
        passageBudget,
        documents: corpus.documents.length,
        passages: passages.length,
        scores,
        rerankTokens,
      }),
    );

    // Nothing failed on the way: every search ran.
    expect(scores.filter((score) => score.outcome === 'unavailable')).toEqual([]);
    const all = retrievalByKind(scores.filter((score) => score.variant === 'written')).at(-1);
    // A first baseline, not a target: most answerable questions get a relevant passage.
    expect(all?.summary.answered ?? 0).toBeGreaterThanOrEqual(
      Math.ceil((all?.summary.answerable ?? 0) * 0.8),
    );
  });
});
