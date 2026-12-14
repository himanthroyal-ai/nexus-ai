import path from 'node:path';
import { SPEECH_LIMITS, TranscriptSchema } from '@nexus/shared';
import type { Page } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';

/*
 * Voice, live (`pnpm e2e:live`, see playwright.live.config.ts): Chromium's microphone plays a
 * spoken sentence (support/speech.wav, made with Windows' own voice), MediaRecorder records it,
 * and a real Whisper turns it into text: Groq first, Workers AI if Groq can't. One recording of
 * about 5 seconds, which counts as 10 of the day's 900.
 */

const SPEECH = path.join(import.meta.dirname, 'support', 'speech.wav');

test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      // Played once, then silence.
      `--use-file-for-fake-audio-capture=${SPEECH}%noloop`,
    ],
  },
});

const expect = baseExpect.configure({ timeout: 60_000 });
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });

test('a real speech-to-text model hears what was said into the microphone', async ({
  memberPage: page,
}) => {
  await page.goto('/chat');
  await page.getByRole('button', { name: 'Speak your message' }).click();
  // The sentence lasts about 4 seconds.
  await expect(page.getByRole('timer')).toHaveText(/0:05/, { timeout: 15_000 });

  const answered = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/v1/transcriptions',
  );
  await page.getByRole('button', { name: 'Done speaking' }).click();
  const response = await answered;
  expect(response.status()).toBe(200);
  const transcript = TranscriptSchema.parse(await response.json());
  expect(transcript.seconds).toBeGreaterThan(4);
  expect(transcript.seconds).toBeLessThan(8);
  expect(transcript.secondsLeft).toBeLessThanOrEqual(
    SPEECH_LIMITS.secondsPerDay - SPEECH_LIMITS.minCountedSeconds,
  );

  await expect(composer(page)).toHaveValue(/water the plants/i);
  await expect(composer(page)).toHaveValue(/saturday morning/i);
});
