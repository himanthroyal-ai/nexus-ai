// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryChip } from '@/components/chat/memory-chip';

afterEach(() => {
  cleanup();
});

const DOG = {
  id: '00000000-0000-4000-8000-0000000000e1',
  kind: 'fact',
  content: 'Has a dog',
} as const;
const UNITS = {
  id: '00000000-0000-4000-8000-0000000000e2',
  kind: 'preference',
  content: 'Prefers metric units',
} as const;

describe('MemoryChip', () => {
  it('shows nothing for an answer that used no memory', () => {
    const { container } = render(<MemoryChip memories={[]} forgotten={0} />);
    expect(container.innerHTML).toBe('');
  });

  it('counts the memories, and lists them with the way to manage them', () => {
    render(<MemoryChip memories={[DOG, UNITS]} forgotten={1} />);

    fireEvent.click(screen.getByRole('button', { name: 'Used 3 memories' }));

    expect(screen.getByText('Memories this answer used')).toBeTruthy();
    const items = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toEqual(['About you:Has a dog', 'Preference:Prefers metric units']);
    expect(screen.getByText('And 1 you have since forgotten.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Manage memories' }).getAttribute('href')).toBe(
      '/memory',
    );
  });

  it('speaks of one memory, even one since forgotten', () => {
    render(<MemoryChip memories={[]} forgotten={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Used 1 memory' }));
    expect(screen.getByText('You have since forgotten it.')).toBeTruthy();
  });
});
