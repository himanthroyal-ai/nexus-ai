// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocsControls, useDocsChoice } from '@/components/chat/docs-controls';
import { webRequest, WebMenu, type WebChoice } from '@/components/chat/web-menu';
import { DocumentsProvider } from '@/components/documents/documents-provider';
import type * as DocumentsApiModule from '@/lib/documents/api';

const api = vi.hoisted(() => ({ listDocuments: vi.fn(), listKnowledgeBases: vi.fn() }));
vi.mock('@/lib/documents/api', async (importOriginal) => ({
  ...(await importOriginal<typeof DocumentsApiModule>()),
  ...api,
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function Harness({ initial }: { readonly initial: WebChoice }) {
  const [choice, setChoice] = useState(initial);
  return (
    <>
      <WebMenu choice={choice} onChange={setChoice} />
      <output data-testid="web">{choice}</output>
    </>
  );
}

/** The bottom row of the message box, as the chat screen lays it out. */
function Controls() {
  const docs = useDocsChoice(null);
  return <DocsControls docs={docs} beside={<WebMenu choice="off" onChange={() => undefined} />} />;
}

async function openMenu(name: string) {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
  return screen.findByRole('menu');
}

const checked = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitemradio')
    .filter((item) => item.getAttribute('aria-checked') === 'true')
    .map((item) => item.textContent);

describe('Web in the message box', () => {
  it('chooses research, and says so', async () => {
    render(<Harness initial="off" />);
    expect(screen.getByRole('button', { name: 'Web: off' }).textContent).toBe('Web');

    const menu = await openMenu('Web: off');
    expect(checked(menu)).toEqual(['OffAnswer without the web']);
    expect(menu.textContent).toContain('Each search counts against your daily share');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /^Research/ }));

    expect(screen.getByTestId('web').textContent).toBe('research');
    expect(screen.getByRole('button', { name: 'Web: research' }).textContent).toBe('Research');
  });

  it('starts as the conversation had it, and goes back to search', async () => {
    render(<Harness initial="research" />);

    const menu = await openMenu('Web: research');
    expect(checked(menu)).toEqual([expect.stringMatching(/^Research/) as unknown]);
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /^Search/ }));

    expect(screen.getByTestId('web').textContent).toBe('search');
    expect(screen.getByRole('button', { name: 'Web: search' }).textContent).toBe('Web');
  });

  it('can’t be opened while it is disabled', () => {
    render(<WebMenu choice="off" onChange={() => undefined} disabled />);
    const trigger = screen.getByRole('button', { name: 'Web: off' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('sits between the attach button and the Docs menu', () => {
    api.listDocuments.mockReturnValue(new Promise(() => undefined));
    api.listKnowledgeBases.mockReturnValue(new Promise(() => undefined));
    render(
      <DocumentsProvider>
        <Controls />
      </DocumentsProvider>,
    );
    expect(
      screen
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual(['Attach a document', 'Web: off', 'Docs: off']);
  });

  it('asks the server for search or research, and for nothing with Web off', () => {
    expect(webRequest('off')).toEqual({});
    expect(webRequest('search')).toEqual({ web: true });
    expect(webRequest('research')).toEqual({ research: true });
  });
});
