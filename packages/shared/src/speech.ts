import { z } from 'zod';

/**
 * Voice (ARCHITECTURE §9, Voice): what the browser records, and the limits the API and the
 * database keep. A recording is turned into text the person checks before sending; the audio
 * itself is never kept.
 */

/** Containers the API reads a recording's length from. MediaRecorder writes one of them. */
export const SPEECH_MIME_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4'] as const;

export const SPEECH_LIMITS = {
  /** One recording: the browser stops recording here, and the API refuses longer ones. */
  maxSeconds: 120,
  /** One recording's file: two minutes at any bitrate a browser records at. */
  maxBytes: 4 * 1024 * 1024,
  /** Seconds of audio one person may have transcribed in a UTC day (`claim_speech`). */
  secondsPerDay: 900,
  /** Groq bills a shorter recording as this long, and so the allowance counts it. */
  minCountedSeconds: 10,
  /** The bitrate the browser asks for: clear speech in a small file. */
  bitsPerSecond: 32_000,
} as const;

/** Why a recording can't be transcribed, with what the app tells the person. */
export const SPEECH_PROBLEMS = {
  unsupported_type: 'Recordings must be WebM, Ogg or MP4 audio.',
  too_large: 'A recording can be up to 4 MB.',
  unreadable: "This recording couldn't be read. Try recording again.",
  too_long: 'A recording can be up to 2 minutes.',
  no_speech: 'No speech was heard. Try again a little closer to the microphone.',
} as const;
export type SpeechProblem = keyof typeof SPEECH_PROBLEMS;

/** POST /api/v1/transcriptions: the text heard, for the person to check before sending. */
export const TranscriptSchema = z.object({
  text: z.string(),
  /** The recording's length, as measured from its bytes. */
  seconds: z.number().nonnegative(),
  /** Seconds of the day's allowance left. */
  secondsLeft: z.number().int().nonnegative(),
});
export type Transcript = z.infer<typeof TranscriptSchema>;
