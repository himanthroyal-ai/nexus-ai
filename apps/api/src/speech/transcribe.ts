import { ChatModelError, type AudioDuration } from '@nexus/core';
import { z } from 'zod';
import { workersAiError, type WorkersAiBinding } from '../providers/workers-ai';
import { toBase64 } from '../turn/images';

/**
 * Speech-to-text (ARCHITECTURE §9, Voice): Whisper on Groq's free plan, and Workers AI's when
 * Groq can't (FREE_TIER_MATRIX §2.2, §2.3). Neither trains on what it hears. The recording goes
 * to one provider at a time and is kept by neither app nor database: only the text comes back.
 */

export type SpeechProvider = 'groq' | 'workers-ai' | 'scripted';

/** One recording, measured from its own bytes before any provider hears it. */
export interface Recording {
  readonly audio: Uint8Array;
  /** As declared and checked: `audio/webm`, `audio/ogg` or `audio/mp4`. */
  readonly mimeType: string;
  readonly duration: AudioDuration;
}

export interface Transcriber {
  readonly provider: SpeechProvider;
  /** The text heard; empty when only silence was. */
  transcribe(recording: Recording, signal: AbortSignal): Promise<string>;
}

/** How long one provider may take with a recording of up to two minutes. */
export const TRANSCRIBE_TIMEOUT_MS = 30_000;

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const GROQ_SPEECH_MODEL = 'whisper-large-v3-turbo';
export const WORKERS_AI_SPEECH_MODEL = '@cf/openai/whisper-large-v3-turbo';

/**
 * Whisper writes words into silence ("Thank you for watching."). Like Whisper itself, a
 * segment it was fairly sure held no speech, and whose words it was unsure of, is left out.
 */
const NO_SPEECH = 0.6;
const UNSURE = -1;

const SegmentSchema = z.object({
  text: z.string(),
  no_speech_prob: z.number().optional(),
  avg_logprob: z.number().optional(),
});
type Segment = z.infer<typeof SegmentSchema>;

/** What Groq's `verbose_json` holds (OpenAI's format). */
const GroqResponseSchema = z.object({
  text: z.string(),
  segments: z.array(SegmentSchema).optional(),
});

/** What Workers AI's Whisper returns: the text at the top, or in `transcription_info`. */
const WorkersAiResponseSchema = z.object({
  text: z.string().optional(),
  transcription_info: z.object({ text: z.string().optional() }).optional(),
  segments: z.array(SegmentSchema).optional(),
});

/** The text heard, without segments that were silence. */
export function heardText(text: string, segments: readonly Segment[] | undefined): string {
  if (!segments || segments.length === 0) return text.trim();
  return segments
    .filter(
      (segment) =>
        (segment.no_speech_prob ?? 0) <= NO_SPEECH || (segment.avg_logprob ?? 0) >= UNSURE,
    )
    .map((segment) => segment.text.trim())
    .filter((piece) => piece !== '')
    .join(' ');
}

const EXTENSIONS: Readonly<Record<AudioDuration['container'], string>> = {
  webm: 'webm',
  ogg: 'ogg',
  mp4: 'm4a',
};

function aborted(error: unknown, signal: AbortSignal, timeout: AbortSignal): ChatModelError {
  if (signal.aborted) {
    return new ChatModelError('cancelled', 'The transcription was cancelled', { cause: error });
  }
  if (timeout.aborted) {
    return new ChatModelError('timeout', 'The transcription took too long', { cause: error });
  }
  return new ChatModelError('unavailable', 'The speech-to-text service could not be reached', {
    cause: error,
  });
}

/** Groq's Whisper, by upload. */
export function groqTranscriber(
  apiKey: string,
  options: { readonly fetch?: typeof fetch; readonly timeoutMs?: number } = {},
): Transcriber {
  const send = options.fetch ?? fetch;
  return {
    provider: 'groq',
    async transcribe(recording, signal) {
      const form = new FormData();
      const name = `speech.${EXTENSIONS[recording.duration.container]}`;
      form.append('file', new File([recording.audio], name, { type: recording.mimeType }));
      form.append('model', GROQ_SPEECH_MODEL);
      form.append('response_format', 'verbose_json');
      form.append('temperature', '0');
      const timeout = AbortSignal.timeout(options.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS);
      let response: Response;
      try {
        response = await send(GROQ_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}` },
          body: form,
          signal: AbortSignal.any([signal, timeout]),
        });
      } catch (error) {
        throw aborted(error, signal, timeout);
      }
      if (!response.ok) {
        // Read for the logs' status only: Groq's error text may quote the request.
        await response.body?.cancel();
        const { status } = response;
        const retryAfter = Number(response.headers.get('retry-after'));
        if (status === 429) {
          throw new ChatModelError('rate_limited', 'Groq’s speech limits are reached', {
            status,
            ...(retryAfter > 0 && { retryAfterMs: retryAfter * 1000 }),
          });
        }
        if (status === 401 || status === 403) {
          throw new ChatModelError('unauthorized', 'Groq refused the API key', { status });
        }
        if (status === 400 || status === 413 || status === 415 || status === 422) {
          throw new ChatModelError('invalid_request', 'Groq could not read the recording', {
            status,
          });
        }
        throw new ChatModelError('unavailable', 'Groq’s speech-to-text is unavailable', {
          status,
        });
      }
      const parsed = GroqResponseSchema.safeParse(await response.json().catch(() => null));
      if (!parsed.success) {
        throw new ChatModelError('bad_response', 'Groq returned an unexpected transcription');
      }
      return heardText(parsed.data.text, parsed.data.segments);
    },
  };
}

/** Workers AI's Whisper, through the Worker's binding (free within the daily neurons). */
export function workersAiTranscriber(
  ai: WorkersAiBinding,
  options: { readonly timeoutMs?: number; readonly now?: () => number } = {},
): Transcriber {
  return {
    provider: 'workers-ai',
    async transcribe(recording, signal) {
      const timeout = AbortSignal.timeout(options.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS);
      let result: unknown;
      try {
        result = await ai.run(
          WORKERS_AI_SPEECH_MODEL,
          { audio: toBase64(recording.audio), task: 'transcribe', vad_filter: true },
          { signal: AbortSignal.any([signal, timeout]) },
        );
      } catch (error) {
        if (signal.aborted || timeout.aborted) throw aborted(error, signal, timeout);
        throw workersAiError(error, (options.now ?? Date.now)());
      }
      const parsed = WorkersAiResponseSchema.safeParse(result);
      const text = parsed.data?.text ?? parsed.data?.transcription_info?.text;
      if (!parsed.success || text === undefined) {
        throw new ChatModelError('bad_response', 'Workers AI returned an unexpected transcription');
      }
      return heardText(text, parsed.data.segments);
    },
  };
}

/**
 * The offline stand-in (CHAT_MODEL=scripted, in development and tests): it says what it was
 * given, from the measured recording, so a test sees what reached the server.
 */
export function scriptedTranscriber(): Transcriber {
  return {
    provider: 'scripted',
    transcribe(recording) {
      const { container, codec, seconds } = recording.duration;
      return Promise.resolve(
        `This is the offline transcript of ${seconds.toFixed(1)} seconds of ` +
          `${codec === 'aac' ? 'AAC' : 'Opus'} audio in ${container === 'mp4' ? 'MP4' : container === 'ogg' ? 'Ogg' : 'WebM'}.`,
      );
    },
  };
}

/** The providers set up here, in the order they are tried. */
export function transcribers(env: Cloudflare.Env): Transcriber[] {
  if (env.CHAT_MODEL === 'scripted') {
    if (env.ENVIRONMENT !== 'development' && env.ENVIRONMENT !== 'test') {
      throw new Error('CHAT_MODEL=scripted is refused outside development and tests');
    }
    return [scriptedTranscriber()];
  }
  const chain: Transcriber[] = [];
  if (env.GROQ_API_KEY) chain.push(groqTranscriber(env.GROQ_API_KEY));
  if (env.WORKERS_AI !== 'off') chain.push(workersAiTranscriber(env.AI));
  return chain;
}
