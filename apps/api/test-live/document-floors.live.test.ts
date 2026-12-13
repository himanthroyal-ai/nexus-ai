import { cosineSimilarity, DOCUMENT_RETRIEVAL, rerankInput } from '@nexus/core';
import passageData from '@nexus/eval/datasets/documents-passages.v2.json';
import questionData from '@nexus/eval/datasets/documents-questions.v2.json';
import {
  corpusPassages,
  CorpusSchema,
  documentPairs,
  floorCurves,
  QuestionSetSchema,
  scoreRule,
  unionRule,
} from '@nexus/eval/documents';
import { documentFloorsSection } from '@nexus/eval/report';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { configuredProviders } from '../src/providers';
import { workersAiEmbedder } from '../src/providers/embeddings';
import { workersAiReranker } from '../src/providers/reranker';
import { rerankQuery } from '../src/turn/documents';

/** The share of relevant passages the floors must keep: a lost one can lose the answer. */
const MIN_RECALL = 0.95;

/**
 * The relevance floors of answers from documents (DOCUMENT_RETRIEVAL), measured with the app's
 * own embedder and reranker on labelled question–passage pairs (packages/eval/datasets): a passage
 * goes into the prompt when either signal is over its floor. Every question is reranked against
 * every passage, about 250 neurons in all. It prints the report, for
 * packages/eval/reports/documents-retrieval-<date>.md.
 */
describe('the document relevance floors', () => {
  it.skipIf(!configuredProviders(env).has('workers-ai'))(
    'keep the relevant passages, and leave some unanswerable questions without any',
    async () => {
      const passages = corpusPassages(CorpusSchema.parse(passageData));
      // A follow-up ("and the flight back?") can't be about its passages on its own words: the
      // retrieval check measures those, as written and after the question they follow.
      const questions = {
        questions: QuestionSetSchema.parse(questionData).questions.filter(
          (question) => question.kind !== 'follow_up',
        ),
      };

      // As the documents route indexes them: headings, then the text, with the document's title.
      const embedder = workersAiEmbedder(env.AI, { timeoutMs: 60_000 });
      const indexed = await embedder.embed(
        passages.map((passage) =>
          passage.headingPath === null
            ? passage.content
            : `${passage.headingPath}\n${passage.content}`,
        ),
        'document',
        undefined,
        passages.map((passage) => passage.title),
      );
      const asked = await embedder.embed(
        questions.questions.map((question) => question.text),
        'query',
      );
      const similarity = asked.vectors.map((query) =>
        indexed.vectors.map((passage) => cosineSimilarity(query, passage)),
      );

      // As a turn reranks them (turn/documents.ts), one question at a time.
      const reranker = workersAiReranker(env.AI, { timeoutMs: 30_000 });
      const rerank: number[][] = [];
      let tokens = 0;
      let neurons = 0;
      for (const question of questions.questions) {
        const result = await reranker.rerank(
          rerankQuery(question.text),
          passages.map((passage) => rerankInput(passage)),
        );
        rerank.push([...result.scores]);
        tokens += result.tokens;
        neurons += result.neurons;
      }

      const pairs = documentPairs(questions, passages, similarity, rerank);
      const curves = floorCurves(pairs);
      const { minSimilarity, minRerankScore } = DOCUMENT_RETRIEVAL;
      const current = {
        minSimilarity,
        minRerank: minRerankScore,
        score: scoreRule(pairs, unionRule(minSimilarity, minRerankScore)),
      };
      const counts: Record<string, number> = {};
      for (const question of questions.questions) {
        counts[question.kind] = (counts[question.kind] ?? 0) + 1;
      }
      const date = new Date().toISOString().slice(0, 10);
      console.log(`# Document retrieval evaluation, ${date}\n`);
      console.log(
        documentFloorsSection({
          embedder: embedder.id,
          reranker: reranker.id,
          passages: passages.length,
          questions: counts,
          pairs,
          current,
          minRecall: MIN_RECALL,
          curves,
          rerankTokens: tokens,
          rerankNeurons: neurons,
        }),
      );
      // As calibrated (packages/eval/reports): nearly every relevant passage passes. Most of the
      // questions the documents can't answer are near misses (masala chai beside the recipes),
      // which get passages; about a third get none, and the prompt's rules handle the rest.
      expect(current.score.recall).toBeGreaterThanOrEqual(MIN_RECALL);
      expect(current.score.quiet / current.score.unanswerable).toBeGreaterThanOrEqual(0.3);
    },
  );
});
