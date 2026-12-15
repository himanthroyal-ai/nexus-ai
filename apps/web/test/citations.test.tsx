// @vitest-environment happy-dom
import type { Check, Citation } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from '@/components/chat/markdown';
import { SourceList } from '@/components/chat/sources';
import { TooltipProvider } from '@/components/ui/tooltip';
import { deletedSource, sourceName, verifiedText, webSite } from '@/lib/chat/citations';

afterEach(() => {
  cleanup();
});

const HANDBOOK = '00000000-0000-4000-8000-000000000001';
const FEES: Citation = {
  n: 1,
  sourceType: 'chunk',
  title: 'handbook',
  documentId: HANDBOOK,
  page: 1,
  passage: 0,
  snippet: 'Full membership costs 1,200 rupees a month.',
  verified: true,
};
const HOURS: Citation = {
  n: 2,
  sourceType: 'chunk',
  title: 'handbook',
  documentId: HANDBOOK,
  page: 2,
  passage: 1,
  snippet: 'The workshop is open from 9:00 to 21:00 on weekdays.',
  verified: false,
};
const DELETED: Citation = { n: 3, sourceType: 'chunk', title: '', snippet: '' };
const MOON: Citation = {
  n: 4,
  sourceType: 'web',
  title: 'Moon',
  url: 'https://en.wikipedia.org/wiki/Moon',
  snippet: 'The Moon is Earth’s only natural satellite.',
  verified: true,
};

function show(text: string, citations: readonly Citation[], onOpen = vi.fn()) {
  const view = render(
    <TooltipProvider>
      <Markdown text={text} citations={citations} onOpenSource={onOpen} />
    </TooltipProvider>,
  );
  return { container: view.container, onOpen };
}

const marks = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('button')).map((button) => button.textContent);

describe('citation marks', () => {
  it('turn the answer’s [n] into source chips', () => {
    const { container } = show('Fees are 1,200 rupees[1]. It opens at 9:00[2][1].', [FEES, HOURS]);
    expect(marks(container)).toEqual(['1', '2', '1']);
    expect(screen.getAllByRole('button', { name: 'Source 1: handbook, page 1' })).toHaveLength(2);
    expect(container.textContent).toBe('Fees are 1,200 rupees1. It opens at 9:0021.');
  });

  it('leave other brackets, code and links alone', () => {
    const { container } = show(
      [
        'Item [7] and `xs[1]` and [the docs[1]](https://example.com).',
        '',
        '```',
        'a[1]',
        '```',
      ].join('\n'),
      [FEES],
    );
    expect(marks(container).filter((text) => text === '1')).toEqual([]);
    expect(container.textContent).toContain('Item [7]');
    expect(container.querySelector('code')?.textContent).toBe('xs[1]');
    expect(container.querySelector('a')?.textContent).toBe('the docs[1]');
  });

  it('stay plain text in an answer without citations', () => {
    const { container } = show('See [1].', []);
    expect(container.querySelector('button')).toBeNull();
    expect(container.textContent).toBe('See [1].');
  });

  it('preview the passage, and open the document at it', async () => {
    const { onOpen } = show('Fees are 1,200 rupees[1].', [FEES]);
    fireEvent.click(screen.getByRole('button', { name: 'Source 1: handbook, page 1' }));
    const card = await screen.findByRole('dialog');
    expect(within(card).getByText('Full membership costs 1,200 rupees a month.')).toBeTruthy();
    expect(within(card).getByText('Page 1')).toBeTruthy();
    expect(within(card).getByText('Checked against the passage')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Open in the document' }));
    expect(onOpen).toHaveBeenCalledWith(FEES);
  });

  it('say when a cited document was deleted, with nothing to open', async () => {
    show('It was in an old file[3].', [DELETED]);
    fireEvent.click(screen.getByRole('button', { name: 'Source 3: A deleted document' }));
    const card = await screen.findByRole('dialog');
    expect(within(card).getByText(/no longer kept/)).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Open in the document' })).toBeNull();
  });
});

describe('SourceList', () => {
  const checks: Check[] = [
    { id: 'sources', label: '2 passages from 1 document', status: 'info' },
    { id: 'citations', label: '1 of 2 citations checked against their passages', status: 'warn' },
  ];

  it('lists the sources and what was checked', async () => {
    const onOpen = vi.fn();
    render(<SourceList citations={[FEES, HOURS, DELETED]} checks={checks} onOpen={onOpen} />);
    const sources = within(screen.getByRole('list', { name: 'Sources' })).getAllByRole('button');
    expect(sources.map((source) => source.textContent)).toEqual([
      '1 handbook, page 1',
      '2 handbook, page 2',
      '3 A deleted document',
    ]);
    // Each name holds the text shown, punctuation aside (WCAG 2.5.3, label in name).
    for (const source of sources) {
      const name = (source.getAttribute('aria-label') ?? '').replace(/:/g, '');
      expect(name).toContain(source.textContent);
    }
    expect(
      within(screen.getByRole('list', { name: 'Checks' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(checks.map((check) => check.label));

    fireEvent.click(screen.getByRole('button', { name: 'Source 2: handbook, page 2' }));
    const card = await screen.findByRole('dialog');
    expect(within(card).getByText('Couldn’t be confirmed in the passage')).toBeTruthy();
  });

  it('says a passage in another language was not checked, without a warning', async () => {
    render(<SourceList citations={[{ ...FEES, verified: null }]} checks={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Source 1: handbook, page 1' }));
    const card = await screen.findByRole('dialog');
    const note = within(card).getByText('Not checked: the passage is in another language');
    expect(note.querySelector('svg')?.getAttribute('class')).not.toMatch(/text-(warning|success)/);
    expect(note.querySelector('svg')?.getAttribute('class')).toContain('lucide-languages');
  });

  it('shows nothing for an answer without sources or checks', () => {
    const { container } = render(<SourceList citations={[]} checks={[]} />);
    expect(container.textContent).toBe('');
  });
});

describe('citation labels', () => {
  it('name a source by its title and page', () => {
    expect(sourceName(FEES)).toBe('handbook, page 1');
    expect(sourceName({ ...FEES, page: undefined })).toBe('handbook');
    expect(sourceName(DELETED)).toBe('A deleted document');
    expect(deletedSource(FEES)).toBe(false);
    expect(deletedSource(DELETED)).toBe(true);
    expect(verifiedText({ ...FEES, verified: undefined })).toBeNull();
  });
});

describe('a web page cited', () => {
  it('shows its site and the words used, and opens the page in a new tab', async () => {
    const onOpen = vi.fn();
    render(<SourceList citations={[MOON]} checks={[]} onOpen={onOpen} />);

    fireEvent.click(screen.getByRole('button', { name: 'Source 4: Moon' }));

    const card = await screen.findByRole('dialog');
    expect(within(card).getByText('en.wikipedia.org')).toBeTruthy();
    expect(within(card).getByText('The Moon is Earth’s only natural satellite.')).toBeTruthy();
    expect(within(card).getByText('Checked against what was read of the page')).toBeTruthy();
    const link = within(card).getByRole('link', { name: /en\.wikipedia\.org\/wiki\/Moon/ });
    expect(link.getAttribute('href')).toBe(MOON.url);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')?.split(' ')).toEqual(
      expect.arrayContaining(['noopener', 'noreferrer']),
    );
    expect(link.textContent).toContain('(opens in a new tab)');
    // A web page has no place in the document viewer.
    expect(within(card).queryByRole('button', { name: 'Open in the document' })).toBeNull();
  });

  it('is named by its site when it has no title', () => {
    expect(sourceName(MOON)).toBe('Moon');
    expect(sourceName({ ...MOON, title: '' })).toBe('en.wikipedia.org');
    expect(webSite({ ...MOON, url: 'https://www.example.org/a' })).toBe('example.org');
    expect(webSite(FEES)).toBe('');
    expect(verifiedText({ ...MOON, verified: false })).toBe(
      'Couldn’t be confirmed in what was read of the page',
    );
    expect(verifiedText({ ...MOON, verified: null })).toBe(
      'Not checked: the page is in another language',
    );
  });
});
