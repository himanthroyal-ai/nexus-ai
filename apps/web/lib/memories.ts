import {
  ForgottenSchema,
  MemoryItemSchema,
  MemoryListSchema,
  type MemoryItem,
  type MemoryKind,
  type MemoryList,
  type MemoryPatch,
} from '@nexus/shared';
import { z } from 'zod';
import { apiRequest, type RequestOptions } from './api';

/** What each kind of memory is called in the app. */
export const MEMORY_KIND_LABEL: Readonly<Record<MemoryKind, string>> = {
  preference: 'Preference',
  fact: 'About you',
  episodic: 'Event',
  instruction: 'Instruction',
};

/** The memory manager's groups, in order: how to answer first, then what NEXUS knows. */
export const MEMORY_GROUPS: readonly { readonly kind: MemoryKind; readonly title: string }[] = [
  { kind: 'preference', title: 'Preferences' },
  { kind: 'instruction', title: 'Instructions' },
  { kind: 'fact', title: 'About you' },
  { kind: 'episodic', title: 'Events and plans' },
];

const memoryPath = (id: string) => `/api/v1/memories/${encodeURIComponent(id)}`;

export function fetchMemories(options?: RequestOptions): Promise<MemoryList> {
  return apiRequest('/api/v1/memories', MemoryListSchema, options);
}

/** Edits or pins a memory. A new text is checked and indexed again by the server. */
export function updateMemory(
  id: string,
  patch: MemoryPatch,
  options?: RequestOptions,
): Promise<MemoryItem> {
  return apiRequest(memoryPath(id), MemoryItemSchema, { ...options, method: 'PATCH', body: patch });
}

export async function forgetMemory(id: string, options?: RequestOptions): Promise<void> {
  await apiRequest(memoryPath(id), z.undefined(), { ...options, method: 'DELETE' });
}

/** Forgets every memory; resolves to how many there were. */
export async function forgetEverything(options?: RequestOptions): Promise<number> {
  const { forgotten } = await apiRequest('/api/v1/memories', ForgottenSchema, {
    ...options,
    method: 'DELETE',
  });
  return forgotten;
}

/** The memories whose text contains every word of `query`, ignoring case. */
export function searchMemories(memories: readonly MemoryItem[], query: string): MemoryItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...memories];
  return memories.filter((memory) => {
    const text = memory.content.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * How a memory has been used, in a few words: "Used 3 times, last on 11 Dec", "Not used yet",
 * and for an episodic one when it expires.
 */
export function memoryUseText(
  memory: MemoryItem,
  options: { readonly locale?: string; readonly timeZone?: string } = {},
): string {
  const day = new Intl.DateTimeFormat(options.locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: options.timeZone,
  });
  const parts = [
    memory.uses === 0
      ? 'Not used yet'
      : `Used ${memory.uses === 1 ? 'once' : `${String(memory.uses)} times`}` +
        (memory.lastUsedAt ? `, last on ${day.format(new Date(memory.lastUsedAt))}` : ''),
  ];
  if (memory.expiresAt) parts.push(`kept until ${day.format(new Date(memory.expiresAt))}`);
  return parts.join(' · ');
}
