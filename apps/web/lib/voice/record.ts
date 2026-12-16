import { SPEECH_LIMITS, SPEECH_PROBLEMS } from '@nexus/shared';

/**
 * Speaking a message (ARCHITECTURE §9, Voice): the browser records the microphone into one
 * small file, which the API turns into text for the person to check before sending.
 * Nothing is recorded until the person presses the microphone button, and the microphone is
 * released as soon as they stop.
 */

/**
 * What to record in, best first. Every one is a container the API can measure. Chrome keeps
 * WebM to the bitrate asked for, but records MP4 at about three times that, so WebM comes first.
 * Safari records MP4.
 */
const RECORDING_TYPES = [
  'audio/webm;codecs=opus',
  'audio/ogg;codecs=opus',
  'audio/mp4;codecs=opus',
  'audio/mp4',
] as const;

/** The type this browser records speech in, or undefined when it can't record. */
export function recordingType(): string | undefined {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return undefined;
  // Only a secure page has a microphone (navigator.mediaDevices is missing elsewhere).
  if (!('mediaDevices' in navigator)) return undefined;
  return RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

export type VoiceProblem =
  'blocked' | 'missing' | 'busy' | 'stuck' | 'failed' | 'too_large' | 'no_speech';

const VOICE_PROBLEMS: Record<VoiceProblem, string> = {
  blocked:
    'NEXUS can’t use your microphone. Allow it for this site in your browser’s settings, then ' +
    'try again.',
  missing: 'No microphone was found. Connect one, then try again.',
  busy: 'Your microphone is being used by another app. Close that app, then try again.',
  stuck:
    'Your microphone didn’t start. Reload the page and try again. If it still doesn’t start, ' +
    'close the browser completely and open it again.',
  failed: 'The recording couldn’t be made. Try again, or type your message.',
  too_large: SPEECH_PROBLEMS.too_large,
  no_speech: SPEECH_PROBLEMS.no_speech,
};

/** Why speaking a message didn't work, in words for the person. */
export class VoiceError extends Error {
  override readonly name = 'VoiceError';
  readonly problem: VoiceProblem;

  constructor(problem: VoiceProblem) {
    super(VOICE_PROBLEMS[problem]);
    this.problem = problem;
  }
}

function microphoneProblem(error: unknown): VoiceProblem {
  if (!(error instanceof DOMException)) return 'failed';
  switch (error.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'blocked';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'missing';
    case 'NotReadableError':
    case 'AbortError':
      return 'busy';
    default:
      return 'failed';
  }
}

export interface Recording {
  readonly blob: Blob;
  /** How long the browser recorded for. The API measures the file itself. */
  readonly seconds: number;
}

export interface ActiveRecording {
  /** When recording started, on the performance.now() clock. */
  readonly startedAt: number;
  /** Stops recording and resolves to what was recorded. */
  stop: () => Promise<Recording>;
  /** Stops recording and throws it away. */
  cancel: () => void;
}

export interface RecordOptions {
  readonly type: string;
  /** The recording stopped by itself, for example because the microphone was unplugged. */
  readonly onInterrupted?: () => void;
}

/**
 * How long the microphone has to start. A browser can stop answering for the microphone after
 * a few recordings, and the button would then wait for ever: past this, the person is told what
 * to do instead. When the browser may be asking the person first, they get longer to answer.
 */
export const MICROPHONE_START_MS = { allowed: 10_000, asking: 60_000 } as const;
/** How long a recording has to arrive once stopped. */
export const RECORDING_STOP_MS = 5_000;

/** Whether this site may already use the microphone, as far as the browser says. */
async function microphoneAllowed(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({ name: 'microphone' });
    return status.state === 'granted';
  } catch {
    return false;
  }
}

/** The microphone, or a VoiceError when it can't be had in time. */
async function openMicrophone(): Promise<MediaStream> {
  const limit = (await microphoneAllowed())
    ? MICROPHONE_START_MS.allowed
    : MICROPHONE_START_MS.asking;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let late = false;
  const asked = navigator.mediaDevices
    .getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    .then(
      (stream) => {
        // Arrived after the person was told it didn't start: let it go at once.
        if (late) for (const track of stream.getTracks()) track.stop();
        return stream;
      },
      (error: unknown) => {
        throw new VoiceError(microphoneProblem(error));
      },
    );
  const gaveUp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      late = true;
      reject(new VoiceError('stuck'));
    }, limit);
  });
  try {
    return await Promise.race([asked, gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

/** Asks for the microphone (the browser may ask the person) and starts recording. */
export async function startRecording({
  type,
  onInterrupted,
}: RecordOptions): Promise<ActiveRecording> {
  const stream = await openMicrophone();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    for (const track of stream.getTracks()) track.stop();
  };

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: type,
      audioBitsPerSecond: SPEECH_LIMITS.bitsPerSecond,
    });
  } catch {
    release();
    throw new VoiceError('failed');
  }

  const chunks: Blob[] = [];
  let failed = false;
  let asked = false;
  let discarded = false;
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0 && !discarded) chunks.push(event.data);
  });
  recorder.addEventListener('error', () => {
    failed = true;
  });
  const stopped = new Promise<void>((resolve) => {
    recorder.addEventListener(
      'stop',
      () => {
        release();
        resolve();
        if (!asked) onInterrupted?.();
      },
      { once: true },
    );
  });

  try {
    // No timeslice: the whole recording arrives as one file when it stops.
    recorder.start();
  } catch {
    release();
    throw new VoiceError('failed');
  }
  const startedAt = performance.now();
  const end = () => {
    asked = true;
    if (recorder.state !== 'inactive') recorder.stop();
  };
  /** Waits for the recording to arrive; a browser that never sends it gets RECORDING_STOP_MS. */
  const arrived = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => {
        resolve('late');
      }, RECORDING_STOP_MS);
    });
    try {
      return (await Promise.race([stopped, tooLate])) !== 'late';
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    startedAt,
    stop: async () => {
      const seconds = (performance.now() - startedAt) / 1000;
      end();
      if (!(await arrived())) {
        release();
        throw new VoiceError('failed');
      }
      if (failed || chunks.length === 0) throw new VoiceError('failed');
      const blob = new Blob(chunks, { type: recorder.mimeType || type });
      if (blob.size > SPEECH_LIMITS.maxBytes) throw new VoiceError('too_large');
      return { blob, seconds };
    },
    cancel: () => {
      discarded = true;
      chunks.length = 0;
      end();
      // The microphone goes at once, even if the browser is slow to say it stopped.
      release();
    },
  };
}
