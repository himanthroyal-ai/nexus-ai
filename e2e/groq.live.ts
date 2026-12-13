import { ConversationSchema, MessageListSchema } from '@nexus/shared';
import type { Page } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';
import { only, send } from './support/stream';

/*
 * The live check (`pnpm e2e:live`, see playwright.live.config.ts): the real app answering with
 * Groq. One run asks Groq two short questions and for one title: three free requests. The
 * questions are harmless and hold no personal data, because they leave this machine.
 */

/** A real model takes a few seconds, longer when it reasons first or is busy. */
const expect = baseExpect.configure({ timeout: 60_000 });

const ANSWER_MODEL = { id: 'groq:openai/gpt-oss-120b', provider: 'groq' };
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });

test('Groq streams an answer, names the chat, and the app keeps both', async ({
  memberPage: page,
  member,
  request,
  baseURL,
}) => {
  const headers = { authorization: member.bearer };
  const created = await request.post('/api/v1/conversations', { headers, data: {} });
  expect(created.status()).toBe(201);
  const { id } = ConversationSchema.parse(await created.json());

  // 1. The stream, as it arrives.
  const arrivals = await send(
    new URL(baseURL ?? '').origin,
    member,
    id,
    'In three sentences, what is the capital of Portugal known for?',
  );
  const [meta] = only(arrivals, 'meta');
  expect(meta?.model).toEqual(ANSWER_MODEL);
  expect(only(arrivals, 'error')).toEqual([]);
  expect(only(arrivals, 'done')).toEqual([{ type: 'done', status: 'complete' }]);

  // In pieces, over time: streamed, not delivered at the end.
  const deltas = arrivals.filter(({ event }) => event.type === 'delta');
  expect(deltas.length).toBeGreaterThan(1);
  expect((deltas.at(-1)?.at ?? 0) - (deltas[0]?.at ?? 0)).toBeGreaterThan(0);
  const answer = only(arrivals, 'delta')
    .map((delta) => delta.text)
    .join('');
  expect(answer).toMatch(/Lisbon/i);

  const [usage] = only(arrivals, 'usage');
  expect(usage?.inputTokens).toBeGreaterThan(0);
  expect(usage?.outputTokens).toBeGreaterThan(0);

  // The small model named the chat while the answer was written.
  const title = only(arrivals, 'title')[0]?.title ?? '';
  expect(title).not.toBe('');

  // For whoever runs this by hand: the numbers behind the checks.
  const seconds = (ms = 0) => `${(ms / 1_000).toFixed(2)} s`;
  console.log(
    `Groq streamed ${String(deltas.length)} pieces, from ${seconds(deltas[0]?.at)} to ` +
      `${seconds(deltas.at(-1)?.at)} after sending; ${String(usage?.inputTokens)} tokens in, ` +
      `${String(usage?.outputTokens)} out. Title: "${title}".`,
  );
  // 2. Saved exactly as it was streamed.
  const first = MessageListSchema.parse(
    await (await request.get(`/api/v1/conversations/${id}/messages`, { headers })).json(),
  );
  expect(first.messages.find((message) => message.id === meta?.assistantMessageId)).toMatchObject({
    content: answer,
    status: 'complete',
    model: ANSWER_MODEL.id,
    provider: 'groq',
  });

  // 3. The app shows it, and asks a follow-up that only the earlier turn can answer.
  await page.goto(`/chat?id=${id}`);
  await expect(page).toHaveTitle(`${title} · NEXUS AI`);
  await expect(page.getByText('gpt-oss-120b · Groq')).toBeVisible();
  await composer(page).fill('Which country did I just ask you about? Reply with its name only.');
  await composer(page).press('Enter');
  await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(2);
  await expect(page.getByText('gpt-oss-120b · Groq')).toHaveCount(2);
  await expect(page.locator('.markdown').last()).toContainText(/Portugal/i);

  // The follow-up went to Groq after the first answer, and was saved.
  const both = MessageListSchema.parse(
    await (await request.get(`/api/v1/conversations/${id}/messages`, { headers })).json(),
  );
  const followUp = both.messages.find((message) => message.parentId === meta?.assistantMessageId);
  const reply = both.messages.find(
    (message) => message.role === 'assistant' && message.parentId === followUp?.id,
  );
  expect(reply).toMatchObject({ status: 'complete', model: ANSWER_MODEL.id, provider: 'groq' });
  expect(reply?.content).toMatch(/Portugal/i);
  // 4. A reload shows both answers, and the sidebar knows the chat by its new name.
  await page.reload();
  await expect(page.getByText('gpt-oss-120b · Groq')).toHaveCount(2);
  await expect(page.locator('.markdown').last()).toContainText(/Portugal/i);
  await expect(
    page.getByRole('complementary', { name: 'Sidebar' }).getByRole('link', { name: title }),
  ).toHaveAttribute('aria-current', 'page');
});
