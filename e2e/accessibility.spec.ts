import type { Locator, Page } from '@playwright/test';
import { expect, signInAs, test } from './fixtures';
import { focusRingContrast, seriousViolations, useTheme } from './support/accessibility';
import { addFiles, askDocuments } from './support/documents';
import { pictureFile, png } from './support/pictures';

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });

for (const theme of ['dark', 'light'] as const) {
  test(`overview has no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await page.goto('/');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    await expect(page.getByRole('banner').getByRole('status')).toContainText('Operational');

    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`sign-in page has no serious accessibility violations (${theme})`, async ({ page }) => {
    await useTheme(page, theme);
    // Show both provider buttons, as a configured project would.
    await page.route('**/auth/v1/settings', (route) =>
      route.fulfill({ json: { external: { github: true, google: true } } }),
    );
    await page.goto('/sign-in');
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible();

    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`onboarding has no serious accessibility violations (${theme})`, async ({
    page,
    newcomer,
    baseURL,
  }) => {
    await useTheme(page, theme);
    await signInAs(page, newcomer, new URL(baseURL ?? '').origin);
    await page.goto('/onboarding');
    await expect(page.getByRole('checkbox', { name: 'I am 18 or older.' })).toBeVisible();

    // Cloudflare's widget is a third-party iframe; our own markup is what is checked here.
    expect(await seriousViolations(page, ['iframe[src*="challenges.cloudflare.com"]'])).toEqual([]);
  });

  test(`the Knowledge page and the viewer have no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    // A ready document, and one with a passage that reads like instructions.
    await addFiles(page, 'handbook.pdf', 'injection/supplier-notes.md');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole('button', { name: 'handbook: show its passages' }).click();
    const viewer = page.getByRole('dialog', { name: 'handbook' });
    await expect(viewer.getByText('Page 1 of 3')).toBeVisible();
    await viewer.getByRole('button', { name: 'Passages' }).click();
    await expect(viewer.getByText('Passage 1')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();

    // A document's menu, open: the page behind stays usable.
    await page.getByRole('button', { name: 'Actions for handbook' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`an answer with citations has no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await addFiles(page, 'handbook.pdf');
    await askDocuments(page, 'When is the workshop open on weekdays?');
    await page.getByRole('button', { name: 'Source 1: handbook, page 2' }).first().click();
    await expect(page.getByText('Checked against the passage')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');

    // The menu of reasons for a bad answer, open.
    await page.getByRole('button', { name: 'Bad answer' }).last().click();
    await expect(page.getByRole('menu')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`a task's steps and an approval card have no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await page.goto('/chat');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    const composer = page.getByRole('textbox', { name: 'Message NEXUS' });
    // The offline model calls the tool its marker names (e2e/tasks.spec.ts).
    await composer.fill('What is 12*34? [[tool:calculator {"expression":"12*34"}]]');
    await composer.press('Enter');
    // A task takes several steps: give it the time tasks.spec.ts gives, under a full run's load.
    await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(1, {
      timeout: 20_000,
    });
    await page.locator('summary').getByText('Calculated · checked the answer').click();
    await page.getByText('Calculator', { exact: true }).click();
    await expect(page.getByLabel('Result').first()).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await composer.fill(
      'Remember that I like green tea. [[tool:save_memory {"content":"Likes green tea"}]]',
    );
    await composer.press('Enter');
    const card = page.getByRole('region', { name: 'Approve this?' });
    await expect(card).toBeVisible();
    // The card shows before its answer ends, its buttons off; they fade in once it has. Measured
    // before that, a fade could start after the wait for transitions (2026-12-15, one run).
    await expect(card.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

// Phase 8's screens, against the offline stand-ins (see e2e/web.spec.ts, pictures.spec.ts and
// code.spec.ts for what each does; recording is checked in voice.spec.ts).
for (const theme of ['dark', 'light'] as const) {
  test(`the Web menu and a research answer have no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await page.goto('/chat');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    await page.getByRole('button', { name: /^Web: / }).click();
    await expect(page.getByRole('menuitemradio', { name: /^Research/ })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole('menuitemradio', { name: /^Research/ }).click();
    await composer(page).fill('How do tides and the Moon work?');
    await composer(page).press('Enter');
    await expect(page.getByText(/^From the research: /)).toBeVisible({ timeout: 20_000 });
    await page
      .locator('summary')
      .getByText('Planned · searched the web (2) · read a web page (2)')
      .click();
    await expect(page.getByText('Planned 2 searches')).toBeVisible();
    await page
      .getByRole('list', { name: 'Sources' })
      .getByRole('button', { name: 'Source 1: Tides' })
      .click();
    await expect(page.getByRole('dialog').getByText('example.org', { exact: true })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`pictures in a message have no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await page.goto('/chat');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    await expect(page.getByRole('button', { name: 'Attach files' })).toBeEnabled();
    await page
      .locator('input[type="file"]')
      .setInputFiles([
        pictureFile('banner.png', png(300, 7, 128)),
        pictureFile('photo.png', png(400, 200)),
      ]);
    const chips = page.getByRole('list', { name: 'Pictures to send' });
    await expect(chips.getByRole('img')).toHaveCount(2);
    // Uploads take longer while many tests run at once, as in the full run.
    await expect(chips.getByRole('progressbar')).toHaveCount(0, { timeout: 20_000 });
    expect(await seriousViolations(page)).toEqual([]);

    await composer(page).fill('What is in these pictures?');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText(/^I can see 2 pictures/)).toBeVisible({ timeout: 20_000 });
    await expect(
      page
        .getByRole('list', { name: 'Pictures sent' })
        .getByRole('img', { name: 'Picture 2 of 2' }),
    ).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole('button', { name: 'Open picture 2 of 2' }).click();
    await expect(page.getByRole('dialog', { name: 'Picture 2 of 2' })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`running code has no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await page.goto('/chat');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    await composer(page).fill('[[code]] Show me some code');
    await composer(page).press('Enter');
    // The answer's third block is JavaScript that writes to its error stream too.
    const js = page.locator('.markdown .code-block').nth(2);
    await expect(js.getByRole('button', { name: 'Run this JavaScript' })).toBeVisible({
      timeout: 20_000,
    });
    await js.getByRole('button', { name: 'Run this JavaScript' }).click();
    const consent = page.getByRole('alertdialog', { name: 'Run code in your browser?' });
    await expect(consent).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await consent.getByRole('button', { name: 'Run code' }).click();
    await expect(js.locator('.code-run-status').getByRole('status')).toHaveText(/^Ran in /, {
      timeout: 60_000,
    });
    await expect(js.getByLabel('Output').locator('.code-run-stderr')).toHaveText('no files\n');
    expect(await seriousViolations(page)).toEqual([]);
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`focus rings stand out from what is behind them (${theme})`, async ({
    memberPage: page,
    isMobile,
  }) => {
    test.skip(isMobile, 'The same controls; the keyboard is what matters');
    await useTheme(page, theme);
    await page.goto('/settings');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
    await expect(page.getByRole('textbox', { name: 'Name' })).toBeVisible();
    // One of each kind of control, in the page and in the sidebar.
    const controls = {
      'a text box': page.getByRole('textbox', { name: 'Name' }),
      'a list': page.getByRole('combobox', { name: 'Time zone' }),
      'a choice': page.getByRole('radio', { name: /^Balanced/u }),
      'a switch': page.getByRole('switch', { name: 'Start new chats with Web on' }),
      'a button': page.getByRole('button', { name: 'Download' }),
      'a main button': page.getByRole('link', { name: /^New chat/u }),
      'a link': page.getByRole('link', { name: 'Knowledge', exact: true }),
      'a search box': page.getByRole('searchbox', { name: 'Search chats' }),
    };
    const contrast: Record<string, number | null> = {};
    // A radio button's ring goes round its card.
    const ringOn = (control: Locator) =>
      control === controls['a choice'] ? control.locator('xpath=ancestor::label[1]') : control;
    for (const [kind, control] of Object.entries(controls)) {
      const ratio = await focusRingContrast(control, ringOn(control));
      contrast[kind] = ratio === null ? null : Math.round(ratio * 10) / 10;
    }
    for (const [kind, ratio] of Object.entries(contrast)) {
      expect(ratio, `${kind}'s focus ring (${JSON.stringify(contrast)})`).toBeGreaterThanOrEqual(3);
    }
  });
}

for (const path of ['/terms', '/privacy']) {
  test(`${path} has no serious accessibility violations`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test('404 page has no serious accessibility violations', async ({ page, consoleGuard }) => {
  consoleGuard.allow(/status of 404 .*\/missing-page\)$/);
  await page.goto('/missing-page');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});
