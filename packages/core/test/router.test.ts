import { describe, expect, it } from 'vitest';
import {
  classifyTask,
  findModel,
  LONG_PROMPT_TOKENS,
  MODELS,
  PROVIDERS,
  routeModels,
  routeScore,
  trainingTierAllowedIn,
  type Capability,
  type ModelHealth,
  type ModelInfo,
  type ModelQuota,
  type ProviderId,
  type RouteContext,
  type RouteRequest,
} from '../src/models';

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);

const ALL_DEPLOYED: ReadonlySet<ProviderId> = new Set(['groq', 'workers-ai', 'gemini']);
const NO_TRAINING: ReadonlySet<ProviderId> = new Set(['groq', 'workers-ai']);

function request(overrides: Partial<RouteRequest> = {}): RouteRequest {
  return {
    purpose: 'chat',
    text: 'What should I cook tonight?',
    promptTokens: 400,
    minimumPromptTokens: 300,
    privateContext: false,
    ...overrides,
  };
}

function context(overrides: Partial<RouteContext> = {}): RouteContext {
  return {
    available: NO_TRAINING,
    trainingConsent: false,
    country: 'IN',
    now: NOW,
    ...overrides,
  };
}

const ids = (models: readonly ModelInfo[]): string[] => models.map((model) => model.id);
const mayTrain = (model: ModelInfo): boolean =>
  PROVIDERS[model.provider].dataPolicy === 'may_train_free_tier';

function model(id: string): ModelInfo {
  const found = findModel(id);
  if (!found) throw new Error(`${id} is not in the registry`);
  return found;
}

describe('classifyTask', () => {
  const base = { purpose: 'chat' as const, text: 'Hello there', promptTokens: 100 };

  it.each([
    ['a side task, whatever it says', { purpose: 'side' as const, text: '```ts\nx```' }, 'side'],
    ['an attached image', { needs: ['vision'] as Capability[] }, 'vision'],
    ['a long prompt', { promptTokens: LONG_PROMPT_TOKENS }, 'long-document'],
    ['a web search', { webSearch: true }, 'research'],
    ['a code block', { text: 'Why does this fail?\n```js\nfoo()\n```' }, 'code'],
    ['two programming words', { text: 'My TypeScript function returns undefined' }, 'code'],
    ['asking for sources', { text: 'Find sources on the history of tea' }, 'research'],
    ['plain chat', {}, 'chat'],
    ['one programming-ish word only', { text: 'My class starts at nine' }, 'chat'],
    ['the same word twice', { text: 'git, git and more git' }, 'chat'],
  ])('reads %s', (_case, overrides, expected) => {
    expect(classifyTask({ ...base, ...overrides })).toBe(expected);
  });

  it('puts an image before length, and length before code', () => {
    expect(
      classifyTask({ ...base, needs: ['vision'], promptTokens: 50_000, text: '```x```' }),
    ).toBe('vision');
    expect(classifyTask({ ...base, promptTokens: 50_000, text: '```x```' })).toBe('long-document');
  });
});

describe('trainingTierAllowedIn', () => {
  it.each(['US', 'IN', 'JP', 'BR', 'CA', 'AU', 'SG', 'ZA'])('allows %s', (country) => {
    expect(trainingTierAllowedIn(country)).toBe(true);
  });

  it.each([
    ...['DE', 'FR', 'IE', 'ES', 'IT', 'PL', 'SE', 'NL', 'BE', 'AT', 'CY', 'MT'],
    ...['IS', 'LI', 'NO', 'CH', 'GB'],
    ...['GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'AX', 'JE', 'GG', 'IM', 'GI'],
  ])('refuses %s (EEA, UK or Switzerland)', (country) => {
    expect(trainingTierAllowedIn(country)).toBe(false);
  });

  it.each([undefined, '', 'XX', 'T1', 'gb', 'USA', 'U1'])(
    'refuses an unknown country: %o',
    (country) => {
      expect(trainingTierAllowedIn(country)).toBe(false);
    },
  );
});

describe('routeModels: the privacy rules (ADR-016)', () => {
  const countries = [
    ['an allowed country', 'IN', true],
    ['the EEA', 'DE', false],
    ['the UK', 'GB', false],
    ['Switzerland', 'CH', false],
    ['an unknown country', undefined, false],
  ] as const;
  const tasks: Partial<RouteRequest>[] = [
    {},
    { text: 'Fix my TypeScript function, the import fails' },
    { promptTokens: 30_000 },
    { webSearch: true },
    { needs: ['vision'] },
    { purpose: 'side' },
  ];
  const pins = [undefined, 'gemini:gemini-4-hydrogen', 'gemini:gemini-3.5-flash-lite'];

  it('sends nothing to a provider that may train unless all three conditions hold', () => {
    let routes = 0;
    for (const consent of [false, true]) {
      for (const [, country, countryAllowed] of countries) {
        for (const privateContext of [false, true]) {
          for (const task of tasks) {
            for (const pinned of pins) {
              const plan = routeModels(
                request({ ...task, privateContext, pinned }),
                context({ available: ALL_DEPLOYED, trainingConsent: consent, country }),
              );
              const allowed = consent && countryAllowed && !privateContext;
              const reached = plan.models.filter(mayTrain);
              if (!allowed)
                expect(
                  reached,
                  JSON.stringify({ consent, country, privateContext, task, pinned }),
                ).toEqual([]);
              routes += 1;
            }
          }
        }
      }
    }
    expect(routes).toBe(2 * 5 * 2 * 6 * 3);
  });

  it('names the rule that kept Gemini out, private context first', () => {
    const reasons = (overrides: Partial<RouteContext>, privateContext = false) =>
      routeModels(
        request({ privateContext }),
        context({ available: ALL_DEPLOYED, ...overrides }),
      ).excluded.filter((entry) => entry.id.startsWith('gemini:'));

    expect(reasons({ trainingConsent: true }, true)).toEqual([
      { id: 'gemini:gemini-4-hydrogen', reason: 'private_context' },
      { id: 'gemini:gemini-3.5-flash-lite', reason: 'private_context' },
    ]);
    expect(reasons({ trainingConsent: false })[0]?.reason).toBe('no_consent');
    expect(reasons({ trainingConsent: true, country: 'FR' })[0]?.reason).toBe('region');
  });

  it('uses Gemini when the user consented, from an allowed country, with nothing private', () => {
    const plan = routeModels(
      request(),
      context({ available: ALL_DEPLOYED, trainingConsent: true, country: 'US' }),
    );
    expect(plan.models.some(mayTrain)).toBe(true);
    expect(plan.excluded).toEqual([{ id: 'ollama:qwen3.5:4b', reason: 'not_configured' }]);
  });

  it('still prefers providers that never train, even with consent', () => {
    const plan = routeModels(
      request(),
      context({ available: ALL_DEPLOYED, trainingConsent: true, country: 'US' }),
    );
    expect(plan.models[0]?.id).toBe('groq:openai/gpt-oss-120b');
  });

  it('turns to Gemini for a prompt too long for the others, with consent', () => {
    const plan = routeModels(
      request({ promptTokens: 400_000 }),
      context({ available: ALL_DEPLOYED, trainingConsent: true, country: 'US' }),
    );
    expect(plan.task).toBe('long-document');
    expect(plan.models[0]?.id).toBe('gemini:gemini-4-hydrogen');
  });

  it('says why a pinned Gemini model was not used', () => {
    const plan = routeModels(
      request({ pinned: 'gemini:gemini-4-hydrogen', privateContext: true }),
      context({ available: ALL_DEPLOYED, trainingConsent: true, country: 'US' }),
    );
    expect(plan.pinnedUnavailable).toEqual({
      id: 'gemini:gemini-4-hydrogen',
      reason: 'private_context',
    });
    expect(plan.models[0]?.id).toBe('groq:openai/gpt-oss-120b');
  });
});

describe('routeModels: hard filters', () => {
  it('leaves out providers that are not set up, and local ones unless set up', () => {
    const plan = routeModels(request(), context({ available: new Set(['groq']) }));
    expect(ids(plan.models)).toEqual(['groq:openai/gpt-oss-120b', 'groq:openai/gpt-oss-20b']);
    expect(plan.excluded).toContainEqual({ id: 'ollama:qwen3.5:4b', reason: 'not_configured' });
    expect(plan.excluded).toContainEqual({
      id: 'workers-ai:@cf/openai/gpt-oss-120b',
      reason: 'not_configured',
    });
  });

  it('leaves out a provider or a model an administrator switched off', () => {
    const plan = routeModels(
      request(),
      context({ disabled: new Set(['workers-ai', 'groq:openai/gpt-oss-20b']) }),
    );
    expect(ids(plan.models)).toEqual(['groq:openai/gpt-oss-120b']);
    expect(plan.excluded).toContainEqual({ id: 'groq:openai/gpt-oss-20b', reason: 'disabled' });
  });

  it('keeps only models with the capabilities the request needs', () => {
    const plan = routeModels(request({ needs: ['vision'] }), context());
    expect(plan.task).toBe('vision');
    expect(ids(plan.models)).toEqual(['workers-ai:@cf/google/gemma-4-26b-a4b-it']);
    expect(plan.excluded).toContainEqual({
      id: 'groq:openai/gpt-oss-120b',
      reason: 'missing_capability',
    });
  });

  it('leaves out a model whose request limit cannot hold the essentials and an answer', () => {
    // Groq: 8,000 tokens a request, 2,048 of them for the answer.
    const plan = routeModels(
      request({ minimumPromptTokens: 6_000, promptTokens: 9_000 }),
      context(),
    );
    expect(plan.excluded).toContainEqual({ id: 'groq:openai/gpt-oss-120b', reason: 'too_small' });
    expect(plan.models[0]?.provider).toBe('workers-ai');
  });

  it('checks the smaller side-task reserve for side tasks', () => {
    // 6,500 + 1,024 fits in Groq's 8,000; 6,500 + 2,048 would not.
    const side = routeModels(request({ purpose: 'side', minimumPromptTokens: 6_500 }), context());
    expect(side.models[0]?.id).toBe('groq:openai/gpt-oss-20b');
    const chat = routeModels(request({ minimumPromptTokens: 6_500 }), context());
    expect(chat.excluded).toContainEqual({ id: 'groq:openai/gpt-oss-20b', reason: 'too_small' });
  });

  it('leaves out a model whose breaker is open', () => {
    const health = new Map<string, ModelHealth>([
      ['groq:openai/gpt-oss-120b', { breaker: 'open' }],
    ]);
    const plan = routeModels(request(), context({ health }));
    expect(plan.excluded).toContainEqual({
      id: 'groq:openai/gpt-oss-120b',
      reason: 'breaker_open',
    });
    expect(plan.models[0]?.id).toBe('workers-ai:@cf/openai/gpt-oss-120b');
  });

  it('keeps a half-open model in its usual place, so the probe happens', () => {
    const health = new Map<string, ModelHealth>([
      ['groq:openai/gpt-oss-120b', { breaker: 'half_open' }],
    ]);
    expect(routeModels(request(), context({ health })).models).toEqual(
      routeModels(request(), context()).models,
    );
  });

  it('leaves out a model the provider refuses until a later time, or with no headroom', () => {
    const quota = new Map<string, ModelQuota>([
      ['groq:openai/gpt-oss-120b', { headroom: 0.5, exhaustedUntil: NOW + 60_000 }],
      ['groq:openai/gpt-oss-20b', { headroom: 0 }],
      ['workers-ai:@cf/openai/gpt-oss-20b', { headroom: 0.9, exhaustedUntil: NOW - 1 }],
    ]);
    const plan = routeModels(request(), context({ quota }));
    expect(plan.excluded).toContainEqual({ id: 'groq:openai/gpt-oss-120b', reason: 'exhausted' });
    expect(plan.excluded).toContainEqual({ id: 'groq:openai/gpt-oss-20b', reason: 'exhausted' });
    expect(ids(plan.models)).toContain('workers-ai:@cf/openai/gpt-oss-20b');
  });

  it("leaves out Groq when this minute's tokens can't take the request", () => {
    const quota = new Map<string, ModelQuota>([
      ['groq:openai/gpt-oss-120b', { headroom: 0.9, tokensLeftThisMinute: 4_000 }],
    ]);
    // 3,000 prompt tokens and a 2,048 answer need 5,048 of the minute's 4,000.
    const plan = routeModels(request({ promptTokens: 3_000 }), context({ quota }));
    expect(plan.excluded).toContainEqual({
      id: 'groq:openai/gpt-oss-120b',
      reason: 'minute_tokens',
    });
    // A short request still fits.
    const short = routeModels(request({ promptTokens: 1_000 }), context({ quota }));
    expect(ids(short.models)).toContain('groq:openai/gpt-oss-120b');
  });

  it('returns no models, with every reason, when nothing may serve the request', () => {
    const plan = routeModels(request(), context({ available: new Set() }));
    expect(plan.models).toEqual([]);
    expect(plan.excluded).toHaveLength(MODELS.length);
  });
});

describe('routeModels: choosing and ordering', () => {
  it('answers chat with gpt-oss-120b on Groq, then the same model on Workers AI', () => {
    const plan = routeModels(request(), context());
    expect(plan.task).toBe('chat');
    expect(ids(plan.models).slice(0, 2)).toEqual([
      'groq:openai/gpt-oss-120b',
      'workers-ai:@cf/openai/gpt-oss-120b',
    ]);
  });

  it('gives side tasks the cheapest model: gpt-oss-20b, on Groq then Workers AI', () => {
    const plan = routeModels(request({ purpose: 'side' }), context());
    expect(ids(plan.models).slice(0, 2)).toEqual([
      'groq:openai/gpt-oss-20b',
      'workers-ai:@cf/openai/gpt-oss-20b',
    ]);
  });

  it('gives code to the strongest model', () => {
    const plan = routeModels(
      request({ text: 'Refactor this Python function: ```def f(): ...```' }),
      context(),
    );
    expect(plan.task).toBe('code');
    expect(plan.models[0]?.tier).toBe('reasoning');
  });

  it('gives a long prompt to a model that can hold all of it, not Groq', () => {
    const plan = routeModels(request({ promptTokens: 20_000 }), context());
    expect(plan.task).toBe('long-document');
    expect(plan.models[0]?.id).toBe('workers-ai:@cf/openai/gpt-oss-120b');
    // Groq would see only a trimmed prompt, so it falls behind models that hold it all.
    expect(ids(plan.models).indexOf('groq:openai/gpt-oss-120b')).toBeGreaterThan(
      ids(plan.models).indexOf('workers-ai:@cf/google/gemma-4-26b-a4b-it'),
    );
  });

  it('moves away from a model with little quota left', () => {
    const quota = new Map<string, ModelQuota>([['groq:openai/gpt-oss-120b', { headroom: 0.05 }]]);
    const plan = routeModels(request(), context({ quota }));
    expect(plan.models[0]?.id).toBe('workers-ai:@cf/openai/gpt-oss-120b');
  });

  it('keeps answers on the faster, steadier model while it has a fifth of its day left', () => {
    // The health measured locally in Phase 12 (task 6): Groq answered 158 of 160 calls, at 0.9 s
    // at the median; Workers AI 119 of 128, at 4.1 s.
    const health = new Map<string, ModelHealth>([
      ['groq:openai/gpt-oss-120b', { breaker: 'closed', successRate: 0.99, latencyMs: 900 }],
      [
        'workers-ai:@cf/openai/gpt-oss-120b',
        { breaker: 'closed', successRate: 0.93, latencyMs: 4_100 },
      ],
    ]);
    const left = (headroom: number) =>
      routeModels(
        request(),
        context({ health, quota: new Map([['groq:openai/gpt-oss-120b', { headroom }]]) }),
      ).models[0]?.id;
    expect(left(0.4)).toBe('groq:openai/gpt-oss-120b');
    expect(left(0.2)).toBe('groq:openai/gpt-oss-120b');
    expect(left(0.1)).toBe('workers-ai:@cf/openai/gpt-oss-120b');
  });

  it('moves away from a model that keeps failing or answers slowly', () => {
    const failing = new Map<string, ModelHealth>([
      ['groq:openai/gpt-oss-120b', { breaker: 'closed', successRate: 0.2, latencyMs: 9_000 }],
    ]);
    expect(routeModels(request(), context({ health: failing })).models[0]?.id).toBe(
      'workers-ai:@cf/openai/gpt-oss-120b',
    );
  });

  it('puts a pinned model first, then the same model at other providers', () => {
    const plan = routeModels(request({ pinned: 'groq:openai/gpt-oss-20b' }), context());
    expect(ids(plan.models).slice(0, 3)).toEqual([
      'groq:openai/gpt-oss-20b',
      'workers-ai:@cf/openai/gpt-oss-20b',
      'groq:openai/gpt-oss-120b',
    ]);
    expect(plan.pinnedUnavailable).toBeUndefined();
  });

  it('in Auto, prefers the family only as far as it suits the task', () => {
    // A side task's first choice is gpt-oss-20b; for chat, its stand-in after gpt-oss-120b is
    // the same 120b model, not the smaller one.
    expect(ids(routeModels(request(), context()).models).slice(0, 3)).toEqual([
      'groq:openai/gpt-oss-120b',
      'workers-ai:@cf/openai/gpt-oss-120b',
      'workers-ai:@cf/google/gemma-4-26b-a4b-it',
    ]);
  });

  it('falls back from a pinned model that cannot serve, and says why', () => {
    const health = new Map<string, ModelHealth>([['groq:openai/gpt-oss-20b', { breaker: 'open' }]]);
    const plan = routeModels(request({ pinned: 'groq:openai/gpt-oss-20b' }), context({ health }));
    expect(plan.pinnedUnavailable).toEqual({
      id: 'groq:openai/gpt-oss-20b',
      reason: 'breaker_open',
    });
    expect(plan.models[0]?.id).toBe('groq:openai/gpt-oss-120b');
  });

  it('says a pinned model it does not know is unknown', () => {
    const plan = routeModels(request({ pinned: 'groq:llama-3.3-70b-versatile' }), context());
    expect(plan.pinnedUnavailable).toEqual({
      id: 'groq:llama-3.3-70b-versatile',
      reason: 'unknown',
    });
    expect(plan.models[0]?.id).toBe('groq:openai/gpt-oss-120b');
  });

  it('ignores a pinned model for side tasks', () => {
    const plan = routeModels(
      request({ purpose: 'side', pinned: 'groq:openai/gpt-oss-120b' }),
      context(),
    );
    expect(plan.models[0]?.id).toBe('groq:openai/gpt-oss-20b');
    expect(plan.pinnedUnavailable).toBeUndefined();
  });

  it('uses Ollama in development when it is the only provider', () => {
    const plan = routeModels(request(), context({ available: new Set(['ollama']) }));
    expect(ids(plan.models)).toEqual(['ollama:qwen3.5:4b']);
  });

  it('lists every model once, in a stable order', () => {
    const plan = routeModels(
      request(),
      context({
        available: new Set(['groq', 'workers-ai', 'gemini', 'ollama']),
        trainingConsent: true,
        country: 'US',
      }),
    );
    expect(new Set(ids(plan.models)).size).toBe(MODELS.length);
    expect(routeModels(request(), context()).models).toEqual(
      routeModels(request(), context()).models,
    );
  });
});

describe('routeScore', () => {
  it('is highest for a healthy, idle model that fits the task', () => {
    const gptOss = model('groq:openai/gpt-oss-120b');
    const score = routeScore(gptOss, 'chat', { promptTokens: 100, purpose: 'chat' }, {});
    expect(score).toBeCloseTo(1 * (0.4 + 0.3 + 0.2 * 0.5 + 0.1 * 0.8), 6);
  });

  it('scales with how much of the prompt the model can hold', () => {
    const gptOss = model('groq:openai/gpt-oss-120b');
    const full = routeScore(gptOss, 'chat', { promptTokens: 5_952, purpose: 'chat' }, {});
    const half = routeScore(gptOss, 'chat', { promptTokens: 11_904, purpose: 'chat' }, {});
    expect(half).toBeCloseTo(full / 2, 6);
  });
});
