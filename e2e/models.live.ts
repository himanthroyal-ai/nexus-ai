import { MessageListSchema, ModelListSchema } from '@nexus/shared';
import type { Page } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';

/*
 * The model picker, live (`pnpm e2e:live`, see playwright.live.config.ts): the models this
 * computer can call, with the health and quota the ModelCoordinator keeps, and an answer from
 * the model chosen. One run asks one short, harmless question and for one title: two free
 * requests.
 */

const expect = baseExpect.configure({ timeout: 60_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('the picker lists the models set up here, and the one chosen answers', async ({
  memberPage: page,
  member,
  request,
}) => {
  const headers = { authorization: member.bearer };
  const listed = await request.get('/api/v1/models', { headers });
  expect(listed.status()).toBe(200);
  const { models } = ModelListSchema.parse(await listed.json());
  console.log(
    models
      .map((model) => `${model.id}: ${model.status}, ~${String(model.answersLeft)} answers left`)
      .join('\n'),
  );

  // Groq is always set up for the live check, and publishes its free limits.
  const groq = models.filter((model) => model.provider === 'groq');
  expect(groq.length).toBeGreaterThan(0);
  for (const model of groq) expect(model.answersLeft, model.id).toBeGreaterThan(0);
  // The member hasn't opted in, so a model that may train on prompts can't be chosen.
  for (const model of models.filter((option) => option.mayTrain)) {
    expect(model.blocked, model.id).not.toBeNull();
  }

  // Not Auto's usual first choice (gpt-oss-120b on Groq): Workers AI when it is on.
  const chosen =
    models.find((model) => model.provider === 'workers-ai' && model.status === 'ready') ??
    models.find((model) => model.id === 'groq:openai/gpt-oss-20b' && model.status === 'ready');
  if (!chosen) throw new Error('No model other than Auto’s first choice is ready.');
  const label = `${chosen.name} · ${chosen.providerName}`;

  await page.goto('/chat');
  await page.getByRole('button', { name: 'Model: Auto' }).click();
  await page
    .getByRole('menuitemradio', {
      name: new RegExp(`^${escape(chosen.name)}\\s*${escape(chosen.providerName)}`),
    })
    .click();
  await expect(page.getByRole('button', { name: `Model: ${label}` })).toBeVisible();

  await composer(page).fill('In one sentence, why is the sky blue?');
  await composer(page).press('Enter');
  await expect(page).toHaveURL(/\/chat\?id=[0-9a-f-]{36}$/);
  await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(1);

  const id = new URL(page.url()).searchParams.get('id') ?? '';
  const list = MessageListSchema.parse(
    await (await request.get(`/api/v1/conversations/${id}/messages`, { headers })).json(),
  );
  const answer = list.messages.find((message) => message.role === 'assistant');
  expect(answer?.status).toBe('complete');
  // The chosen model answered; if it was busy, the saved notice names it.
  expect(answer?.fallback?.from ?? answer?.model).toBe(chosen.id);
  if (answer?.fallback) {
    console.log(
      `${chosen.id} couldn't answer (${answer.fallback.reason}); ${String(answer.model)} did.`,
    );
  } else {
    // The answer's trust strip (the picker's button shows the same words).
    await expect(
      page.getByRole('main').getByRole('listitem').getByText(label, { exact: true }),
    ).toBeVisible();
  }

  // The sidebar counted it.
  await expect(
    page.getByRole('complementary', { name: 'Sidebar' }).getByText('1 / 40', { exact: true }),
  ).toBeVisible();
});
