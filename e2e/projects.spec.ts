import type { APIRequestContext, Locator, Page } from '@playwright/test';
import {
  ConversationPageSchema,
  ConversationSchema,
  ProjectListSchema,
  ProjectSchema,
  TERMS_VERSION,
} from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';
import {
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  type TestUser,
} from './support/supabase';

/*
 * Projects (Phase 9), against the offline models (`pnpm preview`): the switcher above the
 * chats, new chats made in the chosen project, moving a chat, renaming and deleting a project.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

/** The sidebar: the drawer on a phone, opened first. */
async function sidebar(page: Page, isMobile: boolean): Promise<Locator> {
  if (!isMobile) return page.getByRole('complementary', { name: 'Sidebar' });
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  if (!(await drawer.isVisible())) {
    await page.getByRole('button', { name: 'Open navigation' }).click();
  }
  return drawer;
}

const switcher = (within: Locator) => within.getByRole('button', { name: /^Project: / });
const chats = (within: Locator) => within.getByRole('region', { name: 'Chats' }).getByRole('link');

/** Opens the switcher's menu, once the last one has finished closing. */
async function openSwitcher(page: Page, within: Locator) {
  await expect(page.getByRole('menu')).toHaveCount(0);
  await switcher(within).click();
  await expect(page.getByRole('menu')).toBeVisible();
}

async function choose(page: Page, within: Locator, place: string) {
  await openSwitcher(page, within);
  await page.getByRole('menuitemradio', { name: place }).click();
  await expect(switcher(within)).toHaveAccessibleName(`Project: ${place}`);
}

/** A chat made through the API, in a project or in Personal. */
async function chat(request: APIRequestContext, user: TestUser, title: string, projectId?: string) {
  const response = await request.post('/api/v1/conversations', {
    headers: { authorization: user.bearer },
    data: projectId === undefined ? { title } : { title, projectId },
  });
  expect(response.status()).toBe(201);
  return ConversationSchema.parse(await response.json());
}

async function project(request: APIRequestContext, user: TestUser, name: string) {
  const response = await request.post('/api/v1/projects', {
    headers: { authorization: user.bearer },
    data: { name },
  });
  expect(response.status()).toBe(201);
  return ProjectSchema.parse(await response.json());
}

test.describe('projects', () => {
  test('a new project is chosen, and a new chat goes into it', async ({
    memberPage: page,
    member,
    request,
    isMobile,
  }) => {
    await chat(request, member, 'Holiday plans');
    await page.goto('/chat');
    let bar = await sidebar(page, isMobile);
    await expect(switcher(bar)).toHaveAccessibleName('Project: Personal');
    await expect(chats(bar)).toHaveText(['Holiday plans']);

    await openSwitcher(page, bar);
    await page.getByRole('menuitem', { name: 'New project…' }).click();
    const dialog = page.getByRole('dialog', { name: 'New project' });
    // A name of nothing but spaces is refused there and then.
    await dialog.getByRole('textbox', { name: 'Name' }).fill('   ');
    await dialog.getByRole('button', { name: 'Create project' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Give the project a name.');
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Garden');
    await dialog.getByRole('button', { name: 'Create project' }).click();
    await expect(dialog).toBeHidden();
    await expect(switcher(bar)).toHaveAccessibleName('Project: Garden');
    await expect(bar.getByText('No chats yet. Start one with New chat.')).toBeVisible();

    // A new chat, made while Garden is chosen, is in Garden.
    if (isMobile) await page.keyboard.press('Escape');
    const composer = page.getByRole('textbox', { name: 'Message NEXUS' });
    await composer.fill('Which tomatoes grow best in pots?');
    await composer.press('Enter');
    await expect(page).toHaveURL(/\/chat\?id=/u);
    await expect(page.getByRole('button', { name: 'Write a new answer' })).toBeVisible();
    bar = await sidebar(page, isMobile);
    await expect(chats(bar)).toHaveCount(1);

    const listed = await request.get('/api/v1/projects', {
      headers: { authorization: member.bearer },
    });
    const [garden] = ProjectListSchema.parse(await listed.json()).projects;
    expect(garden).toMatchObject({ name: 'Garden', chatCount: 1 });
    const inGarden = await request.get(`/api/v1/conversations?project=${garden?.id ?? ''}`, {
      headers: { authorization: member.bearer },
    });
    expect(ConversationPageSchema.parse(await inGarden.json()).items).toHaveLength(1);

    // Personal still has only its own chat, and the choice is remembered on a reload.
    await choose(page, bar, 'Personal');
    await expect(chats(bar)).toHaveText(['Holiday plans']);
    await choose(page, bar, 'Garden');
    await page.reload();
    bar = await sidebar(page, isMobile);
    await expect(switcher(bar)).toHaveAccessibleName('Project: Garden');
    await expect(chats(bar)).toHaveCount(1);
  });

  test('moves a chat into a project and back to Personal', async ({
    memberPage: page,
    member,
    request,
    isMobile,
  }) => {
    await project(request, member, 'Taxes');
    await chat(request, member, 'Receipts for 2026');
    await page.goto('/chat');
    let bar = await sidebar(page, isMobile);
    await expect(chats(bar)).toHaveText(['Receipts for 2026']);

    await bar.getByRole('button', { name: 'Options for Receipts for 2026' }).click();
    await page.getByRole('menuitem', { name: 'Move to project…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Move “Receipts for 2026”' });
    // Personal, where it is now, isn't offered.
    await expect(dialog.getByRole('radio')).toHaveCount(1);
    await expect(dialog.getByRole('radio', { name: 'Taxes' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Move' }).click();
    await expect(dialog).toBeHidden();
    bar = await sidebar(page, isMobile);
    await expect(bar.getByRole('status').filter({ hasText: 'Moved' })).toHaveText(
      'Moved “Receipts for 2026” to Taxes.',
    );
    await expect(chats(bar)).toHaveCount(0);

    await choose(page, bar, 'Taxes');
    await expect(chats(bar)).toHaveText(['Receipts for 2026']);
    await bar.getByRole('button', { name: 'Options for Receipts for 2026' }).click();
    await page.getByRole('menuitem', { name: 'Move to project…' }).click();
    await page.getByRole('radio', { name: 'Personal' }).check();
    await page.getByRole('button', { name: 'Move' }).click();
    await expect(chats(bar)).toHaveCount(0);
    await choose(page, bar, 'Personal');
    await expect(chats(bar)).toHaveText(['Receipts for 2026']);
  });

  test('renames a project, and deleting it keeps its chats in Personal', async ({
    memberPage: page,
    member,
    request,
    isMobile,
  }) => {
    const garden = await project(request, member, 'Garden');
    await chat(request, member, 'Tomatoes', garden.id);
    await chat(request, member, 'Compost', garden.id);
    await page.goto('/chat');
    const bar = await sidebar(page, isMobile);
    await choose(page, bar, 'Garden');

    await openSwitcher(page, bar);
    await page.getByRole('menuitem', { name: 'Rename project…' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename project' });
    await expect(rename.getByRole('textbox', { name: 'Name' })).toHaveValue('Garden');
    await rename.getByRole('textbox', { name: 'Name' }).fill('Allotment');
    await rename.getByRole('button', { name: 'Save' }).click();
    await expect(rename).toBeHidden();
    await expect(switcher(bar)).toHaveAccessibleName('Project: Allotment');

    await openSwitcher(page, bar);
    await page.getByRole('menuitem', { name: 'Delete project…' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete “Allotment”?' });
    await expect(confirm).toContainText('Its 2 chats go back to Personal. No chat is deleted.');
    await confirm.getByRole('button', { name: 'Delete project' }).click();
    await expect(confirm).toBeHidden();
    await expect(switcher(bar)).toHaveAccessibleName('Project: Personal');
    // Both, in either order: they moved at the same moment.
    await expect(chats(bar)).toHaveCount(2);
    await expect(chats(bar).filter({ hasText: 'Tomatoes' })).toBeVisible();
    await expect(chats(bar).filter({ hasText: 'Compost' })).toBeVisible();
  });

  test('the API keeps each person to their own projects, and to 50', async ({
    member,
    request,
  }) => {
    const mine = await project(request, member, 'Mine');
    const other = await createTestUser('projects-other');
    try {
      await completeOnboarding(other, TERMS_VERSION);
      const theirs = await chat(request, other, 'Theirs');
      const headers = { authorization: other.bearer };
      // Their chat can't go into my project, nor a new one be made in it.
      const moved = await request.patch(`/api/v1/conversations/${theirs.id}`, {
        headers,
        data: { projectId: mine.id },
      });
      expect(moved.status()).toBe(404);
      const made = await request.post('/api/v1/conversations', {
        headers,
        data: { projectId: mine.id },
      });
      expect(made.status()).toBe(404);
      // Nor can they see, rename or delete it.
      const list = await request.get('/api/v1/projects', { headers });
      expect(ProjectListSchema.parse(await list.json()).projects).toEqual([]);
      const renamed = await request.patch(`/api/v1/projects/${mine.id}`, {
        headers,
        data: { name: 'Taken' },
      });
      expect(renamed.status()).toBe(404);
      const deleted = await request.delete(`/api/v1/projects/${mine.id}`, { headers });
      expect(deleted.status()).toBe(404);
    } finally {
      await deleteTestUser(other);
    }

    for (let index = 2; index <= 50; index += 1)
      await project(request, member, `P${String(index)}`);
    const one = await request.post('/api/v1/projects', {
      headers: { authorization: member.bearer },
      data: { name: 'One more' },
    });
    expect(one.status()).toBe(409);
    const listed = await request.get('/api/v1/projects', {
      headers: { authorization: member.bearer },
    });
    const { projects } = ProjectListSchema.parse(await listed.json());
    expect(projects).toHaveLength(50);
    expect(projects.find((item) => item.id === mine.id)?.name).toBe('Mine');
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`projects have no serious accessibility violations (${theme})`, async ({
      memberPage: page,
      member,
      request,
      isMobile,
    }) => {
      const garden = await project(request, member, 'Garden');
      await chat(request, member, 'Tomatoes', garden.id);
      await chat(request, member, 'Holiday plans');
      await useTheme(page, theme);
      await page.goto('/chat');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
      const bar = await sidebar(page, isMobile);
      await expect(chats(bar)).toHaveText(['Holiday plans']);

      await openSwitcher(page, bar);
      await expect(page.getByRole('menuitemradio', { name: 'Garden' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      await page.getByRole('menuitem', { name: 'New project…' }).click();
      const dialog = page.getByRole('dialog', { name: 'New project' });
      await dialog.getByRole('button', { name: 'Create project' }).click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      expect(await seriousViolations(page, [], '[role="dialog"]')).toEqual([]);
      await page.keyboard.press('Escape');

      await bar.getByRole('button', { name: 'Options for Holiday plans' }).click();
      await page.getByRole('menuitem', { name: 'Move to project…' }).click();
      await expect(page.getByRole('dialog', { name: 'Move “Holiday plans”' })).toBeVisible();
      expect(await seriousViolations(page, [], '[role="dialog"]')).toEqual([]);
      await page.keyboard.press('Escape');

      await choose(page, bar, 'Garden');
      await openSwitcher(page, bar);
      await page.getByRole('menuitem', { name: 'Delete project…' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      expect(await seriousViolations(page, [], '[role="alertdialog"]')).toEqual([]);
    });
  }
});
