import { ErrorEnvelopeSchema, SPEECH_PROBLEMS, TranscriptSchema } from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { WorkersAiBinding } from '../src/providers/workers-ai';
import { SPEECH_UNAVAILABLE, TOO_MANY_RECORDINGS } from '../src/routes/transcriptions';
import { GROQ_SPEECH_MODEL, heardText, WORKERS_AI_SPEECH_MODEL } from '../src/speech/transcribe';
import { SPEECH_WEBM_BASE64 } from './fixtures/speech';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  unexpected,
  USER_ID,
  type RecordedRequest,
} from './helpers/auth';

let keys: Awaited<ReturnType<typeof createTestKeys>>;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

const WEBM = Uint8Array.from(atob(SPEECH_WEBM_BASE64), (c) => c.charCodeAt(0));
const GROQ = 'https://api.groq.com/openai/v1/audio/transcriptions';
const rpc = (name: string) => `${PROJECT_URL}/rest/v1/rpc/${name}`;
const TODAY = '2026-12-15';
const CLAIMED = { seconds_left: 898, day: TODAY };

interface CallOptions {
  readonly type?: string;
  readonly headers?: Record<string, string>;
  readonly bindings?: Partial<Cloudflare.Env>;
  readonly signedIn?: boolean;
}

function call(body: Uint8Array, options: CallOptions = {}) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    'https://nexus.example/api/v1/transcriptions',
    {
      method: 'POST',
      body,
      headers: {
        ...(options.signedIn === false ? {} : { authorization: `Bearer ${token}` }),
        'content-type': options.type ?? 'audio/webm;codecs=opus',
        ...options.headers,
      },
    },
    { ...env, ...options.bindings },
  );
}

const bodyOf = (request: RecordedRequest | undefined): Record<string, unknown> =>
  JSON.parse(request?.body ?? 'null') as Record<string, unknown>;

async function errorOf(response: Response) {
  return ErrorEnvelopeSchema.parse(await response.json()).error;
}

/** Answers the claim, then Groq as `groq` says. */
function stack(groq: () => Response, extra?: (request: RecordedRequest) => Response | undefined) {
  return interceptFetch((request) => {
    if (request.url.href === rpc('claim_speech')) return json(CLAIMED);
    if (request.url.href === rpc('release_speech')) return json(null);
    if (request.url.href === GROQ) return groq();
    return extra?.(request) ?? unexpected(request);
  });
}

/** A Workers AI stand-in that records each run and answers with `answer`. */
function workersAi(answer: () => Promise<unknown>) {
  const runs: { model: string; inputs: Readonly<Record<string, unknown>> }[] = [];
  const ai: WorkersAiBinding = {
    run(model, inputs) {
      runs.push({ model, inputs });
      return answer();
    },
  };
  return { runs, bindings: { AI: ai as unknown as Ai, WORKERS_AI: 'on' } };
}

/** A SPEECH_LIMITER stand-in. */
const limiter = (success: boolean) => ({
  limit: () => Promise.resolve({ success }),
});

/** A WebM recording whose clusters say it lasts 125 seconds. */
function longWebm(): Uint8Array {
  const vint8 = (length: number) => [
    0x01,
    0,
    0,
    0,
    ...[24, 16, 8, 0].map((s) => (length >>> s) & 0xff),
  ];
  const el = (id: number[], body: number[] | null) =>
    body === null
      ? [...id, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
      : [...id, ...vint8(body.length), ...body];
  const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
  const block = (rel: number) =>
    el([0xa3], [0x81, (rel >> 8) & 0xff, rel & 0xff, 0x80, 0xf8, 1, 2]);
  return Uint8Array.from([
    ...el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], ascii('webm'))),
    ...el([0x18, 0x53, 0x80, 0x67], null),
    ...el([0x16, 0x54, 0xae, 0x6b], el([0xae], el([0x86], ascii('A_OPUS')))),
    ...el([0x1f, 0x43, 0xb6, 0x75], null),
    ...el([0xe7], [0]),
    ...block(0),
    ...el([0x1f, 0x43, 0xb6, 0x75], null),
    ...el([0xe7], [0x01, 0xe8, 0x48]), // 125,000 ms
    ...block(0),
  ]);
}

describe('POST /api/v1/transcriptions', () => {
  it('measures the recording, counts it, and turns it into text with Groq', async () => {
    const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = stack(() =>
      json({
        text: ' Remind me to water the plants. ',
        segments: [
          { text: ' Remind me to water the plants.', no_speech_prob: 0.01, avg_logprob: -0.2 },
        ],
      }),
    );

    const response = await call(WEBM);

    expect(response.status).toBe(200);
    expect(TranscriptSchema.parse(await response.json())).toEqual({
      text: 'Remind me to water the plants.',
      seconds: 1.1,
      secondsLeft: 898,
    });
    // Counted first, for the owner the token names: 1.08 seconds, as 2 (the database makes it 10).
    expect(requests.map((request) => request.url.href)).toEqual([rpc('claim_speech'), GROQ]);
    expect(bodyOf(requests[0])).toEqual({ p_owner_id: USER_ID, p_seconds: 2 });
    expect(requests[0]?.headers.get('apikey')).toBe('sb_secret_test');
    // Groq gets the file, its model and the key; nothing about the person.
    const groq = requests[1];
    expect(groq?.headers.get('authorization')).toBe('Bearer gsk_test_key');
    expect(bodyOf(groq)).toMatchObject({
      model: GROQ_SPEECH_MODEL,
      response_format: 'verbose_json',
      temperature: '0',
      file: {},
    });
    // The logs say how much was heard, never what.
    const logged = logs.mock.calls.map((args) => JSON.stringify(args)).join('\n');
    expect(logged).toContain('speech_transcribed');
    expect(logged).not.toMatch(/plants/i);
  });

  it('leaves out what Whisper heard in silence', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    stack(() =>
      json({
        text: ' Thank you for watching.',
        segments: [{ text: ' Thank you for watching.', no_speech_prob: 0.92, avg_logprob: -1.4 }],
      }),
    );
    const response = await call(WEBM);
    expect(response.status).toBe(200);
    expect(TranscriptSchema.parse(await response.json()).text).toBe('');

    expect(
      heardText('a b', [
        { text: ' a', no_speech_prob: 0.9, avg_logprob: -0.3 }, // sure of its words: kept
        { text: ' b', no_speech_prob: 0.7, avg_logprob: -1.5 },
      ]),
    ).toBe('a');
    expect(heardText('  as is  ', undefined)).toBe('as is');
  });

  it('asks Workers AI when Groq can’t, with the same recording', async () => {
    const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stack(() => json({ error: { message: 'over capacity' } }, { status: 503 }));
    const ai = workersAi(() => Promise.resolve({ text: 'Hola, ¿qué tal?', segments: [] }));

    const response = await call(WEBM, { bindings: ai.bindings });

    expect(response.status).toBe(200);
    expect(TranscriptSchema.parse(await response.json()).text).toBe('Hola, ¿qué tal?');
    expect(ai.runs).toEqual([
      {
        model: WORKERS_AI_SPEECH_MODEL,
        inputs: { audio: SPEECH_WEBM_BASE64, task: 'transcribe', vad_filter: true },
      },
    ]);
    expect(logs.mock.calls.map((args) => JSON.stringify(args)).join('\n')).toContain(
      '"workers-ai"',
    );
  });

  it('gives the seconds back when no provider can transcribe it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const requests = stack(() => json({}, { status: 429, headers: { 'retry-after': '30' } }));
    const ai = workersAi(() =>
      Promise.reject(new Error('AiError: 3040: Capacity temporarily exceeded')),
    );

    const response = await call(WEBM, { bindings: ai.bindings });

    expect(response.status).toBe(503);
    expect(await errorOf(response)).toMatchObject({
      code: 'provider_unavailable',
      message: SPEECH_UNAVAILABLE,
      retryable: true,
    });
    const release = requests.find((request) => request.url.href === rpc('release_speech'));
    expect(bodyOf(release)).toEqual({ p_owner_id: USER_ID, p_day: TODAY, p_seconds: 2 });
  });

  it('stops at a recording Groq can’t read: another provider couldn’t either', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const requests = stack(() =>
      json({ error: { message: 'could not process file' } }, { status: 400 }),
    );
    const ai = workersAi(() => Promise.resolve({ text: 'never asked' }));

    const response = await call(WEBM, { bindings: ai.bindings });

    expect(response.status).toBe(400);
    expect((await errorOf(response)).message).toBe(SPEECH_PROBLEMS.unreadable);
    expect(ai.runs).toEqual([]);
    expect(requests.some((request) => request.url.href === rpc('release_speech'))).toBe(true);
  });

  it('refuses what it can’t measure or allow before counting anything', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch(unexpected);
    const cases: [Uint8Array, CallOptions, number, string][] = [
      [WEBM, { type: 'audio/mpeg' }, 400, SPEECH_PROBLEMS.unsupported_type],
      [WEBM, { type: 'audio/mp4' }, 400, SPEECH_PROBLEMS.unreadable], // not what it says it is
      [WEBM.slice(0, 40), {}, 400, SPEECH_PROBLEMS.unreadable], // cut off before any audio
      [longWebm(), {}, 400, SPEECH_PROBLEMS.too_long],
      [new Uint8Array(4 * 1024 * 1024 + 1), {}, 413, SPEECH_PROBLEMS.too_large],
    ];
    for (const [body, options, status, message] of cases) {
      const response = await call(body, options);
      expect(response.status, message).toBe(status);
      expect((await errorOf(response)).message).toBe(message);
    }
    expect(requests).toEqual([]);
  });

  it('says when the day’s speech is used up, and asks no provider', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch((request) =>
      request.url.href === rpc('claim_speech')
        ? json(
            { code: 'P0001', message: 'speech_daily_limit_reached', details: null, hint: null },
            { status: 400 },
          )
        : unexpected(request),
    );
    const response = await call(WEBM);
    expect(response.status).toBe(429);
    expect(await errorOf(response)).toMatchObject({
      code: 'quota_exhausted',
      message: expect.stringContaining('up to 15 minutes of speech into text a day') as string,
      retryable: false,
    });
    expect(requests).toHaveLength(1);
  });

  it('holds back a burst of recordings, and lets nobody signed out in', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch(unexpected);
    const fast = await call(WEBM, {
      bindings: { SPEECH_LIMITER: limiter(false) as unknown as RateLimit },
    });
    expect(fast.status).toBe(429);
    expect((await errorOf(fast)).message).toBe(TOO_MANY_RECORDINGS);
    const anonymous = await call(WEBM, { signedIn: false });
    expect(anonymous.status).toBe(401);
    expect(requests).toEqual([]);
  });

  it('answers with the offline stand-in in tests, and never in production', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stack(() => json({ text: 'never asked' }));
    const offline = await call(WEBM, {
      bindings: { CHAT_MODEL: 'scripted', ENVIRONMENT: 'test' },
    });
    expect(TranscriptSchema.parse(await offline.json()).text).toBe(
      'This is the offline transcript of 1.1 seconds of Opus audio in WebM.',
    );
    const production = await call(WEBM, {
      bindings: { CHAT_MODEL: 'scripted', ENVIRONMENT: 'production' },
    });
    expect(production.status).toBe(500);
  });
});
