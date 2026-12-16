import { describe, expect, it } from 'vitest';
import { z } from 'zod';

describe("Zod's translations (patches/zod@4.6.7.patch)", () => {
  it('are English only, so the 63 others stay out of the Worker bundle', () => {
    expect(Object.keys(z.locales)).toEqual(['en']);
    expect(Object.keys(z.core.locales)).toEqual(['en']);
  });

  it('still word their errors in English', () => {
    const result = z.object({ name: z.string().min(2) }).safeParse({ name: 'a' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      'Too small: expected string to have >=2 characters',
    );
  });
});
