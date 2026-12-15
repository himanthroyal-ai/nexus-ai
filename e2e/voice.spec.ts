import type { Page, Request } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';

/*
 * Voice (Phase 8), end to end against the local stack: Chromium's fake microphone (a steady
 * beep) is recorded by MediaRecorder, the API measures the recording from its own bytes, and
 * the offline transcriber (CHAT_MODEL=scripted) says what it was given. Reading aloud uses a
 * stand-in for the browser's voices, which a headless browser may not have.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });
const mic = (page: Page) => page.getByRole('button', { name: 'Speak your message' });
const done = (page: Page) => page.getByRole('button', { name: 'Done speaking' });
const transcription = (request: Request) =>
  request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/transcriptions';
/** What the offline transcriber says it heard. */
const OFFLINE_TRANSCRIPT =
  'This is the offline transcript of \\d+\\.\\d seconds of Opus audio in WebM\\.';

// Chromium's fake microphone, for the whole file: a browser setting, so set per worker.
test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

test.describe('speaking a message', () => {
  test.use({ permissions: ['microphone'] });

  test('records the microphone and puts the words heard into the message box', async ({
    memberPage: page,
  }) => {
    await page.goto('/chat');
    await composer(page).fill('Here is what I said:');
    await mic(page).click();
    await expect(done(page)).toBeFocused();
    await expect(page.getByRole('timer')).toHaveText(/Recorded 0:0[1-9] of 2 minutes/);

    const sent = page.waitForRequest(transcription);
    await done(page).click();
    const request = await sent;
    expect(request.headers()['content-type']).toMatch(/^audio\/webm/);
    // The words join what was typed, for the person to check; nothing is sent by itself.
    await expect(composer(page)).toHaveValue(
      new RegExp(`^Here is what I said: ${OFFLINE_TRANSCRIPT}$`),
    );
    await expect(composer(page)).toBeFocused();
    await expect(mic(page)).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`recording has no serious accessibility violations (${theme})`, async ({
      memberPage: page,
    }) => {
      await useTheme(page, theme);
      await page.goto('/chat');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
      await mic(page).click();
      await expect(page.getByRole('timer')).toHaveText(/Recorded 0:0[1-9] of 2 minutes/);
      expect(await seriousViolations(page)).toEqual([]);
      await page.getByRole('button', { name: 'Cancel recording' }).click();
    });
  }

  test('throws a cancelled recording away', async ({ memberPage: page }) => {
    await page.goto('/chat');
    const requests: string[] = [];
    page.on('request', (request) => {
      if (transcription(request)) requests.push(request.url());
    });
    await mic(page).click();
    await expect(page.getByRole('timer')).toHaveText(/0:01/);
    await page.getByRole('button', { name: 'Cancel recording' }).click();
    await expect(mic(page)).toBeEnabled();
    await expect(composer(page)).toHaveValue('');
    expect(requests).toEqual([]);
  });
});

test.describe('a blocked microphone', () => {
  test('says how to allow it', async ({ memberPage: page }) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
    });
    await page.goto('/chat');
    await mic(page).click();
    await expect(page.getByText(/NEXUS can’t use your microphone/)).toBeVisible();
    await expect(mic(page)).toBeEnabled();
  });
});

test.describe('reading an answer aloud', () => {
  test('reads the answer’s words with the browser’s voice, and stops', async ({
    memberPage: page,
  }) => {
    await page.addInitScript(() => {
      // The browser's voices, as a stand-in that keeps what it was asked to say.
      const said: string[] = [];
      const queue: EventTarget[] = [];
      Object.assign(window, { said });
      class Utterance extends EventTarget {
        readonly text: string;
        constructor(text: string) {
          super();
          this.text = text;
        }
      }
      Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance });
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          speak: (utterance: Utterance) => {
            said.push(utterance.text);
            queue.push(utterance);
          },
          cancel: () => {
            for (const utterance of queue.splice(0)) utterance.dispatchEvent(new Event('error'));
          },
        },
      });
    });
    await page.goto('/chat');
    await composer(page).fill('Say something short.');
    await page.getByRole('button', { name: 'Send message' }).click();
    const read = page.getByRole('button', { name: 'Read aloud' });
    await expect(read).toBeVisible();
    await read.click();
    await expect(page.getByRole('button', { name: 'Stop reading' })).toBeVisible();
    const said = await page.evaluate(() => (window as unknown as { said: string[] }).said);
    expect(said.length).toBeGreaterThan(0);
    expect(said.join(' ')).not.toMatch(/[*#`]|\[\d+\]/);

    await page.getByRole('button', { name: 'Stop reading' }).click();
    await expect(read).toBeVisible();
  });
});
