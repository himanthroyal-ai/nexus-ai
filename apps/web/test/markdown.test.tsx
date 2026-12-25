// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from '@/components/chat/markdown';
import { TooltipProvider } from '@/components/ui/tooltip';

afterEach(() => {
  cleanup();
});

function show(text: string, streaming = false): HTMLElement {
  return render(
    <TooltipProvider>
      <Markdown text={text} streaming={streaming} />
    </TooltipProvider>,
  ).container;
}

describe('Markdown', () => {
  it('shows HTML in an answer as text, never as elements', () => {
    const page = show(
      [
        'Look: <img src="x" onerror="alert(1)"> and <iframe src="https://example.com"></iframe>',
        '',
        '<script>alert(1)</script>',
      ].join('\n'),
    );

    expect(page.querySelector('script, img, iframe, [onerror]')).toBeNull();
    expect(page.textContent).toContain('<script>alert(1)</script>');
    expect(page.textContent).toContain('<img src="x" onerror="alert(1)">');
  });

  it('turns a <br> into a line break, in a table cell too, and nothing else into HTML', () => {
    const page = show(
      ['| Step | Notes |', '|---|---|', '| 1 | first<br>second<br/>third |', '', 'a<br />b'].join(
        '\n',
      ),
    );

    const cell = page.querySelectorAll('td')[1];
    expect(cell?.querySelectorAll('br')).toHaveLength(2);
    expect(cell?.textContent).toMatch(/^first\n?second\n?third$/u);
    expect(page.querySelectorAll('p br')).toHaveLength(1);
    expect(page.textContent).not.toContain('<br');
    // A tag with anything more in it is still only text.
    expect(show('x<br onclick="alert(1)">y').textContent).toContain('<br onclick="alert(1)">');
  });

  it('keeps links that could run script out of the page, and opens the rest safely', () => {
    const page = show(
      '[safe](https://example.com) [bad](javascript:alert(1)) [worse](data:text/html,hi)',
    );

    const links = [...page.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['https://example.com']);
    expect(links[0]?.getAttribute('target')).toBe('_blank');
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    expect(page.textContent).toContain('bad');
    expect(page.textContent).toContain('worse');
  });

  it('never loads pictures: it links to them instead', () => {
    const page = show('![a cat](https://example.com/cat.png) ![](https://example.com/x.png)');

    expect(page.querySelector('img')).toBeNull();
    const links = [...page.querySelectorAll('a')];
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Image: a cat', 'https://example.com/cat.png'],
      ['Image', 'https://example.com/x.png'],
    ]);
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer nofollow');
  });

  it('labels a code block with its language, and highlights it once the answer is written', async () => {
    const text = '```ts\nconst answer = 42;\n```';

    // The highlighter loads with the first answer that needs it: the code shows plain until then.
    const highlighted = show(text);
    expect(highlighted.querySelector('.code-block-header span')?.textContent).toBe('ts');
    expect(highlighted.querySelector('pre')?.textContent).toBe('const answer = 42;\n');
    // The highlighter is a module of its own, loaded on first use: slow when the machine is
    // busy with other tests.
    await waitFor(
      () => {
        expect(highlighted.querySelector('.hljs-keyword')?.textContent).toBe('const');
      },
      { timeout: 10_000 },
    );
    cleanup();
    // Loaded once, it highlights the next answer straight away.
    expect(show(text).querySelector('.hljs-keyword')?.textContent).toBe('const');
    cleanup();

    const streaming = show(text, true);
    expect(streaming.querySelector('[class*="hljs-"]')).toBeNull();
    expect(streaming.querySelector('pre')?.textContent).toBe('const answer = 42;\n');
  }, 15_000);

  it('marks an answer that is still being written', () => {
    expect(show('Partial', true).querySelector('.markdown')?.hasAttribute('data-streaming')).toBe(
      true,
    );
    cleanup();
    expect(show('Done').querySelector('.markdown')?.hasAttribute('data-streaming')).toBe(false);
  });

  it('copies a code block without its last line break', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({
      writeText,
    } as unknown as Clipboard);
    show('```py\nprint("hi")\n```');

    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('print("hi")');
    });
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeDefined();
  });

  it('wraps tables so a wide one can scroll', () => {
    const page = show('| a | b |\n| - | - |\n| 1 | 2 |');
    expect(page.querySelector('.table-wrap > table td')?.textContent).toBe('1');
  });
});
