import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';

/*
 * Running code in the browser (Phase 8), end to end against the local stack: the offline model's
 * `[[code]]` answer holds Python and JavaScript blocks, which run in the sandbox frame with the
 * real Pyodide and QuickJS (lib/sandbox). Python's first run loads about 13 MB from the site.
 */

const expect = baseExpect.configure({ timeout: 60_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });
/** The answer's code blocks, in order: see CODE_ANSWER in the API's scripted model. */
const block = (page: Page, n: number) => page.locator('.markdown .code-block').nth(n);
const status = (code: Locator) => code.locator('.code-run-status').getByRole('status');
const output = (code: Locator) => code.getByLabel('Output');
const CSV = 'item,amount\ntea,12.50\ncoffee,30.00\ncake,17.50\n';

/** An answer with code; `agreed` skips the first run's question (as if asked before). */
async function askForCode(page: Page, { agreed = true }: { agreed?: boolean } = {}) {
  if (agreed) {
    await page.addInitScript(() => {
      // Not in the sandbox frame, which has no storage.
      if (self.origin !== 'null') localStorage.setItem('nexus.sandbox.consent', '1');
    });
  }
  await page.goto('/chat');
  await composer(page).fill('[[code]] Show me some code');
  await composer(page).press('Enter');
  await expect(block(page, 6)).toBeVisible();
}

async function run(code: Locator, name = 'Run this Python') {
  await code.getByRole('button', { name }).click();
}

test.describe('running code in the browser', () => {
  // Each browser loads Python's 13 MB from the one local server; with a dozen at once that took
  // over 30 s. The test's time covers its waits, which allow 60 s each.
  test.describe.configure({ timeout: 120_000 });
  test('asks first, then runs Python and JavaScript in the sandbox', async ({
    memberPage: page,
  }) => {
    const sandboxRequests: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/sandbox/')) sandboxRequests.push(pathname);
    });
    await askForCode(page, { agreed: false });
    const first = block(page, 0);

    // Nothing is loaded or run until the person agrees.
    await first.getByRole('button', { name: 'Run this Python' }).click();
    const consent = page.getByRole('alertdialog', { name: 'Run code in your browser?' });
    await expect(consent).toContainText('can’t use the internet, your account or this page');
    await consent.getByRole('button', { name: 'Cancel' }).click();
    await expect(consent).toBeHidden();
    expect(sandboxRequests).toEqual([]);
    await expect(first.locator('.code-run')).toHaveCount(0);

    await first.getByRole('button', { name: 'Run this Python' }).click();
    await consent.getByRole('button', { name: 'Run code' }).click();
    await expect(status(first)).toHaveText(/^Ran in /);
    await expect(output(first)).toHaveText('Hello from Python\n→ 2.5');
    // The frame is an opaque origin with scripts only.
    await expect(page.locator('iframe[title="Code sandbox"]')).toHaveAttribute(
      'sandbox',
      'allow-scripts',
    );

    // JavaScript, with console.error as the error stream; asked only once on this device.
    const js = block(page, 2);
    await js.getByRole('button', { name: 'Run this JavaScript' }).click();
    await expect(consent).toBeHidden();
    await expect(status(js)).toHaveText(/^Ran in /);
    await expect(output(js)).toHaveText('Hello from JavaScript\nno files\n→ [\n  2,\n  4,\n  6\n]');
    await expect(output(js).locator('.code-run-stderr')).toHaveText('no files\n');

    await js.getByRole('button', { name: 'Clear' }).click();
    await expect(js.locator('.code-run')).toHaveCount(0);
  });

  test('gives code the CSV file it is handed', async ({ memberPage: page }) => {
    await askForCode(page);
    const csv = block(page, 1);
    await csv.locator('input[type="file"]').setInputFiles({
      name: 'sales.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(CSV),
    });
    await expect(csv.getByRole('list', { name: 'Files for the code' })).toHaveText('sales.csv');
    await run(csv);
    await expect(output(csv)).toHaveText('3 sales, 60.00 in all');

    // Without it, Python says the file isn't there, pointing at the code's own line.
    await csv.getByRole('button', { name: 'Remove sales.csv' }).click();
    await run(csv);
    await expect(status(csv)).toHaveText(/^Stopped with an error after /);
    await expect(output(csv)).toContainText('File "<code>", line 2');
    await expect(output(csv)).toContainText(
      "FileNotFoundError: [Errno 44] No such file or directory: 'sales.csv'",
    );
    await expect(output(csv)).not.toContainText('_pyodide');
  });

  test('keeps code off the network', async ({ memberPage: page }) => {
    await askForCode(page);
    const python = block(page, 3);
    await run(python);
    await expect(status(python)).toHaveText(/^Stopped with an error/);
    // Every way out is gone from the worker, even from the global's prototype…
    for (const name of [
      'fetch',
      'XMLHttpRequest',
      'WebSocket',
      'EventSource',
      'importScripts',
      'Worker',
    ]) {
      await expect(output(python)).toContainText(`${name} False`);
    }
    await expect(output(python)).toContainText('fetch on the prototype False');
    // …so the request is never made (the frame's policy would refuse it too).
    await expect(output(python)).toContainText('AttributeError: fetch');

    const js = block(page, 4);
    await run(js, 'Run this JavaScript');
    await expect(status(js)).toHaveText(/^Stopped with an error/);
    await expect(output(js)).toContainText("ReferenceError: 'fetch' is not defined");
  });

  test('gives code left running by an earlier run no way out either', async ({
    memberPage: page,
  }) => {
    await askForCode(page);
    // Python leaves a timer behind that would keep fetch if it ever came back…
    const watcher = block(page, 6);
    await run(watcher);
    await expect(output(watcher)).toHaveText('watching');
    // …while JavaScript's runtime loads, the first time it runs, after Python's…
    const js = block(page, 2);
    await run(js, 'Run this JavaScript');
    await expect(status(js)).toHaveText(/^Ran in /);
    // …and it never does.
    const probe = block(page, 3);
    await run(probe);
    await expect(status(probe)).toHaveText(/^Stopped with an error/);
    await expect(output(probe)).toContainText('caught by an earlier run False');
    await expect(output(probe)).toContainText('fetch False');
  });

  test('stops code that never ends, and runs again after', async ({ memberPage: page }) => {
    await askForCode(page);
    const forever = block(page, 5);
    await run(forever);
    await expect(status(forever)).toHaveText('Running…');
    await forever.getByRole('button', { name: 'Stop the code' }).click();
    await expect(status(forever)).toHaveText('Stopped.');

    const first = block(page, 0);
    await run(first);
    await expect(output(first)).toHaveText('Hello from Python\n→ 2.5');
  });

  test('tries loading Python again after its download fails', async ({
    memberPage: page,
    consoleGuard,
  }) => {
    // The connection drops once, mid-way through Python's first download.
    let dropped = 0;
    await page.route('**/sandbox/pyodide-*/python_stdlib.zip', async (route) => {
      if (dropped === 0) {
        dropped += 1;
        await route.abort('connectionreset');
      } else {
        await route.continue();
      }
    });
    // The dropped download, and what Pyodide's own files log about it.
    consoleGuard.allow(/python_stdlib\.zip/);
    consoleGuard.allow(/^Uncaught: Failed to fetch$/);
    consoleGuard.allow(/\/sandbox\/pyodide-[^/]+\/pyodide(\.asm)?\.mjs\)$/);
    await askForCode(page);
    const first = block(page, 0);
    await run(first);
    await expect(status(first)).toHaveText(/^Couldn’t run the code: /);
    expect(dropped).toBe(1);

    // Run again: the worker loads Python afresh instead of failing the same way.
    await run(first);
    await expect(output(first)).toHaveText('Hello from Python\n→ 2.5');
  });

  test('serves the sandbox with its own strict policy', async ({ request }) => {
    const response = await request.get('/sandbox/index.html');
    expect(response.status()).toBe(200);
    const headers = response.headers();
    expect(headers['content-security-policy']).toBe(
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; " +
        "connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    );
    expect(headers['x-frame-options']).toBeUndefined();
    // The runtimes are fetched by an opaque origin, so they allow any; Pyodide's never change.
    const runner = (await request.get('/sandbox/runner.mjs')).headers();
    expect(runner['access-control-allow-origin']).toBe('*');
    expect(runner['cross-origin-resource-policy']).toBe('cross-origin');
    const { version } = JSON.parse(
      readFileSync('apps/web/node_modules/pyodide/package.json', 'utf8'),
    ) as { version: string };
    const wasm = await request.get(`/sandbox/pyodide-${version}/pyodide.asm.wasm`);
    expect(wasm.status()).toBe(200);
    expect(wasm.headers()['content-type']).toBe('application/wasm');
    expect(wasm.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
    // And the chat page may frame only its own site's pages.
    const chat = await (await request.get('/chat')).text();
    expect(chat).toMatch(/frame-src 'self' https:\/\/challenges\.cloudflare\.com/);
  });
});
