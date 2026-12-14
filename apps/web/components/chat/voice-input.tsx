'use client';

import { SPEECH_LIMITS } from '@nexus/shared';
import { CheckIcon, LoaderCircleIcon, MicIcon, XIcon } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { transcribe } from '@/lib/voice/api';
import {
  recordingType,
  startRecording,
  VoiceError,
  type ActiveRecording,
} from '@/lib/voice/record';

export type VoiceStatus = 'idle' | 'starting' | 'recording' | 'transcribing';

export interface VoiceInput {
  /** False when this browser can't record (or before the page has started). */
  readonly supported: boolean;
  readonly status: VoiceStatus;
  /** Whole seconds recorded so far. */
  readonly elapsed: number;
  readonly start: () => void;
  /** Stops recording and turns it into text. */
  readonly finish: () => void;
  /** Stops recording and throws it away. */
  readonly cancel: () => void;
}

interface VoiceInputOptions {
  /** The text heard, to add to the message being written. */
  readonly onText: (text: string) => void;
  /** Why it didn't work: a VoiceError, or the API's refusal. */
  readonly onProblem: (error: unknown) => void;
  /** Recording is about to start: earlier problems no longer apply. */
  readonly onStart?: () => void;
}

const noSubscription = () => () => undefined;
const canRecord = () => recordingType() !== undefined;

/**
 * Speaking a message: records the microphone, at most 2 minutes, then puts the words heard into
 * the message box for the person to check. Leaving the page stops and throws away a recording.
 */
export function useVoiceInput(options: VoiceInputOptions): VoiceInput {
  const supported = useSyncExternalStore(noSubscription, canRecord, () => false);
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [elapsed, setElapsed] = useState(0);
  const callbacks = useRef(options);
  const recording = useRef<ActiveRecording | null>(null);
  const request = useRef<AbortController | null>(null);
  const starting = useRef(false);
  // Set when the screen goes away, so nothing late changes it.
  const gone = useRef(false);

  useEffect(() => {
    callbacks.current = options;
  });

  const finish = useCallback(() => {
    const active = recording.current;
    if (!active) return;
    recording.current = null;
    setStatus('transcribing');
    const controller = new AbortController();
    request.current = controller;
    void (async () => {
      try {
        const { blob } = await active.stop();
        const { text } = await transcribe(blob, { signal: controller.signal });
        if (gone.current || controller.signal.aborted) return;
        if (text.trim() === '') callbacks.current.onProblem(new VoiceError('no_speech'));
        else callbacks.current.onText(text);
      } catch (error) {
        if (!gone.current && !controller.signal.aborted) callbacks.current.onProblem(error);
      } finally {
        if (request.current === controller) request.current = null;
        if (!gone.current) setStatus('idle');
      }
    })();
  }, []);

  const start = useCallback(() => {
    const type = recordingType();
    if (type === undefined || starting.current || recording.current || request.current) return;
    starting.current = true;
    callbacks.current.onStart?.();
    setStatus('starting');
    setElapsed(0);
    void startRecording({
      type,
      onInterrupted: () => {
        // The microphone went away: what was recorded is still turned into text.
        finish();
      },
    }).then(
      (active) => {
        starting.current = false;
        if (gone.current) {
          active.cancel();
          return;
        }
        recording.current = active;
        setStatus('recording');
      },
      (error: unknown) => {
        starting.current = false;
        if (gone.current) return;
        setStatus('idle');
        callbacks.current.onProblem(error);
      },
    );
  }, [finish]);

  const cancel = useCallback(() => {
    recording.current?.cancel();
    recording.current = null;
    setStatus((current) => (current === 'recording' ? 'idle' : current));
  }, []);

  // The clock, and the stop at 2 minutes.
  useEffect(() => {
    if (status !== 'recording') return;
    const tick = () => {
      const active = recording.current;
      if (!active) return;
      const seconds = (performance.now() - active.startedAt) / 1000;
      setElapsed(Math.min(Math.floor(seconds), SPEECH_LIMITS.maxSeconds));
      if (seconds >= SPEECH_LIMITS.maxSeconds) finish();
    };
    const timer = setInterval(tick, 250);
    return () => {
      clearInterval(timer);
    };
  }, [status, finish]);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      recording.current?.cancel();
      recording.current = null;
      request.current?.abort();
      request.current = null;
    };
  }, []);

  return { supported, status, elapsed, start, finish, cancel };
}

const clock = (seconds: number) =>
  `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;

const ANNOUNCEMENTS: Record<VoiceStatus, string> = {
  idle: '',
  starting: 'Starting the microphone…',
  recording: 'Recording. Speak your message, then choose Done.',
  transcribing: 'Turning your speech into text…',
};

/** The message box's microphone: a button, then the recording's clock with Done and Cancel. */
export function VoiceControl({
  voice,
  disabled = false,
}: {
  readonly voice: VoiceInput;
  readonly disabled?: boolean;
}) {
  const done = useRef<HTMLButtonElement>(null);
  const recordingNow = voice.status === 'recording';
  useEffect(() => {
    if (recordingNow) done.current?.focus();
  }, [recordingNow]);

  if (!voice.supported) return null;
  return (
    <>
      {/* One live region for every state, so each change is announced. */}
      <span className="sr-only" role="status">
        {ANNOUNCEMENTS[voice.status]}
      </span>
      {recordingNow ? (
        <Recording voice={voice} done={done} />
      ) : (
        <MicButton voice={voice} disabled={disabled} />
      )}
    </>
  );
}

function Recording({
  voice,
  done,
}: {
  readonly voice: VoiceInput;
  readonly done: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <div className="flex items-center gap-1 rounded-full bg-destructive/10 py-0.5 pr-0.5 pl-2.5">
      <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-destructive" />
      <span role="timer" className="w-10 text-xs text-muted-foreground tabular-nums">
        <span className="sr-only">Recorded </span>
        {clock(voice.elapsed)}
        <span className="sr-only"> of 2 minutes</span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="rounded-full"
        aria-label="Cancel recording"
        onClick={voice.cancel}
      >
        <XIcon aria-hidden="true" />
      </Button>
      <Button
        ref={done}
        type="button"
        size="icon-xs"
        className="rounded-full"
        aria-label="Done speaking"
        onClick={voice.finish}
      >
        <CheckIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

function MicButton({
  voice,
  disabled,
}: {
  readonly voice: VoiceInput;
  readonly disabled: boolean;
}) {
  const transcribing = voice.status === 'transcribing';
  const label = transcribing
    ? 'Turning your speech into text'
    : voice.status === 'starting'
      ? 'Starting the microphone'
      : 'Speak your message';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="rounded-full"
          aria-label={label}
          disabled={disabled || voice.status !== 'idle'}
          onClick={voice.start}
        >
          {voice.status === 'idle' ? (
            <MicIcon aria-hidden="true" />
          ) : (
            <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
