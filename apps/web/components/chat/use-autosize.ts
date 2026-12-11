'use client';

import { useLayoutEffect, type RefObject } from 'react';

/** Grows a textarea with its text, up to `maxPx`; past that it scrolls. */
export function useAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  maxPx = 200,
): void {
  useLayoutEffect(() => {
    const textarea = ref.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    const height = Math.min(textarea.scrollHeight, maxPx);
    textarea.style.height = `${String(height)}px`;
    textarea.style.overflowY = textarea.scrollHeight > maxPx ? 'auto' : 'hidden';
  }, [ref, value, maxPx]);
}
