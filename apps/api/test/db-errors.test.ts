import { AppError } from '@nexus/core';
import { PostgrestError } from '@supabase/postgrest-js';
import { describe, expect, it } from 'vitest';
import { dbFailure } from '../src/db/errors';

function pgError(code: string, message = 'boom'): PostgrestError {
  // `details` can quote row values; dbFailure must never pass it on.
  return new PostgrestError({
    code,
    message,
    details: 'Failing row contains (secret user text)',
    hint: '',
  });
}

describe('dbFailure', () => {
  const cases: [code: string, status: number, expected: string][] = [
    ['PGRST116', 406, 'not_found'],
    ['P0002', 400, 'not_found'],
    ['23503', 409, 'not_found'],
    ['23505', 409, 'conflict'],
    ['23514', 400, 'bad_request'],
    ['22023', 400, 'bad_request'],
    ['22P02', 400, 'bad_request'],
    ['42501', 403, 'forbidden'],
    ['PGRST303', 401, 'unauthorized'],
    ['', 0, 'provider_unavailable'],
    ['', 503, 'provider_unavailable'],
  ];

  for (const [code, status, expected] of cases) {
    it(`maps ${code || 'a failure'} (HTTP ${String(status)}) to ${expected}`, () => {
      const error = dbFailure(pgError(code), status);
      if (!(error instanceof AppError)) throw new Error('expected an AppError');
      expect(error.code).toBe(expected);
      expect(error.message).not.toContain('secret user text');
    });
  }

  it('uses the caller’s message for not found', () => {
    expect(dbFailure(pgError('23503'), 409, { notFound: 'No such project.' }).message).toBe(
      'No such project.',
    );
  });

  it('turns anything unexpected into a plain error for the 500 handler, without details', () => {
    const error = dbFailure(pgError('XX000', 'internal error'), 500);
    expect(error).not.toBeInstanceOf(AppError);
    expect(error.message).toBe('Database error XX000 (500): internal error');
  });
});
