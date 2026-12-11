import type { ChatRole } from '../chat-model';
import { estimateMessageTokens } from './tokens';

export interface ThreadMessage {
  readonly id: string;
  readonly role: ChatRole;
  readonly content: string;
}

/** The latest messages are always kept word for word: the last two turns. */
const KEEP_RECENT_MESSAGES = 4;

export interface SummaryPlan {
  /** The messages to fold into the summary, oldest first. */
  readonly fold: readonly ThreadMessage[];
  /** The last of them: the summary's new boundary. */
  readonly throughId: string;
}

/**
 * Decides whether older turns should be folded into the rolling summary (ARCHITECTURE §8).
 * When the history after the summary's boundary takes more than half the prompt budget, its
 * oldest messages are folded until the rest takes at most a quarter. The last two turns are
 * always kept, and a fold ends after an answer, so a question never loses its answer.
 */
export function planSummary(
  history: readonly ThreadMessage[],
  budget: number,
): SummaryPlan | undefined {
  const costs = history.map(estimateMessageTokens);
  let remaining = costs.reduce((total, cost) => total + cost, 0);
  if (remaining <= budget / 2) return undefined;

  let end = -1;
  for (let i = 0; i < history.length - KEEP_RECENT_MESSAGES; i += 1) {
    remaining -= costs[i] ?? 0;
    if (history[i]?.role !== 'assistant') continue;
    end = i;
    if (remaining <= budget / 4) break;
  }
  const last = history[end];
  if (last === undefined) return undefined;
  return { fold: history.slice(0, end + 1), throughId: last.id };
}
