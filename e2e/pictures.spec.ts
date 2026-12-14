import type { Page, Request } from '@playwright/test';
import { IMAGE_PROBLEMS } from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import { pictureFile, png } from './support/pictures';

/*
 * Pictures sent with a message (Phase 8), end to end against `pnpm preview`'s local stack: the
 * browser shrinks and saves each picture again, uploads it to local Storage, and the API reads
 * what arrived. The offline model (scripted-chat, which can see pictures) answers by describing
 * each picture in its prompt from the picture's own bytes: so the test sees what reached it.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });
const picker = (page: Page) => page.locator('input[type="file"]');
const chips = (page: Page) => page.getByRole('list', { name: 'Pictures to send' });
/** The message box's own problems, not the page's route announcer. */
const problems = (page: Page) => chips(page).locator('xpath=..').getByRole('alert');
const sendButton = (page: Page) => page.getByRole('button', { name: 'Send message' });

/** The next message sent: its request, once the browser makes it. */
const nextMessage = (page: Page): Promise<Request> =>
  page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/messages'),
  );

/** A see-through banner, kept as PNG, and a large opaque photo, shrunk and saved as JPEG. */
const BANNER = pictureFile('banner.png', png(300, 7, 128));
const PHOTO = pictureFile('photo.png', png(2_000, 1_000));

/** Every picture shown in the conversation has loaded: its pixels, not a broken image. */
async function expectLoaded(page: Page, name: string) {
  const picture = page.getByRole('list', { name: 'Pictures sent' }).getByRole('img', { name });
  await expect(picture).toBeVisible();
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);
}

test.describe('pictures in a message', () => {
  test('sends pictures with a new chat’s first message, shows them, and resends them on edit', async ({
    memberPage: page,
  }) => {
    await page.goto('/chat');
    await expect(page.getByRole('button', { name: 'Attach files' })).toBeEnabled();
    await picker(page).setInputFiles([BANNER, PHOTO]);
    await expect(chips(page).getByRole('img')).toHaveCount(2);
    await expect(composer(page)).toHaveAttribute('placeholder', 'Ask about the pictures');
    // Each is attached before the message can be sent.
    await expect(chips(page).getByRole('progressbar')).toHaveCount(0);

    const sent = nextMessage(page);
    await composer(page).fill('What is in these pictures?');
    await sendButton(page).click();
    const body = (await sent).postDataJSON() as { attachments?: string[] };
    expect(body.attachments).toHaveLength(2);

    const seen = 'I can see 2 pictures: a PNG of 300×7 pixels, a JPEG of 1280×640 pixels.';
    await expect(page.getByText(seen)).toBeVisible();
    await expect(chips(page)).toHaveCount(0);
    await expect(composer(page)).toHaveAttribute('placeholder', 'Ask anything');
    await expectLoaded(page, 'Picture 1 of 2');
    await expectLoaded(page, 'Picture 2 of 2');

    // Saved with the message: after a reload they come from Storage (or this browser's copy).
    await page.reload();
    await expect(page.getByText(seen)).toBeVisible();
    await expectLoaded(page, 'Picture 1 of 2');
    await expectLoaded(page, 'Picture 2 of 2');

    // At full size.
    await page.getByRole('button', { name: 'Open picture 2 of 2' }).click();
    const viewer = page.getByRole('dialog', { name: 'Picture 2 of 2' });
    await expect(viewer.getByRole('img', { name: 'Picture 2 of 2' })).toHaveAttribute(
      'width',
      '1280',
    );
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);

    // A follow-up without pictures: the model still sees the conversation's.
    await composer(page).fill('And the colours?');
    await composer(page).press('Enter');
    await expect(page.getByText(seen)).toHaveCount(2);

    // An edit sends the message's pictures again.
    const message = page.getByText('What is in these pictures?', { exact: true });
    await message.hover();
    await page.getByRole('button', { name: 'Edit message' }).first().click();
    const edit = page.getByRole('textbox', { name: 'Edit your message' });
    await expect(page.getByText('Its 2 pictures are sent again.')).toBeVisible();
    const resent = nextMessage(page);
    await edit.fill('Describe these pictures.');
    await edit.press('Enter');
    expect(((await resent).postDataJSON() as { attachments?: string[] }).attachments).toEqual(
      body.attachments,
    );
    await expect(page.getByText('Describe these pictures.', { exact: true })).toBeVisible();
    await expect(page.getByText(seen)).toBeVisible();
    await expect(page.getByRole('group', { name: 'Message 2 of 2' })).toBeVisible();
  });

  test('takes a picture away, and says why one can’t be attached', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await expect(page.getByRole('button', { name: 'Attach files' })).toBeEnabled();

    // Not a picture at all, whatever its name says: the browser can't read it.
    await picker(page).setInputFiles([
      pictureFile('broken.png', Buffer.from('not really a picture')),
    ]);
    await expect(problems(page)).toContainText(`broken.png: ${IMAGE_PROBLEMS.unreadable}`);
    await page.getByRole('button', { name: 'Remove broken.png' }).click();
    await expect(chips(page)).toHaveCount(0);

    // Four at most.
    await picker(page).setInputFiles(
      ['1', '2', '3', '4', '5'].map((n) => pictureFile(`p${n}.png`, png(20, 20))),
    );
    await expect(problems(page)).toContainText(`p5.png: ${IMAGE_PROBLEMS.too_many}`);
    await expect(chips(page).getByRole('progressbar')).toHaveCount(0);

    // Taking one away deletes it on the server.
    const deleted = page.waitForRequest(
      (request) =>
        request.method() === 'DELETE' && new URL(request.url()).pathname.includes('/attachments/'),
    );
    await page.getByRole('button', { name: 'Remove p1.png' }).click();
    await deleted;
    await page.getByRole('button', { name: 'Remove p5.png' }).click();
    await expect(chips(page).getByRole('img')).toHaveCount(3);

    const sent = nextMessage(page);
    await composer(page).fill('Three squares?');
    await composer(page).press('Enter');
    expect(((await sent).postDataJSON() as { attachments?: string[] }).attachments).toHaveLength(3);
    await expect(
      page.getByText(
        'I can see 3 pictures: a JPEG of 20×20 pixels, a JPEG of 20×20 pixels, ' +
          'a JPEG of 20×20 pixels.',
      ),
    ).toBeVisible();
  });
});
