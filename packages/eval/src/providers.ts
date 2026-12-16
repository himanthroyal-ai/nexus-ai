import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { ChatMessage } from '@nexus/core';

/**
 * A setting from the environment. On Windows, a user variable set after this terminal opened is
 * only in the registry, so look there too. Callers never print it.
 */
export function fromEnvironment(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (value) return value;
  if (process.platform !== 'win32') return undefined;
  try {
    const registry = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return new RegExp(`${name}\\s+REG_(?:EXPAND_)?SZ\\s+(\\S+)`).exec(registry)?.[1];
  } catch {
    return undefined;
  }
}

/** The Groq key: the environment, or apps/api/.dev.vars, where `pnpm dev:env` copies it. */
export function groqKey(): string | undefined {
  const key = fromEnvironment('GROQ_API_KEY');
  if (key) return key;
  const devVars = new URL('../../../apps/api/.dev.vars', import.meta.url);
  if (!existsSync(devVars)) return undefined;
  return /^GROQ_API_KEY=(\S+)$/m.exec(readFileSync(devVars, 'utf8'))?.[1];
}

/**
 * The local Supabase stack's address and keys, from apps/api/.dev.vars (`pnpm dev:env`), for
 * the evaluations that run against the app. Never printed.
 */
export function localSupabase():
  | { readonly url: string; readonly publishableKey: string; readonly secretKey: string }
  | undefined {
  const devVars = new URL('../../../apps/api/.dev.vars', import.meta.url);
  if (!existsSync(devVars)) return undefined;
  const text = readFileSync(devVars, 'utf8');
  const value = (name: string) => new RegExp(`^${name}=(\\S+)$`, 'm').exec(text)?.[1];
  const url = value('SUPABASE_URL');
  const publishableKey = value('SUPABASE_PUBLISHABLE_KEY');
  const secretKey = value('SUPABASE_SECRET_KEY');
  return url && publishableKey && secretKey ? { url, publishableKey, secretKey } : undefined;
}

/** A provider asked us to wait (HTTP 429). */
export class RateLimited extends Error {
  override readonly name = 'RateLimited';
  readonly waitMs: number;
  constructor(waitMs: number) {
    super(`Rate limited; wait ${String(waitMs)} ms`);
    this.waitMs = waitMs;
  }
}

export interface Completion {
  readonly text: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

/**
 * One chat completion from Groq's free plan, with the settings the app uses for side tasks
 * (apps/api/src/providers/groq.ts): hidden, brief reasoning, and the given answer limit. `url`
 * may name another endpoint that takes OpenAI's chat format for the same model, such as a local
 * Worker relaying Workers AI; it gets no key.
 */
export async function groqChat(
  key: string,
  model: string,
  messages: readonly ChatMessage[],
  maxOutputTokens: number,
  url: string = GROQ_CHAT_URL,
): Promise<Completion> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (url === GROQ_CHAT_URL) headers.authorization = `Bearer ${key}`;
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages: messages.map(({ role, content }) => ({ role, content })),
      max_completion_tokens: maxOutputTokens,
      include_reasoning: false,
      reasoning_effort: 'low',
      stream: false,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after') ?? '20');
    throw new RateLimited((Number.isFinite(seconds) ? seconds : 20) * 1_000 + 500);
  }
  if (!response.ok) throw new Error(`The model's endpoint answered ${String(response.status)}`);
  const body = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  return {
    text: body.choices?.[0]?.message?.content ?? '',
    inputTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
  };
}
