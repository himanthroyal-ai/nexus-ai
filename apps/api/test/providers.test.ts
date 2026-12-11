import { AppError, type ChatRequest } from '@nexus/core';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { chatModels } from '../src/providers';
import { groqChatModel, groqSideModel } from '../src/providers/groq';
import { scriptedModel } from '../src/providers/scripted';
import { collect, textOf } from './helpers/chat';

const ask = (content: string): ChatRequest => ({
  messages: [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content },
  ],
  maxOutputTokens: 100,
});

const live = (): AbortSignal => new AbortController().signal;

describe('chatModels', () => {
  it.each(['development', 'test'])('uses the offline test model when asked, in %s', (stage) => {
    const models = chatModels({ ...env, CHAT_MODEL: 'scripted', ENVIRONMENT: stage });
    expect(models.chat.info).toMatchObject({ provider: 'scripted', model: 'scripted-chat' });
    expect(models.side.info).toMatchObject({ provider: 'scripted', model: 'scripted-side' });
  });

  it.each(['production', 'staging', ''])('refuses the offline test model in %o', (stage) => {
    expect(() =>
      chatModels({ ...env, CHAT_MODEL: 'scripted', ENVIRONMENT: stage, GROQ_API_KEY: 'gsk_x' }),
    ).toThrow('CHAT_MODEL=scripted is refused outside development and tests');
  });

  it('uses Groq when its key is set: gpt-oss-120b answers, gpt-oss-20b does side tasks', () => {
    const models = chatModels({ ...env, CHAT_MODEL: '', GROQ_API_KEY: 'gsk_test' });
    expect(models.chat.info).toEqual({
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      contextTokens: 8_000,
      outputTokens: 2_048,
    });
    expect(models.side.info).toMatchObject({ provider: 'groq', model: 'openai/gpt-oss-20b' });
  });

  it('says plainly that no model is set up when there is no key', () => {
    let thrown: unknown;
    try {
      chatModels({ ...env, CHAT_MODEL: '', GROQ_API_KEY: '' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect(thrown).toMatchObject({ code: 'provider_unavailable' });
  });
});

describe('Groq models', () => {
  it.each([
    ['chat', groqChatModel, 'openai/gpt-oss-120b'],
    ['side', groqSideModel, 'openai/gpt-oss-20b'],
  ])('asks Groq (%s) for hidden, low-effort reasoning', async (_role, make, model) => {
    const bodies: unknown[] = [];
    const urls: string[] = [];
    const groq = make('gsk_test', (input, init) => {
      urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      bodies.push(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
      return Promise.resolve(new Response('data: [DONE]\n\n'));
    });
    await collect(groq.stream(ask('Hi'), live()));
    expect(urls).toEqual(['https://api.groq.com/openai/v1/chat/completions']);
    expect(bodies[0]).toMatchObject({
      model,
      include_reasoning: false,
      reasoning_effort: 'low',
      max_completion_tokens: 100,
    });
  });
});

describe('scriptedModel', () => {
  it('streams the same answer every time, in pieces that join back together', async () => {
    const { chunks, error } = await collect(
      scriptedModel({ delayMs: 0 }).stream(ask('Hello'), live()),
    );
    expect(error).toBeUndefined();
    expect(textOf(chunks)).toBe(
      'You said: “Hello”. This is the offline test model, so no AI provider was called. ' +
        'It received 2 messages.',
    );
    expect(chunks.filter((chunk) => chunk.type === 'text').length).toBeGreaterThan(3);
    expect(chunks.at(-2)).toEqual({ type: 'finish', reason: 'stop' });
    expect(chunks.at(-1)).toMatchObject({ type: 'usage' });
  });

  it('answers side tasks with the first words of the last message', async () => {
    const side = scriptedModel({ role: 'side', delayMs: 0 });
    const { chunks } = await collect(side.stream(ask('Plan a trip to Lisbon in spring!'), live()));
    expect(textOf(chunks)).toBe('Plan a trip to Lisbon in');
  });

  it('fails before the first word with [[fail]]', async () => {
    const { chunks, error } = await collect(
      scriptedModel({ delayMs: 0 }).stream(ask('Hi [[fail]]'), live()),
    );
    expect(chunks).toEqual([]);
    expect(error).toMatchObject({ code: 'unavailable' });
  });

  it('reports a rate limit with [[busy]]', async () => {
    const { error } = await collect(scriptedModel({ delayMs: 0 }).stream(ask('[[busy]]'), live()));
    expect(error).toMatchObject({ code: 'rate_limited', retryAfterMs: 7_000 });
  });

  it('stops after a few words with [[cut]]', async () => {
    const { chunks, error } = await collect(
      scriptedModel({ delayMs: 0 }).stream(ask('Hi [[cut]]'), live()),
    );
    expect(chunks).toHaveLength(2);
    expect(textOf(chunks)).toBe('You said: “Hi”. This is the ');
    expect(error).toMatchObject({ code: 'unavailable' });
  });

  it.each([
    ['[[markdown]]', '| Language | Typing |'],
    ['[[markdown]]', '```ts\nexport function greet'],
    ['[[long]]', 'Paragraph 40: a long scripted answer'],
  ])('writes the %s answer', async (marker, expected) => {
    const { chunks } = await collect(scriptedModel({ delayMs: 0 }).stream(ask(marker), live()));
    expect(textOf(chunks)).toContain(expected);
  });

  it('stops when the caller aborts', async () => {
    const caller = new AbortController();
    const model = scriptedModel({ delayMs: 0 });
    const stream = model.stream(ask('Tell me a story [[slow]]'), caller.signal);
    const iterator = stream[Symbol.asyncIterator]();
    expect(await iterator.next()).toMatchObject({ value: { type: 'text' } });
    caller.abort();
    await expect(iterator.next()).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('cancels at once when the caller has already aborted', async () => {
    const caller = new AbortController();
    caller.abort();
    const { chunks, error } = await collect(scriptedModel().stream(ask('Hi'), caller.signal));
    expect(chunks).toEqual([]);
    expect(error?.code).toBe('cancelled');
  });
});
