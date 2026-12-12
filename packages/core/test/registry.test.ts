import { describe, expect, it } from 'vitest';
import {
  findModel,
  findProvider,
  MODELS,
  PROVIDERS,
  requestTokenLimit,
  type Capability,
  type ModelTier,
  type ProviderId,
} from '../src/models';

/**
 * The stable models each provider offers free, copied from its own pages on 2026-12-12
 * (FREE_TIER_MATRIX §2). This list is kept apart from the registry on purpose: listing a new
 * model means checking the provider's pricing and adding the model here too. Previews are left
 * out, because providers withdraw them at short notice. Ollama runs on this computer, so all
 * of its models are free.
 */
const FREE_AND_STABLE: Readonly<
  Record<Exclude<ProviderId, 'ollama' | 'scripted'>, readonly string[]>
> = {
  // console.groq.com/docs/rate-limits: the free plan's models.
  groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
  // developers.cloudflare.com/workers-ai/platform/pricing: not marked paid-only.
  'workers-ai': [
    '@cf/openai/gpt-oss-120b',
    '@cf/openai/gpt-oss-20b',
    '@cf/google/gemma-4-26b-a4b-it',
    '@cf/zai-org/glm-4.7-flash',
    '@cf/ibm-granite/granite-4.0-h-micro',
    '@cf/meta/llama-4-scout-17b-16e-instruct',
    '@cf/mistralai/mistral-small-3.1-24b-instruct',
    '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  ],
  // aistudio.google.com/docs/pricing: "Free of charge" on the free tier, and stable.
  gemini: [
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ],
};

/** Models the same pages say cost money or need a paid plan. None may ever be listed. */
const NOT_FREE: readonly RegExp[] = [
  /^groq:.*llama/, // Groq: Llama models are for Enterprise accounts only.
  /^workers-ai:.*(kimi|glm-5|deepseek-v4|inkling)/, // Workers AI: paid plan only.
  /^gemini:.*(carbon|neon|argon|-pro|image|omni|live|tts)/, // Gemini: no free tier.
];

/** `models.id` as the database checks it (20261211120600_operations.sql). */
const DATABASE_MODEL_ID = /^[a-z][a-z0-9-]*:[A-Za-z0-9._/@:-]{1,120}$/;

const CAPABILITIES: readonly Capability[] = ['tools', 'json', 'vision', 'reasoning'];
const TIERS: readonly ModelTier[] = ['fast', 'balanced', 'reasoning'];

/** The smallest prompt a request must leave room for, beside the answer. */
const MIN_PROMPT_TOKENS = 2_048;

describe('the model registry: free models only', () => {
  it.each(MODELS.filter((model) => model.provider !== 'ollama'))(
    'lists $id because its provider offers it free',
    (model) => {
      const provider = model.provider as Exclude<ProviderId, 'ollama' | 'scripted'>;
      expect(FREE_AND_STABLE[provider]).toContain(model.model);
    },
  );

  it('never lists a model that costs money or needs a paid plan', () => {
    for (const model of MODELS) {
      for (const pattern of NOT_FREE) expect(model.id).not.toMatch(pattern);
    }
  });

  it('catches the paid models it is meant to', () => {
    const paid = [
      'groq:llama-3.3-70b-versatile',
      'workers-ai:@cf/moonshotai/kimi-k2.6',
      'workers-ai:@cf/zai-org/glm-5.3',
      'gemini:gemini-4-carbon',
      'gemini:gemini-3.1-pro-preview',
    ];
    for (const id of paid) expect(NOT_FREE.some((pattern) => pattern.test(id))).toBe(true);
  });

  it('keeps Ollama and the offline test model on this computer, and only them', () => {
    for (const provider of Object.values(PROVIDERS)) {
      expect(provider.localOnly).toBe(provider.id === 'ollama' || provider.id === 'scripted');
    }
  });

  it('lists no model of the offline test provider, which only tests and development use', () => {
    const testOnly = Object.values(PROVIDERS).filter((provider) => provider.testOnly);
    expect(testOnly.map((provider) => provider.id)).toEqual(['scripted']);
    expect(MODELS.filter((model) => model.provider === 'scripted')).toEqual([]);
  });
});

describe('the model registry: data policies (ADR-016)', () => {
  it('marks only Gemini as possibly training on what it is sent', () => {
    for (const provider of Object.values(PROVIDERS)) {
      expect(provider.dataPolicy).toBe(
        provider.id === 'gemini' ? 'may_train_free_tier' : 'no_training',
      );
    }
  });

  it('offers every tier and capability without training, so private context always has a model', () => {
    const neverTrains = MODELS.filter(
      (model) =>
        PROVIDERS[model.provider].dataPolicy === 'no_training' &&
        !PROVIDERS[model.provider].localOnly,
    );
    for (const tier of TIERS) {
      expect(neverTrains.some((model) => model.tier === tier)).toBe(true);
    }
    for (const capability of CAPABILITIES) {
      expect(neverTrains.some((model) => model.capabilities.includes(capability))).toBe(true);
    }
  });
});

describe('the model registry: complete entries', () => {
  it('gives every model a unique id that the database accepts', () => {
    const ids = MODELS.map((model) => model.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const model of MODELS) {
      expect(model.id).toBe(`${model.provider}:${model.model}`);
      expect(model.id).toMatch(DATABASE_MODEL_ID);
    }
  });

  it.each(MODELS)('describes $id completely', (model) => {
    expect(PROVIDERS[model.provider].id).toBe(model.provider);
    expect(model.name.trim()).not.toBe('');
    expect(model.family).toMatch(/^[a-z0-9][a-z0-9.-]*$/);
    expect(TIERS).toContain(model.tier);
    expect(new Set(model.capabilities).size).toBe(model.capabilities.length);
    for (const capability of model.capabilities) expect(CAPABILITIES).toContain(capability);
    expect(model.qualityPrior).toBeGreaterThan(0);
    expect(model.qualityPrior).toBeLessThanOrEqual(1);

    expect(Number.isInteger(model.answerTokens)).toBe(true);
    expect(model.answerTokens).toBeGreaterThan(0);
    if (model.maxOutputTokens !== undefined) {
      expect(model.answerTokens).toBeLessThanOrEqual(model.maxOutputTokens);
    }
    expect(requestTokenLimit(model)).toBeGreaterThanOrEqual(model.answerTokens + MIN_PROMPT_TOKENS);
  });

  it.each(MODELS)('states the free limits of $id the way its provider does', (model) => {
    const { limits } = model;
    switch (model.provider) {
      case 'groq':
        expect(limits).toEqual({
          kind: 'published',
          requestsPerMinute: 30,
          requestsPerDay: 1_000,
          tokensPerMinute: 8_000,
          tokensPerDay: 200_000,
        });
        expect(model.neurons).toBeUndefined();
        break;
      case 'workers-ai':
        expect(limits).toEqual({ kind: 'published', requestsPerMinute: 300 });
        expect(model.neurons?.input).toBeGreaterThan(0);
        expect(model.neurons?.output).toBeGreaterThan(0);
        break;
      case 'gemini':
        expect(limits).toEqual({ kind: 'unpublished' });
        expect(model.neurons).toBeUndefined();
        break;
      case 'ollama':
        expect(limits).toEqual({ kind: 'local' });
        expect(model.neurons).toBeUndefined();
        break;
    }
  });

  it('gives Workers AI its shared daily allowance, and no one else', () => {
    for (const provider of Object.values(PROVIDERS)) {
      if (provider.id === 'workers-ai') expect(provider.neuronsPerDay).toBe(10_000);
      else expect(provider.neuronsPerDay).toBeUndefined();
    }
  });
});

describe('the model registry: families (ADR-017)', () => {
  it('runs gpt-oss on Groq and Workers AI, so either can stand in for the other', () => {
    for (const family of ['gpt-oss-120b', 'gpt-oss-20b']) {
      const providers = MODELS.filter((model) => model.family === family).map(
        (model) => model.provider,
      );
      expect(providers.sort()).toEqual(['groq', 'workers-ai']);
    }
  });

  it('keeps one model per family at each provider, all of the same tier', () => {
    const families = new Map<string, Set<string>>();
    for (const model of MODELS) {
      const providers = families.get(model.family) ?? new Set<string>();
      expect(providers.has(model.provider)).toBe(false);
      providers.add(model.provider);
      families.set(model.family, providers);
      const tiers = new Set(
        MODELS.filter((other) => other.family === model.family).map((other) => other.tier),
      );
      expect(tiers.size).toBe(1);
    }
  });
});

describe('findModel and findProvider', () => {
  it('finds a model by its registry id, and nothing else', () => {
    expect(findModel('groq:openai/gpt-oss-120b')?.name).toBe('gpt-oss-120b');
    expect(findModel('ollama:qwen3.5:4b')?.provider).toBe('ollama');
    expect(findModel('openai/gpt-oss-120b')).toBeUndefined();
    expect(findModel('groq:llama-3.3-70b-versatile')).toBeUndefined();
    expect(findModel('scripted:echo')).toBeUndefined();
  });

  it('finds a provider by its id', () => {
    expect(findProvider('workers-ai')?.name).toBe('Cloudflare');
    expect(findProvider('scripted')?.testOnly).toBe(true);
    expect(findProvider('fake')).toBeUndefined();
    expect(findProvider('toString')).toBeUndefined();
  });
});

describe('requestTokenLimit', () => {
  it('caps a Groq request at its 8,000 tokens a minute, not its 131K window', () => {
    expect(requestTokenLimit(model('groq:openai/gpt-oss-120b'))).toBe(8_000);
  });

  it('uses the context window where no per-minute limit is smaller', () => {
    expect(requestTokenLimit(model('workers-ai:@cf/google/gemma-4-26b-a4b-it'))).toBe(256_000);
    expect(requestTokenLimit(model('gemini:gemini-4-hydrogen'))).toBe(1_048_576);
    expect(requestTokenLimit(model('ollama:qwen3.5:4b'))).toBe(4_096);
  });
});

function model(id: string) {
  const found = findModel(id);
  if (!found) throw new Error(`${id} is not in the registry`);
  return found;
}
