import { z } from 'zod';
import type { ChatMessage } from '../chat-model';
import { cleanQuery, type SearchFreshness } from '../web/search';

/*
 * The research plan (ARCHITECTURE §9, Research: query decomposition): the model splits the
 * user's question into a few searches, each about a part of what they need, written to stand
 * alone. The app asks for it in a message of its own after the user's, and the model replies
 * with a JSON object, which isn't streamed to the user; a reply that isn't one is asked for once
 * more, and after that the question itself is searched.
 */

/** A search the plan asks for. */
export interface PlannedSearch {
  /** As the providers get it (`cleanQuery`). */
  readonly query: string;
  readonly freshness?: SearchFreshness | undefined;
  /** An ISO 639-1 code: to search in a language other than English. */
  readonly language?: string | undefined;
}

/** Searches a plan holds, at most. */
export const MAX_PLANNED_SEARCHES = 4;

/** How the app's message asking for the plan begins: the offline model knows the call by it. */
export const RESEARCH_PLAN_LEAD =
  'From the app, not the user: before the answer, the app researches the web for the user’s ' +
  'message above.';

/**
 * The app's message asking for the plan, the last of the call: after the user's message, where
 * the models heed it. As the system prompt's last words, a model with the conversation before it
 * answered the question instead, or wrote nothing (gpt-oss and Gemma, live, 2026-12-14).
 */
export function researchPlanMessage(again = false): ChatMessage {
  const lines = [
    `${RESEARCH_PLAN_LEAD} Plan the research now, and don’t answer yet.`,
    'Reply with only a JSON object, and no other words, like this:',
    '{"searches":[{"query":"<a search>"},{"query":"<another search>","freshness":"year"}]}',
    '- Plan 2 to 4 searches, each about a different part of what the user needs to know, or ' +
      '1 when one search will do.',
    '- Write each query as you would type it into a search engine: standing alone, naming the ' +
      'subject, with words such as "it" or "that" replaced by what they mean in the conversation.',
    '- Add "freshness" ("day", "week", "month" or "year") only for news and facts that change.',
    '- Put a year in a query only when the user asks about that year.',
    '- Add "language", a two-letter code such as "hi", to search in a language other than ' +
      'English, when pages in it would answer better.',
    "- The queries go to an outside search service: never put the user's personal details " +
      'in one.',
    ...(again ? ['Reply with the JSON object alone this time: no answer, and no notes.'] : []),
  ];
  return { role: 'user', content: lines.join('\n') };
}

const FRESHNESS = ['day', 'week', 'month', 'year'] as const;

const SearchSchema = z.object({
  query: z.string(),
  freshness: z.enum(FRESHNESS).optional().catch(undefined),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional()
    .catch(undefined),
});

/** The JSON object in a reply, even when the model wrapped it in words or a code fence. */
function jsonObject(reply: string): unknown {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(reply.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/**
 * The searches a reply plans: each query cleaned, those too short or repeated left out, the
 * first MAX_PLANNED_SEARCHES. Undefined when the reply plans none.
 */
export function readResearchPlan(reply: string): PlannedSearch[] | undefined {
  const value = jsonObject(reply);
  if (typeof value !== 'object' || value === null || !('searches' in value)) return undefined;
  const { searches } = value;
  if (!Array.isArray(searches)) return undefined;
  const items: readonly unknown[] = searches;
  const planned: PlannedSearch[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const parsed = SearchSchema.safeParse(item);
    if (!parsed.success) continue;
    const query = cleanQuery(parsed.data.query);
    const key = query.toLowerCase();
    if (query.length < 2 || seen.has(key)) continue;
    seen.add(key);
    planned.push({
      query,
      ...(parsed.data.freshness !== undefined && { freshness: parsed.data.freshness }),
      ...(parsed.data.language !== undefined && { language: parsed.data.language }),
    });
    if (planned.length >= MAX_PLANNED_SEARCHES) break;
  }
  return planned.length > 0 ? planned : undefined;
}

/**
 * The plan when the model gave none: the question itself, as one search. The user asked for it
 * to be researched, so its words go to the search service as they would with any search box.
 */
export function questionSearch(question: string): PlannedSearch[] {
  const query = cleanQuery(question);
  return query.length >= 2 ? [{ query }] : [];
}
