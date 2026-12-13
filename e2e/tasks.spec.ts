import type { APIRequestContext, Page } from '@playwright/test';
import { MemoryListSchema } from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import type { TestUser } from './support/supabase';

/*
 * Agent tasks, end to end (Phase 7), against the offline scripted model (`pnpm preview`): a
 * `[[tool:<name> <json arguments>]]` marker in a message makes the model call that tool, one
 * marker a step (apps/api/src/providers/scripted.ts). The tools themselves are the real ones:
 * the calculator calculates, and saving a memory waits for the approval card. The message's own
 * words must still make the turn offer the tool, as for any message.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });

async function ask(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

/** Waits until `count` answers have finished: each then shows its actions. */
async function answersDone(page: Page, count = 1) {
  await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(count);
}

const calculate = (expression: string) => `[[tool:calculator {"expression":"${expression}"}]]`;
const saveMemory = (content: string) => `[[tool:save_memory {"content":"${content}"}]]`;

/** The line above an answer that used tools, saying what the task did. */
const timeline = (page: Page, line: string | RegExp) =>
  page.locator('summary').getByText(line, { exact: typeof line === 'string' });

const card = (page: Page) => page.getByRole('region', { name: 'Approve this?' });

async function memories(request: APIRequestContext, user: TestUser): Promise<string[]> {
  const response = await request.get('/api/v1/memories', {
    headers: { authorization: user.bearer },
  });
  expect(response.status()).toBe(200);
  return MemoryListSchema.parse(await response.json()).memories.map((memory) => memory.content);
}

test.describe('agent tasks', () => {
  test('shows the steps of a task that used a tool, and keeps them', async ({
    memberPage: page,
  }) => {
    await page.goto('/chat');
    // The answer's numbers are checked from three significant digits: 408 is, 36 wouldn't be.
    await ask(page, `What is 12*34? ${calculate('12*34')}`);

    await expect(page.getByText(/^From the tools: calculator returned/)).toBeVisible();
    await answersDone(page);
    const line = timeline(page, 'Calculated · checked the answer');
    await expect(line).toBeVisible();

    await line.click();
    await expect(page.getByText('Calculator', { exact: true })).toBeVisible();
    await expect(page.getByText('Check the answer', { exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Checks' })).toBeVisible();

    await page.reload();
    await expect(timeline(page, 'Calculated · checked the answer')).toBeVisible();
    await expect(page.getByText(/^From the tools: calculator returned/)).toBeVisible();
  });

  test('saves a memory only once it is approved', async ({ memberPage: page, member }) => {
    await page.goto('/chat');
    await ask(page, `Remember that I like green tea. ${saveMemory('Likes green tea')}`);

    await expect(card(page)).toBeVisible();
    await expect(card(page).getByText('Save to your memory: “Likes green tea”')).toBeVisible();
    await expect(timeline(page, 'Waiting for your approval')).toBeVisible();
    expect(await memories(page.request, member)).toEqual([]);

    await card(page).getByRole('button', { name: 'Approve' }).click();

    await expect(card(page)).toBeHidden();
    await expect(page.getByText(/^From the tools: save_memory returned/)).toBeVisible();
    await answersDone(page);
    await expect(timeline(page, 'Saved a memory')).toBeVisible();
    expect(await memories(page.request, member)).toEqual(['Likes green tea']);
  });

  test('saves nothing when it is denied', async ({ memberPage: page, member }) => {
    await page.goto('/chat');
    await ask(page, `Remember that my favourite colour is teal. ${saveMemory('Likes teal')}`);

    await card(page).getByRole('button', { name: 'Deny' }).click();

    await expect(card(page)).toBeHidden();
    await answersDone(page);
    await expect(timeline(page, 'You denied saving a memory')).toBeVisible();
    expect(await memories(page.request, member)).toEqual([]);

    await page.reload();
    await expect(timeline(page, 'You denied saving a memory')).toBeVisible();
    await expect(card(page)).toBeHidden();
  });

  test('brings a waiting approval back after a reload', async ({ memberPage: page, member }) => {
    await page.goto('/chat');
    await ask(page, `Remember that I cycle to work. ${saveMemory('Cycles to work')}`);
    await expect(card(page)).toBeVisible();

    await page.reload();

    await expect(card(page).getByText('Save to your memory: “Cycles to work”')).toBeVisible();
    await card(page).getByRole('button', { name: 'Approve' }).click();
    await answersDone(page);
    await expect(timeline(page, 'Saved a memory')).toBeVisible();
    expect(await memories(page.request, member)).toEqual(['Cycles to work']);
  });

  test('carries a long task on in the next request at once', async ({ memberPage: page }) => {
    await page.goto('/chat');
    // Five calls and the answer take six replies: four fit in a request.
    const carriedOn = page.waitForRequest(
      (request) => request.method() === 'POST' && /\/runs\/[0-9a-f-]{36}$/.test(request.url()),
    );
    const sums = ['100+23', '200+34', '300+45', '400+56', '500+67'];
    await ask(page, `Add these up: ${sums.map(calculate).join(' ')}`);

    await carriedOn;
    await answersDone(page);
    await expect(timeline(page, 'Calculated (5) · checked the answer')).toBeVisible();
    await expect(
      page.getByText(/^From the tools: calculator returned 100\+23 = 123;/),
    ).toBeVisible();
    await expect(page.getByText('This task paused before it finished.')).toBeHidden();
  });

  test('stops a task, keeping its steps and what it wrote', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await ask(page, `[[slow]] What is 6*7? ${calculate('6*7')}`);
    const answer = page.getByText(/^From the tools: calculator returned/);
    await expect(answer).toBeVisible();

    await page.getByRole('button', { name: 'Stop the answer' }).click();

    await expect(page.getByText('Stopped.', { exact: true })).toBeVisible();
    await expect(timeline(page, 'Calculated')).toBeVisible();
    const written = await answer.textContent();

    await page.reload();
    await expect(page.getByText('Stopped.', { exact: true })).toBeVisible();
    await expect(timeline(page, 'Calculated')).toBeVisible();
    await expect(answer).toHaveText(written ?? '');
  });

  test('ends a task at the most steps it may take, and says so', async ({ memberPage: page }) => {
    await page.goto('/chat');
    // Nine calls asked for: the seventh is the last, and the eighth reply must answer.
    const sums = ['1+1', '2+2', '3+3', '4+4', '5+5', '6+6', '7+7', '8+8', '9+9'];
    await ask(page, `Add these up: ${sums.map(calculate).join(' ')}`);

    await answersDone(page);
    await expect(timeline(page, /^Calculated \(7\)/)).toBeVisible();
    await expect(
      page
        .getByRole('list', { name: 'Checks' })
        .getByText('Stopped at the most steps a task may take: the answer may be incomplete'),
    ).toBeVisible();
  });
});
