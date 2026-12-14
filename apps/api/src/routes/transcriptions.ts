import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { AppError, audioContainer, audioDuration, isChatModelError } from '@nexus/core';
import { SPEECH_LIMITS, SPEECH_MIME_TYPES, SPEECH_PROBLEMS, TranscriptSchema } from '@nexus/shared';
import { systemRepo } from '../db/system-repo';
import { validationHook } from '../errors';
import { log, serializeError } from '../log';
import { requireUser, type AuthOptions } from '../middleware/auth';
import { transcribers } from '../speech/transcribe';
import type { AuthedEnv } from '../types';
import { BEARER, errorContent, SIGNED_IN_ERRORS } from './responses';

export const TOO_MANY_RECORDINGS =
  'You’re sending recordings faster than they can be turned into text. Wait a moment, then ' +
  'try again.';
export const SPEECH_UNAVAILABLE =
  'Speech-to-text isn’t available right now. Try again in a few minutes, or type your message.';

/** A recording measured a hair over the limit (the browser stops at 120.0 s) still passes. */
const LENGTH_TOLERANCE_SECONDS = 1;

const binary = z.string().openapi({ type: 'string', format: 'binary' });

export const transcribeRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Voice'],
  summary: 'Turn a recording into text',
  description:
    'Transcribes up to 2 minutes of speech, recorded by the browser, for the person to check ' +
    'before sending. The recording’s length is read from its own bytes and counted against ' +
    'the day’s 15 minutes (a recording under 10 seconds counts as 10) before any provider ' +
    'hears it; if none can, it is given back. The audio is not kept.',
  security: BEARER,
  request: {
    body: {
      content: Object.fromEntries(SPEECH_MIME_TYPES.map((type) => [type, { schema: binary }])),
      required: true,
    },
  },
  responses: {
    200: {
      description: 'The text heard: empty when only silence was.',
      content: { 'application/json': { schema: TranscriptSchema } },
    },
    ...SIGNED_IN_ERRORS,
    403: { description: 'The account has not finished onboarding.', content: errorContent },
    413: { description: 'The recording is over 4 MB.', content: errorContent },
    429: {
      description: 'Too many recordings this minute, or the day’s speech used up.',
      content: errorContent,
    },
    503: { description: 'No speech-to-text provider can take it now.', content: errorContent },
  },
});

/** Reads a request body of at most `limit` bytes; undefined when it is longer. */
async function readLimited(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array | undefined> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/**
 * Per person, at most 6 recordings a minute (SPEECH_LIMITER in wrangler.jsonc): Groq hears 20 a
 * minute for everyone. If the limiter can't be asked, the recording goes ahead: the daily
 * allowance still holds.
 */
async function checkSpeechRate(env: Cloudflare.Env, userId: string, traceId: string) {
  let allowed: boolean;
  try {
    ({ success: allowed } = await env.SPEECH_LIMITER.limit({ key: userId }));
  } catch (error) {
    log('warn', 'speech_rate_unchecked', { traceId, error: serializeError(error) });
    return;
  }
  if (!allowed) {
    log('info', 'speech_rate_limited', { traceId });
    throw new AppError('rate_limited', TOO_MANY_RECORDINGS);
  }
}

/** /api/v1/transcriptions: speech-to-text for the message box's microphone. */
export function transcriptionRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  app.openapi(transcribeRoute, async (c) => {
    const { user, traceId } = c.var;
    const declared = c.req.header('content-type') ?? '';
    const container = audioContainer(declared);
    if (!container) throw new AppError('bad_request', SPEECH_PROBLEMS.unsupported_type);
    if (Number(c.req.header('content-length')) > SPEECH_LIMITS.maxBytes) {
      throw new AppError('payload_too_large', SPEECH_PROBLEMS.too_large);
    }
    await checkSpeechRate(c.env, user.id, traceId);

    const audio = await readLimited(c.req.raw.body, SPEECH_LIMITS.maxBytes);
    if (!audio) throw new AppError('payload_too_large', SPEECH_PROBLEMS.too_large);
    const duration = audioDuration(audio, declared);
    if (!duration) {
      log('info', 'speech_refused', {
        traceId,
        reason: 'unreadable',
        container,
        bytes: audio.length,
      });
      throw new AppError('bad_request', SPEECH_PROBLEMS.unreadable);
    }
    if (duration.seconds > SPEECH_LIMITS.maxSeconds + LENGTH_TOLERANCE_SECONDS) {
      log('info', 'speech_refused', { traceId, reason: 'too_long', seconds: duration.seconds });
      throw new AppError('bad_request', SPEECH_PROBLEMS.too_long);
    }

    const chain = transcribers(c.env);
    if (chain.length === 0) throw new AppError('provider_unavailable', SPEECH_UNAVAILABLE);
    const seconds = Math.min(Math.max(1, Math.ceil(duration.seconds)), SPEECH_LIMITS.maxSeconds);
    const system = systemRepo(c.env);
    const claim = await system.claimSpeech(user.id, seconds);
    const recording = { audio, mimeType: `audio/${container}`, duration };

    const giveBack = async () => {
      try {
        await system.releaseSpeech(user.id, claim, seconds);
      } catch (error) {
        log('warn', 'speech_not_released', { traceId, error: serializeError(error) });
      }
    };

    for (const transcriber of chain) {
      const started = Date.now();
      try {
        const text = await transcriber.transcribe(recording, c.req.raw.signal);
        // Never the words: only how much was heard, and by whom.
        log('info', 'speech_transcribed', {
          traceId,
          provider: transcriber.provider,
          container,
          codec: duration.codec,
          seconds: Math.round(duration.seconds * 10) / 10,
          characters: text.length,
          ms: Date.now() - started,
        });
        return c.json(
          {
            text,
            seconds: Math.round(duration.seconds * 10) / 10,
            secondsLeft: claim.secondsLeft,
          },
          200,
        );
      } catch (error) {
        const code = isChatModelError(error) ? error.code : 'unknown';
        log(code === 'cancelled' ? 'info' : 'warn', 'speech_provider_failed', {
          traceId,
          provider: transcriber.provider,
          code,
          ...(isChatModelError(error) && error.status !== undefined && { status: error.status }),
          ms: Date.now() - started,
        });
        // The person left: the provider may have heard it, so it stays counted.
        if (code === 'cancelled') throw error;
        // A provider that couldn't read the recording means another can't either.
        if (code === 'invalid_request') {
          await giveBack();
          throw new AppError('bad_request', SPEECH_PROBLEMS.unreadable);
        }
      }
    }
    await giveBack();
    throw new AppError('provider_unavailable', SPEECH_UNAVAILABLE, { retryable: true });
  });

  return app;
}
