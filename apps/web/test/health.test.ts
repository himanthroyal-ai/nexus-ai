import { describe, expect, it } from 'vitest';
import { describeHealthError } from '@/hooks/use-health-check';
import { ApiError } from '@/lib/api';

describe('describeHealthError', () => {
  it('shows the server message from an error envelope', () => {
    const error = new ApiError(503, {
      code: 'provider_unavailable',
      message: 'Maintenance in progress',
      traceId: 'abc',
      retryable: true,
    });
    expect(describeHealthError(error)).toBe('Maintenance in progress');
  });

  it('shows the HTTP status when there is no envelope', () => {
    expect(describeHealthError(new ApiError(502, null))).toBe('The API answered with HTTP 502.');
  });

  it('explains timeouts', () => {
    expect(describeHealthError(new DOMException('timed out', 'TimeoutError'))).toMatch(/5 seconds/);
  });

  it('falls back to a connection hint for network failures', () => {
    expect(describeHealthError(new TypeError('Failed to fetch'))).toMatch(/Could not reach/);
  });
});
