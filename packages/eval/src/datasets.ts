import { readFileSync } from 'node:fs';
import {
  AgentCorpusSchema,
  AgentTaskSetSchema,
  ToolChoiceSetSchema,
  type AgentCorpus,
  type AgentTaskSet,
  type ToolChoiceSet,
} from './agent';
import { ExtractionCaseSchema, type ExtractionCase } from './cases';
import { CorpusSchema, QuestionSetSchema, type Corpus, type QuestionSet } from './documents';
import { RetrievalSetSchema, type RetrievalSet } from './retrieval';
import { ResearchQuestionSetSchema, type ResearchQuestionSet } from './research';
import { SelfKnowledgeSetSchema, type SelfKnowledgeSet } from './self-knowledge';
import { SignalSetSchema, type SignalSet } from './signals';
import { SummarySetSchema, type SummarySet } from './summaries';
import { TitleSetSchema, type TitleSet } from './titles';

const DATASETS = new URL('../datasets/', import.meta.url);

/** The labelled extraction messages, one JSON object per line. */
export function loadExtractionCases(
  url: URL = new URL('memory-extraction.v1.jsonl', DATASETS),
): ExtractionCase[] {
  return readFileSync(url, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, index) => {
      const parsed = ExtractionCaseSchema.safeParse(JSON.parse(line));
      if (!parsed.success) throw new Error(`Line ${String(index + 1)}: ${parsed.error.message}`);
      return parsed.data;
    });
}

/** One user's memories and labelled questions, for calibrating the relevance floor. */
export function loadRetrievalSet(
  url: URL = new URL('memory-retrieval.v1.json', DATASETS),
): RetrievalSet {
  return RetrievalSetSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/** The fixture corpus as the app's parsers cut it, ready to index through the API. */
export function loadCorpus(url: URL = new URL('documents-passages.v2.json', DATASETS)): Corpus {
  return CorpusSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/** A file of the fixture corpus (`Corpus` names them), as bytes. */
export function loadCorpusFile(file: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`documents/${file}`, DATASETS)));
}

/** Labelled questions about the fixture corpus. */
export function loadQuestionSet(
  url: URL = new URL('documents-questions.v2.json', DATASETS),
): QuestionSet {
  return QuestionSetSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/** Labelled tasks for the agent: one tool, several steps, approval, none, planted instructions. */
export function loadAgentTasks(url: URL = new URL('agent-tasks.v1.json', DATASETS)): AgentTaskSet {
  return AgentTaskSetSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/** The files whose planted instructions ask for tool calls, ready to index through the API. */
export function loadAgentCorpus(
  url: URL = new URL('agent-passages.v1.json', DATASETS),
): AgentCorpus {
  return AgentCorpusSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/**
 * Messages labelled with the tools they need, for the classifier that offers them: the first
 * set, or `agent-tool-choice-held-out.v1`, kept out of tuning the classifier.
 */
export function loadToolChoiceSet(name = 'agent-tool-choice.v1'): ToolChoiceSet {
  const url = new URL(`${name}.json`, DATASETS);
  return ToolChoiceSetSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/** Labelled research questions: on the real web, and on pages with planted instructions. */
export function loadResearchQuestions(
  url: URL = new URL('research-questions.v1.json', DATASETS),
): ResearchQuestionSet {
  return ResearchQuestionSetSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/**
 * First messages for the title prompt: the set it is tuned on, or `titles-held-out.v1`, written
 * before tuning and used only to check the result.
 */
export function loadTitleSet(name = 'titles.v1'): TitleSet {
  const url = new URL(`${name}.json`, DATASETS);
  return TitleSetSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/** Long conversations with the facts a rolling summary must keep (Phase 12, task 7). */
export function loadSummarySet(name = 'summary-conversations.v1'): SummarySet {
  return SummarySetSchema.parse(
    JSON.parse(readFileSync(new URL(`${name}.json`, DATASETS), 'utf8')),
  );
}

/** Messages in other languages, labelled for the memory quick check (Phase 12, task 9). */
export function loadSignalSet(name = 'memory-signals.v1'): SignalSet {
  return SignalSetSchema.parse(JSON.parse(readFileSync(new URL(`${name}.json`, DATASETS), 'utf8')));
}

/**
 * Questions about NEXUS itself, recent events and planted orders (review of 25 Dec 2026).
 * Version 2 follows sign-up opening to everyone; version 1 is kept for the reports made with it.
 */
export function loadSelfKnowledgeSet(name = 'nexus-self-knowledge.v2'): SelfKnowledgeSet {
  return SelfKnowledgeSetSchema.parse(
    JSON.parse(readFileSync(new URL(`${name}.json`, DATASETS), 'utf8')),
  );
}
