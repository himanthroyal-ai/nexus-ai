import { MessageListSchema } from '@nexus/shared';
import type { Page } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';
import { pictureFile, png } from './support/pictures';

/*
 * Pictures, live (`pnpm e2e:live`, see playwright.live.config.ts): a picture attached in the
 * browser, shrunk and uploaded to local Storage, and a real model that can see pictures
 * describing it. Needs Workers AI (Gemma 4 sees pictures; Groq's models here don't): run with
 * CLOUDFLARE_API_TOKEN set, or the test is skipped. One question and one title: about 3 neurons
 * for the picture, and a few hundred tokens.
 */

const expect = baseExpect.configure({ timeout: 90_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });

test('a model that can see pictures answers about the one attached', async ({
  memberPage: page,
  member,
  request,
}) => {
  const headers = { authorization: member.bearer };
  const listed = (await (await request.get('/api/v1/models', { headers })).json()) as {
    models: { id: string; provider: string; status: string }[];
  };
  const seeing = listed.models.filter(
    (model) => model.provider === 'workers-ai' && model.status === 'ready',
  );
  test.skip(seeing.length === 0, 'Workers AI is off here: set CLOUDFLARE_API_TOKEN.');

  await page.goto('/chat');
  await page
    .locator('input[type="file"]')
    .setInputFiles([pictureFile('red.png', png(400, 300, 255, [220, 20, 30]))]);
  const chips = page.getByRole('list', { name: 'Pictures to send' });
  await expect(chips.getByRole('img', { name: 'red.png' })).toBeVisible();
  await expect(chips.getByRole('progressbar')).toHaveCount(0);

  await composer(page).fill(
    'What single colour fills this picture? Answer with just the colour’s name.',
  );
  await composer(page).press('Enter');
  await expect(page).toHaveURL(/\/chat\?id=[0-9a-f-]{36}$/);
  await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(1);

  const id = new URL(page.url()).searchParams.get('id') ?? '';
  const list = MessageListSchema.parse(
    await (await request.get(`/api/v1/conversations/${id}/messages`, { headers })).json(),
  );
  const question = list.messages.find((message) => message.role === 'user');
  expect(question?.images).toEqual([
    expect.objectContaining({ mimeType: 'image/jpeg', width: 400, height: 300 }),
  ]);
  const answer = list.messages.find((message) => message.role === 'assistant');
  console.log(`${String(answer?.model)}: ${String(answer?.content)}`);
  expect(answer?.status).toBe('complete');
  expect(answer?.model).toMatch(/^workers-ai:/);
  expect(answer?.content).toMatch(/red/i);
  await expect(
    page
      .getByRole('list', { name: 'Pictures sent' })
      .getByRole('img', { name: 'Picture you sent' }),
  ).toBeVisible();
});
