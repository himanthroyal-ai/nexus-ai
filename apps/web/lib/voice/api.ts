import { TranscriptSchema, type Transcript } from '@nexus/shared';
import { apiRequest, type RequestOptions } from '@/lib/api';

/** Speech-to-text (/api/v1/transcriptions). */

/** Each provider has 30 seconds; the second is only asked when the first can't. */
const TRANSCRIBE_TIMEOUT_MS = 75_000;

/** Turns a recording into text, for the person to check before sending. */
export function transcribe(recording: Blob, options?: RequestOptions): Promise<Transcript> {
  return apiRequest('/api/v1/transcriptions', TranscriptSchema, {
    timeoutMs: TRANSCRIBE_TIMEOUT_MS,
    ...options,
    method: 'POST',
    upload: recording,
  });
}
