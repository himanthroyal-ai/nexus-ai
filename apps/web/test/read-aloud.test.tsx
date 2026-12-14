// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadAloudButton } from '@/components/chat/read-aloud';
import { TooltipProvider } from '@/components/ui/tooltip';

class FakeUtterance extends EventTarget {
  readonly text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
}

const spoken: FakeUtterance[] = [];
const synth = {
  speak: vi.fn((utterance: FakeUtterance) => {
    spoken.push(utterance);
  }),
  cancel: vi.fn(() => {
    // The browser says each utterance it drops was interrupted.
    for (const utterance of spoken.splice(0)) utterance.dispatchEvent(new Event('error'));
  }),
};

function Answers({ ids }: { readonly ids: readonly string[] }) {
  return (
    <TooltipProvider>
      {ids.map((id) => (
        <section key={id} aria-label={id}>
          <ReadAloudButton id={id} text={`**Answer ${id}.** See [the docs](https://x.test) [1].`} />
        </section>
      ))}
    </TooltipProvider>
  );
}

const buttonIn = (id: string) => {
  const section = screen.getByRole('region', { name: id });
  const button = section.querySelector('button');
  if (!button) throw new Error(`no button in ${id}`);
  return button;
};

beforeEach(() => {
  spoken.length = 0;
  synth.speak.mockClear();
  synth.cancel.mockClear();
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
});

afterEach(() => {
  cleanup();
});

describe('ReadAloudButton', () => {
  it('reads the words of an answer, and says when it has finished', () => {
    render(<Answers ids={['a']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Read aloud' }));
    expect(spoken.map((utterance) => utterance.text)).toEqual(['Answer a. See the docs.']);
    expect(buttonIn('a').getAttribute('aria-label')).toBe('Stop reading');

    act(() => {
      spoken[0]?.dispatchEvent(new Event('end'));
    });
    expect(buttonIn('a').getAttribute('aria-label')).toBe('Read aloud');
  });

  it('stops when asked', () => {
    render(<Answers ids={['a']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Read aloud' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop reading' }));
    expect(synth.cancel).toHaveBeenCalled();
    expect(buttonIn('a').getAttribute('aria-label')).toBe('Read aloud');
  });

  it('reads one answer at a time', () => {
    render(<Answers ids={['a', 'b']} />);
    fireEvent.click(buttonIn('a'));
    fireEvent.click(buttonIn('b'));
    // The first answer's dropped utterance doesn't end the second's reading.
    expect(buttonIn('a').getAttribute('aria-label')).toBe('Read aloud');
    expect(buttonIn('b').getAttribute('aria-label')).toBe('Stop reading');
    expect(spoken.map((utterance) => utterance.text)).toEqual(['Answer b. See the docs.']);
  });

  it('stops reading an answer that goes away', () => {
    const { rerender } = render(<Answers ids={['a']} />);
    fireEvent.click(buttonIn('a'));
    synth.cancel.mockClear();
    rerender(<Answers ids={[]} />);
    expect(synth.cancel).toHaveBeenCalledOnce();
  });

  it('is left out where the browser has no voices', () => {
    vi.stubGlobal('speechSynthesis', undefined);
    Reflect.deleteProperty(window, 'speechSynthesis');
    render(<Answers ids={['a']} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
