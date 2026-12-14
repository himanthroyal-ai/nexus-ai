import type { Page, Request } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';

/*
 * Answers from the web, end to end (Phase 8), against the offline stand-ins of `pnpm preview`
 * (WEB_SEARCH=scripted, apps/api/src/web/scripted.ts): every search finds the same two pages on
 * example.org, and reading one serves its fixed text to the real page reader. The offline model
 * makes the calls its `[[tool:…]]` markers ask for, then answers with the first sentence of the
 * last page a tool showed, citing it. Asked to plan research, it plans two searches; given the
 * research's sources, it answers with the first sentence of each, citing it.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });
/** The Web menu's button, named for its choice: "Web: off", "Web: search", "Web: research". */
const webMenu = (page: Page) => page.getByRole('button', { name: /^Web: / });
const search = (query: string) => `[[tool:search_web {"query":"${query}"}]]`;
const read = (url: string) => `[[tool:read_web_page {"url":"${url}"}]]`;

/** The next message sent: its request, once the browser makes it. */
const nextMessage = (page: Page): Promise<Request> =>
  page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/messages'),
  );

async function ask(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

async function chooseWeb(page: Page, choice: 'Off' | 'Search' | 'Research') {
  await webMenu(page).click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${choice}`) }).click();
}

test.describe('answers from the web', () => {
  test('searches and reads with Web on, cites the page, and keeps the citation', async ({
    memberPage: page,
  }) => {
    await page.goto('/chat');
    await expect(webMenu(page)).toHaveAccessibleName('Web: off');
    await chooseWeb(page, 'Search');
    await expect(webMenu(page)).toHaveAccessibleName('Web: search');

    const sent = nextMessage(page);
    await ask(
      page,
      `How do tides work? ${search('how tides work')} ${read('https://example.org/tides')}`,
    );
    expect((await sent).postDataJSON()).toMatchObject({ web: true });

    const answer = page.getByText(/^From the web: Tides are the rise and fall of the sea/);
    await expect(answer).toBeVisible();
    await expect(
      page.locator('summary').getByText(/^Searched the web · read a web page/),
    ).toBeVisible();
    // Web stays on for the conversation's next message.
    await expect(webMenu(page)).toHaveAccessibleName('Web: search');

    // The page cited, by its title without the site's name, then its card.
    const sources = page.getByRole('list', { name: 'Sources' });
    await sources.getByRole('button', { name: 'Source 1: Tides' }).click();
    const card = page.getByRole('dialog');
    await expect(card.getByText('example.org', { exact: true })).toBeVisible();
    await expect(card.getByText('Checked against what was read of the page')).toBeVisible();
    const link = card.getByRole('link', { name: /example\.org\/tides/ });
    await expect(link).toHaveAttribute('href', 'https://example.org/tides');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(page.getByRole('list', { name: 'Checks' })).toContainText(
      '2 web pages from 1 site',
    );
    await page.keyboard.press('Escape');

    // Saved with the answer: a reload shows the same source.
    await page.reload();
    await expect(answer).toBeVisible();
    await expect(sources.getByRole('button', { name: 'Source 1: Tides' })).toBeVisible();
  });

  test('researches with Research on: plans, searches, reads, and cites each source', async ({
    memberPage: page,
  }) => {
    await page.goto('/chat');
    await chooseWeb(page, 'Research');
    await expect(webMenu(page)).toHaveAccessibleName('Web: research');
    await expect(webMenu(page)).toHaveText('Research');

    const sent = nextMessage(page);
    await ask(page, 'How do tides and the Moon work?');
    const body: unknown = (await sent).postDataJSON();
    expect(body).toMatchObject({ research: true });
    expect(body).not.toHaveProperty('web');

    // The answer comes from the pages read, each cited; the plan was for the app.
    const answer = page.getByText(
      /^From the research: Tides are the rise and fall of the sea, caused mostly by the pull of the Moon/,
    );
    await expect(answer).toBeVisible();
    await expect(answer).not.toContainText('searches');
    // The timeline shows what the research did, the plan first.
    const timeline = page
      .locator('summary')
      .getByText('Planned · searched the web (2) · read a web page (2)');
    await expect(timeline).toBeVisible();
    await timeline.click();
    await expect(page.getByText('Planned 2 searches')).toBeVisible();
    const sources = page.getByRole('list', { name: 'Sources' });
    await expect(sources.getByRole('button', { name: 'Source 1: Tides' })).toBeVisible();
    await expect(sources.getByRole('button', { name: 'Source 2: The Moon' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Checks' })).toContainText(
      'Researched the web: 2 searches, 2 pages read',
    );
    // Research stays on for the conversation's next message.
    await expect(webMenu(page)).toHaveAccessibleName('Web: research');

    // Saved with the answer: a reload shows the same sources and steps.
    await page.reload();
    await expect(answer).toBeVisible();
    await expect(sources.getByRole('button', { name: 'Source 2: The Moon' })).toBeVisible();
  });

  test('offers no web search with Web off', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await expect(webMenu(page)).toHaveAccessibleName('Web: off');

    const sent = nextMessage(page);
    await ask(page, `How do tides work? ${search('how tides work')}`);
    const body: unknown = (await sent).postDataJSON();
    expect(body).not.toHaveProperty('web');
    expect(body).not.toHaveProperty('research');

    await expect(page.getByText(/^You said: “How do tides work\?”/)).toBeVisible();
    await expect(page.getByText(/^From the web:/)).toHaveCount(0);
  });
});
