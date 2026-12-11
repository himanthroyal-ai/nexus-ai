import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';

/*
 * The chat, end to end, against the offline scripted model (`pnpm preview` sets
 * CHAT_MODEL=scripted): no AI provider is called. Markers such as [[slow]] in a message change
 * what the model does (apps/api/src/providers/scripted.ts).
 */

/**
 * Answers stream for a few seconds, longer when many tests run at once: waiting 5 s fails a test
 * whose answer is merely slow (and its clean-up then deletes the user mid-answer).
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

const answerTo = (page: Page, text: string) => page.getByText(`You said: “${text}”`);
/** The scripted model's answer, whatever it was asked: "You said: “…”. …". */
const anyAnswer = (page: Page) => page.getByText(/^You said: “/);

test.describe('chat', () => {
  test('answers a new chat, names it and keeps it', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await expect(page.getByRole('heading', { level: 1, name: /How can I help/ })).toBeVisible();
    await expect(page).toHaveTitle('Chat · NEXUS AI');

    await ask(page, 'Plan a weekend in Lisbon');

    await expect(page).toHaveURL(/\/chat\?id=[0-9a-f-]{36}$/);
    await expect(page.getByText('Plan a weekend in Lisbon', { exact: true })).toBeVisible();
    await expect(answerTo(page, 'Plan a weekend in Lisbon')).toBeVisible();
    await answersDone(page);
    await expect(page.getByText('Offline test model', { exact: true })).toBeVisible();
    await expect(page).toHaveTitle('Plan a weekend in Lisbon · NEXUS AI');
    await expect(composer(page)).toHaveValue('');

    await ask(page, 'And on a budget?');
    await expect(answerTo(page, 'And on a budget?')).toBeVisible();
    await answersDone(page, 2);

    await page.reload();
    await expect(answerTo(page, 'Plan a weekend in Lisbon')).toBeVisible();
    await expect(answerTo(page, 'And on a budget?')).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Plan a weekend in Lisbon' }),
    ).toBeAttached();
  });

  test('formats answers as Markdown, safely', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await ask(page, '[[markdown]] Show me some formatting');
    await answersDone(page);

    await expect(page.getByRole('heading', { level: 2, name: 'A scripted answer' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'TypeScript' })).toBeVisible();
    const link = page.getByRole('link', { name: 'link', exact: true });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    await expect(page.getByRole('button', { name: 'Copy code' })).toBeVisible();
    await expect(page.locator('.code-block .hljs-keyword').first()).toHaveText('export');
  });

  test('stops an answer and keeps what was written', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await ask(page, '[[slow]] Tell me a long story');
    const answer = anyAnswer(page);
    await expect(answer).toBeVisible();

    await page.getByRole('button', { name: 'Stop the answer' }).click();

    await expect(page.getByText('Stopped.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
    const written = await answer.textContent();
    expect(written).not.toContain('It received');

    await page.reload();
    await expect(page.getByText('Stopped.', { exact: true })).toBeVisible();
    await expect(answer).toHaveText(written ?? '');
  });

  test('writes a new answer and switches between versions', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await ask(page, 'Hello there');
    await answersDone(page);

    await page.getByRole('button', { name: 'Write a new answer' }).click();
    await expect(page.getByRole('group', { name: 'Answer 2 of 2' })).toBeVisible();
    await answersDone(page);

    const saved = page.waitForResponse(
      (response) => response.request().method() === 'PATCH' && response.ok(),
    );
    await page.getByRole('button', { name: 'Previous answer' }).click();
    await expect(page.getByRole('group', { name: 'Answer 1 of 2' })).toBeVisible();
    await saved;

    await page.reload();
    await expect(page.getByRole('group', { name: 'Answer 1 of 2' })).toBeVisible();
  });

  test('edits a message into a new branch', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await ask(page, 'First version');
    await answersDone(page);

    await page.getByRole('button', { name: 'Edit message' }).click();
    const edit = page.getByRole('textbox', { name: 'Edit your message' });
    await expect(edit).toHaveValue('First version');
    await edit.fill('Second version');
    await edit.press('Enter');

    await expect(answerTo(page, 'Second version')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Message 2 of 2' })).toBeVisible();
    await answersDone(page);

    await page.getByRole('button', { name: 'Previous message' }).click();
    await expect(answerTo(page, 'First version')).toBeVisible();
    await expect(answerTo(page, 'Second version')).toHaveCount(0);
  });

  test('explains a failed answer and offers a retry', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await ask(page, '[[busy]] Are you there?');

    await expect(
      page.getByText('The free AI model is busy. Try again in 7 seconds.'),
    ).toBeVisible();
    await expect(page.getByText(/^Trace ID:/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry' })).toBeEnabled();
  });

  test('keeps the words of an answer the model cut off', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await ask(page, '[[cut]] Tell me everything');

    await expect(
      page.getByText('The AI model is unavailable right now. Try again in a moment.'),
    ).toBeVisible();
    await expect(anyAnswer(page)).toBeVisible();
  });

  test('says so when a conversation is not there', async ({ memberPage: page, consoleGuard }) => {
    consoleGuard.allow(/status of 404/);
    await page.goto('/chat?id=00000000-0000-4000-8000-000000000000');
    const missing = page.getByRole('heading', { level: 1, name: 'This conversation isn’t here' });
    await expect(missing).toBeVisible();

    await page.goto('/chat?id=not-a-conversation');
    await expect(missing).toBeVisible();

    await page.getByRole('link', { name: 'Start a new chat' }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByRole('heading', { level: 1, name: /How can I help/ })).toBeVisible();
  });

  test('opens a new chat from the keyboard', async ({ memberPage: page }) => {
    await page.goto('/');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Welcome to NEXUS AI' }),
    ).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Shift+O');
    await expect(page).toHaveURL(/\/chat$/);
    await expect(composer(page)).toBeVisible();
  });

  test('has no serious accessibility violations', async ({ memberPage: page }) => {
    const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    const serious = async () =>
      (await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()).violations
        .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
        .map((violation) => ({
          id: violation.id,
          targets: violation.nodes.map((node) => node.target.join(' ')),
        }));

    await page.goto('/chat');
    await expect(composer(page)).toBeVisible();
    expect(await serious()).toEqual([]);

    await ask(page, '[[markdown]] Show me some formatting');
    await answersDone(page);
    expect(await serious()).toEqual([]);
  });
});
