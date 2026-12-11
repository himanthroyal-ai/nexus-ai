import { AppError } from '@nexus/core';
import type { PostgrestError } from '@supabase/postgrest-js';

/** Messages for outcomes a caller can cause. They never include database details. */
export interface DbErrorMessages {
  notFound?: string;
  conflict?: string;
}

/**
 * Turns a failed database call into a user-safe error.
 *
 * Outcomes a caller can cause (missing row, duplicate, invalid value, expired token) become
 * AppErrors. An unreachable database becomes a retryable 503. Anything else is our bug: a
 * plain Error that the error handler logs and answers with a generic 500.
 *
 * Only the code and message reach logs: PostgREST's `details` can quote row values.
 */
export function dbFailure(
  error: PostgrestError,
  status: number,
  messages: DbErrorMessages = {},
): Error {
  const notFound = messages.notFound ?? 'Not found.';
  if (status === 401) {
    return new AppError('unauthorized', 'Your session has expired. Sign in again.');
  }
  switch (error.code) {
    case 'PGRST116': // .single() matched no row
    case 'P0002': // no_data_found, raised by our functions
    case '23503': // foreign_key_violation: the referenced row is not visible to this user
      return new AppError('not_found', notFound);
    case '23505': // unique_violation
      return new AppError('conflict', messages.conflict ?? 'This already exists.');
    case '22001': // string_data_right_truncation
    case '22023': // invalid_parameter_value, raised by our functions
    case '22P02': // invalid_text_representation
    case '23514': // check_violation
      return new AppError('bad_request', 'The request contains an invalid value.');
    case '42501': // insufficient_privilege
      return new AppError('forbidden', 'You do not have access to this resource.');
  }
  // Status 0 is a network failure or timeout inside postgrest-js.
  if (status === 0 || status === 502 || status === 503 || status === 504) {
    return new AppError(
      'provider_unavailable',
      'The database is temporarily unavailable. Please try again.',
      { cause: new Error(`Database unavailable (${String(status)}): ${error.message}`) },
    );
  }
  return new Error(`Database error ${error.code} (${String(status)}): ${error.message}`);
}
