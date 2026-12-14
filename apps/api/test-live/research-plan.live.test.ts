import {
  chatSystemPrompt,
  MODELS,
  readResearchPlan,
  researchPlanMessage,
  researchRules,
} from '@nexus/core';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { chatModelFor, configuredProviders } from '../src/providers';
import { collect, textOf } from '../test/helpers/chat';

/**
 * Each configured model plans research for real (Phase 8, research mode): with the prompt a
 * research run sends (the app asks for the plan last), its reply must hold a plan the run can read, 1 to 4 searches that stand
 * alone. A model that can't is no failure of the run, which then searches the question itself,
 * but it would research worse: this says which models plan well. One request a model.
 */
const configured = configuredProviders(env);
const NONCE = 'n0nce1234567890ab';

describe.each(MODELS.map((entry) => [entry.id, entry] as const))('%s', (_id, entry) => {
  it.skipIf(!configured.has(entry.provider))('plans research as JSON', async () => {
    const model = chatModelFor(entry, env);
    if (!model) throw new Error(`${entry.id} could not be built`);
    const system = [
      chatSystemPrompt({ now: new Date(), research: true }),
      researchRules(NONCE),
    ].join('\n\n');
    const started = Date.now();
    const { chunks, error } = await collect(
      model.stream(
        {
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: 'Which is older, the Eiffel Tower or the Statue of Liberty?' },
            {
              role: 'assistant',
              content:
                'The Statue of Liberty was dedicated in 1886, the Eiffel Tower opened in 1889.',
            },
            { role: 'user', content: 'How tall is each of them now?' },
            researchPlanMessage(),
          ],
          maxOutputTokens: model.info.outputTokens,
          toolChoice: 'none',
        },
        AbortSignal.timeout(90_000),
      ),
    );
    const text = textOf(chunks);
    const plan = readResearchPlan(text);
    console.log(
      `${entry.id}: ${error ? `failed (${error.code})` : JSON.stringify(plan ?? text.slice(0, 160))}` +
        ` in ${String(Date.now() - started)} ms`,
    );
    expect(error).toBeUndefined();
    expect(plan?.length).toBeGreaterThanOrEqual(1);
    expect(plan?.length).toBeLessThanOrEqual(4);
    // Each query stands alone: "each of them" is named.
    const named = (plan ?? []).map((search) => search.query.toLowerCase()).join(' ');
    expect(named).toMatch(/eiffel|liberty/);
  });
});
