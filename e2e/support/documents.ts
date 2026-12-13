import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect } from '../fixtures';

/** The fixture corpus of the evaluation (packages/eval/scripts/document-fixtures.ts). */
export const CORPUS = path.resolve(import.meta.dirname, '../../packages/eval/datasets/documents');

/** A document's title: its file's name, without the extension. */
export const titleOf = (file: string) => path.basename(file).replace(/\.[^.]+$/, '');

/** A document's row on the Knowledge page. */
export const documentRow = (page: Page, title: string) =>
  page
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: `${title}: show its passages` }) });

/**
 * Adds files of the corpus on the Knowledge page, as a person would: the browser reads them and
 * the API indexes them into the local stack. Waits until each is ready.
 */
export async function addFiles(page: Page, ...files: string[]): Promise<void> {
  await page.goto('/knowledge');
  await expect(page.getByRole('heading', { name: 'Knowledge', level: 1 })).toBeVisible();
  await page
    .locator('input[type="file"]')
    .setInputFiles(files.map((file) => path.join(CORPUS, file)));
  for (const file of files) {
    await expect(documentRow(page, titleOf(file)).getByText('Ready', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
  }
}

/** Opens a new chat, turns Docs on for all documents, asks, and waits for the answer. */
export async function askDocuments(page: Page, text: string): Promise<void> {
  await page.goto('/chat');
  await page.getByRole('button', { name: 'Docs: off' }).click();
  await page.getByRole('menuitemradio', { name: 'All documents' }).click();
  await expect(page.getByRole('button', { name: 'Docs: all documents' })).toBeVisible();
  const composer = page.getByRole('textbox', { name: 'Message NEXUS' });
  await composer.fill(text);
  await composer.press('Enter');
  await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(1, {
    timeout: 20_000,
  });
}
