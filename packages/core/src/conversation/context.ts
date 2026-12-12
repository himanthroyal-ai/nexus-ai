import type { ChatMessage } from '../chat-model';
import { AppError } from '../errors';
import { fitMemories, MEMORY_RANKING, memoryBlock, type RankedMemory } from '../memory/ranking';
import {
  estimateMessageTokens,
  estimateTokens,
  MESSAGE_OVERHEAD_TOKENS,
  REQUEST_OVERHEAD_TOKENS,
} from './tokens';
import { graphemes } from './text';

/** Share of the context kept free, in case an estimate comes out low. */
export const SAFETY_SHARE = 0.05;
/** The most the user's custom instructions may take (ARCHITECTURE §8). */
export const INSTRUCTIONS_MAX_TOKENS = 1_000;
/** The most the rolling summary may take, as a share of the prompt budget. */
export const SUMMARY_MAX_SHARE = 0.1;

export interface ContextLimits {
  /** See ChatModelInfo.contextTokens. */
  readonly contextTokens: number;
  /** See ChatModelInfo.outputTokens. */
  readonly outputTokens: number;
}

/**
 * The most a whole prompt may use, the request's overhead included (what Context.promptTokens
 * may reach): the context, less the answer's reserve and a safety margin.
 */
export function promptRoom(limits: ContextLimits): number {
  return Math.floor(limits.contextTokens * (1 - SAFETY_SHARE)) - limits.outputTokens;
}

/** Tokens a prompt's messages may use: its room, less the request's overhead. */
export function promptBudget(limits: ContextLimits): number {
  return promptRoom(limits) - REQUEST_OVERHEAD_TOKENS;
}

export interface ContextInput {
  readonly limits: ContextLimits;
  /** The system prompt: rules, date and answer style. */
  readonly system: string;
  /** The user's custom instructions, cut to INSTRUCTIONS_MAX_TOKENS. */
  readonly instructions?: string | undefined;
  /** The rolling summary of older turns. Pass it only when its boundary is on this thread. */
  readonly summary?: string | undefined;
  /** The thread's earlier messages after the summary boundary, oldest first. */
  readonly history: readonly ChatMessage[];
  /** The message being answered. */
  readonly message: string;
  /** Memories the answer may use, best first (`rankMemories`), and the nonce for their fence. */
  readonly memories?: { readonly ranked: readonly RankedMemory[]; readonly nonce: string };
}

export interface Context {
  /** One system message, the recent history that fits, then the current message. */
  readonly messages: ChatMessage[];
  /** The estimated prompt size, overhead included. */
  readonly promptTokens: number;
  /** How many of the oldest history messages did not fit. */
  readonly omitted: number;
  /** The memories the prompt holds, best first. */
  readonly memories: readonly RankedMemory[];
}

export const MESSAGE_TOO_LONG =
  'This message is too long for the model. Shorten it, or split it into parts.';

const INSTRUCTIONS_HEADING = "## The user's instructions\n\n";

/**
 * Whether a message can be answered at all: it must fit beside the system prompt and the user's
 * instructions at their longest. Checking this before the message is saved means buildContext
 * never has to refuse it.
 */
export function messageFits(limits: ContextLimits, system: string, message: string): boolean {
  const room =
    promptBudget(limits) -
    estimateTokens(`${system.trim()}\n\n${INSTRUCTIONS_HEADING}`) -
    INSTRUCTIONS_MAX_TOKENS -
    MESSAGE_OVERHEAD_TOKENS;
  return estimateMessageTokens({ content: message }) <= room;
}

/**
 * Fills the prompt budget in priority order (ARCHITECTURE §8): the system prompt and the user's
 * instructions, the current message (whole), memories (at most 5% of the budget), the rolling
 * summary, then the most recent history, newest first. Retrieved documents join in Phase 6.
 */
export function buildContext(input: ContextInput): Context {
  const budget = promptBudget(input.limits);

  const sections = [input.system.trim()];
  const instructions = clip(input.instructions?.trim() ?? '', INSTRUCTIONS_MAX_TOKENS, 'start');
  if (instructions !== '') sections.push(`${INSTRUCTIONS_HEADING}${instructions}`);

  const message = { role: 'user', content: input.message } as const;
  let used = estimateTokens(sections.join('\n\n')) + MESSAGE_OVERHEAD_TOKENS;
  used += estimateMessageTokens(message);
  if (used > budget) throw new AppError('payload_too_large', MESSAGE_TOO_LONG);

  // Memories: the best that fit their share of this model's budget.
  const memoryRoom = Math.min(Math.floor(budget * MEMORY_RANKING.contextShare), budget - used);
  const memories = input.memories ? fitMemories(input.memories.ranked, memoryRoom) : [];
  if (input.memories && memories.length > 0) {
    const section = memoryBlock(memories, input.memories.nonce);
    sections.push(section);
    used += estimateTokens(section) + 1;
  }

  // The summary goes into the system message; its latest part matters most.
  const summaryRoom = Math.min(Math.floor(budget * SUMMARY_MAX_SHARE), budget - used);
  const summary = clip(input.summary?.trim() ?? '', summaryRoom - 16, 'end');
  if (summary !== '') {
    const section = `## Summary of the conversation so far\n\n${summary}`;
    sections.push(section);
    used += estimateTokens(section) + 1;
  }

  // History, newest first, while it fits.
  const costs = input.history.map(estimateMessageTokens);
  let first = input.history.length;
  while (first > 0) {
    const cost = costs[first - 1] ?? 0;
    if (used + cost > budget) break;
    used += cost;
    first -= 1;
  }
  // Never start with an answer whose question was left out.
  while (first < input.history.length && input.history[first]?.role === 'assistant') {
    used -= costs[first] ?? 0;
    first += 1;
  }

  return {
    messages: [
      { role: 'system', content: sections.join('\n\n') },
      ...input.history.slice(first),
      message,
    ],
    promptTokens: used + REQUEST_OVERHEAD_TOKENS,
    omitted: first,
    memories,
  };
}

/** Limits no prompt reaches: buildContext then leaves nothing out. */
const UNLIMITED: ContextLimits = { contextTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0 };

/** What a prompt asks of a model, before one is chosen (the router's input). */
export interface ContextDemand {
  /** The whole prompt, with the summary and every message (Context.promptTokens). */
  readonly promptTokens: number;
  /**
   * The least that must fit: the system prompt, the user's instructions and the message. The
   * memories, the summary and the history can be cut.
   */
  readonly minimumPromptTokens: number;
}

export function contextDemand(input: Omit<ContextInput, 'limits'>): ContextDemand {
  return {
    promptTokens: buildContext({ ...input, limits: UNLIMITED }).promptTokens,
    minimumPromptTokens: buildContext({
      ...input,
      summary: undefined,
      history: [],
      memories: undefined,
      limits: UNLIMITED,
    }).promptTokens,
  };
}

/**
 * Cuts `text` to at most `maxTokens` (estimated), keeping its start or its end, and marks the
 * cut with an ellipsis. Returns '' when nothing fits.
 */
export function clip(text: string, maxTokens: number, keep: 'start' | 'end'): string {
  if (text === '' || maxTokens <= 0) return '';
  const tokens = estimateTokens(text);
  if (tokens <= maxTokens) return text;

  const chars = graphemes(text);
  let length = Math.floor((chars.length * maxTokens) / tokens);
  for (;;) {
    if (length <= 0) return '';
    const part = keep === 'start' ? chars.slice(0, length) : chars.slice(chars.length - length);
    const candidate =
      keep === 'start' ? `${part.join('').trimEnd()}…` : `…${part.join('').trimStart()}`;
    if (estimateTokens(candidate) <= maxTokens) return candidate;
    length = Math.floor(length * 0.9);
  }
}
