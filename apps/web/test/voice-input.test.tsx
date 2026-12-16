// @vitest-environment happy-dom
import { SPEECH_LIMITS, SPEECH_PROBLEMS, type Transcript } from '@nexus/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceInput, VoiceControl } from '@/components/chat/voice-input';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ApiError } from '@/lib/api';
import { MICROPHONE_START_MS, RECORDING_STOP_MS, VoiceError } from '@/lib/voice/record';

const api = vi.hoisted(() => ({
  transcribe: vi.fn<(recording: Blob, options?: { signal?: AbortSignal }) => Promise<Transcript>>(),
}));
vi.mock('@/lib/voice/api', () => api);

const track = { stop: vi.fn() };
const stream = { getTracks: () => [track] };
const getUserMedia = vi.fn<(constraints: MediaStreamConstraints) => Promise<unknown>>();
/** What the browser says about this site and the microphone. */
let permission: PermissionState | 'unknown' = 'granted';
const permissions = {
  query: () =>
    permission === 'unknown'
      ? Promise.reject(new TypeError('not a permission this browser knows'))
      : Promise.resolve({ state: permission }),
};

/** MediaRecorder as Chrome behaves: the whole recording arrives when it stops. */
class FakeRecorder extends EventTarget {
  static supported = ['audio/webm;codecs=opus'];
  static last: FakeRecorder | null = null;
  static isTypeSupported = (type: string) => FakeRecorder.supported.includes(type);
  /** The recording's size, in bytes. */
  static bytes = 64;
  /** A browser that never sends the recording once stopped. */
  static silent = false;

  state: RecordingState = 'inactive';
  readonly mimeType: string;
  readonly options: MediaRecorderOptions;

  constructor(_stream: unknown, options: MediaRecorderOptions = {}) {
    super();
    this.options = options;
    this.mimeType = options.mimeType ?? '';
    FakeRecorder.last = this;
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    if (FakeRecorder.silent) return;
    queueMicrotask(() => {
      const event = new Event('dataavailable');
      Object.assign(event, {
        data: new Blob([new Uint8Array(FakeRecorder.bytes)], { type: this.mimeType }),
      });
      this.dispatchEvent(event);
      this.dispatchEvent(new Event('stop'));
    });
  }
}

const problems: unknown[] = [];
function Harness() {
  const [draft, setDraft] = useState('');
  const voice = useVoiceInput({
    onText: (text) => {
      setDraft((current) => `${current}${text}`);
    },
    onProblem: (error) => {
      problems.push(error);
    },
  });
  return (
    <TooltipProvider>
      <output aria-label="Draft">{draft}</output>
      <VoiceControl voice={voice} />
    </TooltipProvider>
  );
}

const mic = () => screen.getByRole('button', { name: 'Speak your message' });
const draft = () => screen.getByRole('status', { name: 'Draft' }).textContent;

async function record() {
  fireEvent.click(mic());
  return screen.findByRole('button', { name: 'Done speaking' });
}

beforeEach(() => {
  problems.length = 0;
  track.stop.mockReset();
  FakeRecorder.last = null;
  FakeRecorder.bytes = 64;
  FakeRecorder.silent = false;
  permission = 'granted';
  getUserMedia.mockReset().mockResolvedValue(stream);
  api.transcribe
    .mockReset()
    .mockResolvedValue({ text: 'Hello there.', seconds: 3, secondsLeft: 880 });
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    configurable: true,
  });
  Object.defineProperty(navigator, 'permissions', { value: permissions, configurable: true });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  Reflect.deleteProperty(navigator, 'permissions');
  vi.useRealTimers();
});

describe('speaking a message', () => {
  it('records, then puts the words heard into the message', async () => {
    render(<Harness />);
    const done = await record();
    expect(done).toHaveProperty('ownerDocument.activeElement', done);
    expect(screen.getByRole('timer')).toHaveProperty('textContent', 'Recorded 0:00 of 2 minutes');
    expect(FakeRecorder.last?.options).toEqual({
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: SPEECH_LIMITS.bitsPerSecond,
    });

    fireEvent.click(done);
    await waitFor(() => {
      expect(draft()).toBe('Hello there.');
    });
    const [blob] = api.transcribe.mock.calls[0] ?? [];
    expect(blob?.type).toBe('audio/webm;codecs=opus');
    expect(blob?.size).toBe(64);
    // The microphone is let go as soon as recording stops.
    expect(track.stop).toHaveBeenCalledOnce();
    expect(mic()).toHaveProperty('disabled', false);
    expect(problems).toEqual([]);
  });

  it('throws a cancelled recording away', async () => {
    render(<Harness />);
    await record();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }));
    // The microphone goes at once, before the browser says the recording stopped.
    expect(track.stop).toHaveBeenCalledOnce();
    await screen.findByRole('button', { name: 'Speak your message' });
    await act(() => Promise.resolve());
    expect(api.transcribe).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(draft()).toBe('');
  });

  it('says when the microphone is blocked, missing or busy', async () => {
    render(<Harness />);
    for (const [name, problem] of [
      ['NotAllowedError', 'blocked'],
      ['NotFoundError', 'missing'],
      ['NotReadableError', 'busy'],
    ] as const) {
      getUserMedia.mockRejectedValueOnce(new DOMException('no', name));
      fireEvent.click(mic());
      await waitFor(() => {
        expect(mic()).toHaveProperty('disabled', false);
      });
      expect(problems.at(-1)).toBeInstanceOf(VoiceError);
      expect(problems.at(-1)).toHaveProperty('problem', problem);
    }
    expect(api.transcribe).not.toHaveBeenCalled();
  });

  it('says what to do when the microphone doesn’t start, and lets a late one go', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let arrive: (value: unknown) => void = () => undefined;
    getUserMedia.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          arrive = resolve;
        }),
    );
    render(<Harness />);
    fireEvent.click(mic());
    await act(() => vi.advanceTimersByTimeAsync(MICROPHONE_START_MS.allowed - 1));
    expect(screen.getByRole('button', { name: 'Starting the microphone' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(problems).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toHaveProperty('problem', 'stuck');
    expect(problems[0]).toHaveProperty('message', expect.stringMatching(/^Your microphone didn’t/));
    // The button works again, and a microphone that turns up late is let go at once.
    expect(mic()).toHaveProperty('disabled', false);
    await act(async () => {
      arrive(stream);
      await Promise.resolve();
    });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(FakeRecorder.last).toBeNull();
  });

  it('gives the person longer when the browser may be asking them first', async () => {
    for (const state of ['prompt', 'unknown'] as const) {
      permission = state;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      getUserMedia.mockImplementationOnce(() => new Promise(() => undefined));
      const { unmount } = render(<Harness />);
      fireEvent.click(mic());
      await act(() => vi.advanceTimersByTimeAsync(MICROPHONE_START_MS.allowed));
      expect(problems).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(MICROPHONE_START_MS.asking));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toHaveProperty('problem', 'stuck');
      problems.length = 0;
      unmount();
      vi.useRealTimers();
    }
  });

  it('gives up on a recording the browser never sends, and lets the microphone go', async () => {
    FakeRecorder.silent = true;
    render(<Harness />);
    const done = await record();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(done);
    await act(() => vi.advanceTimersByTimeAsync(RECORDING_STOP_MS - 1));
    expect(problems).toEqual([]);
    expect(track.stop).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toHaveProperty('problem', 'failed');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(mic()).toHaveProperty('disabled', false);
    expect(api.transcribe).not.toHaveBeenCalled();
  });

  it('records again and again', async () => {
    render(<Harness />);
    for (let times = 1; times <= 8; times += 1) {
      fireEvent.click(await record());
      await waitFor(() => {
        expect(api.transcribe).toHaveBeenCalledTimes(times);
      });
      await waitFor(() => {
        expect(mic()).toHaveProperty('disabled', false);
      });
    }
    expect(draft()).toBe('Hello there.'.repeat(8));
    expect(track.stop).toHaveBeenCalledTimes(8);
    expect(problems).toEqual([]);
  });

  it('says when no speech was heard, and passes the API’s refusal on', async () => {
    render(<Harness />);
    api.transcribe.mockResolvedValueOnce({ text: '  ', seconds: 4, secondsLeft: 880 });
    fireEvent.click(await record());
    await waitFor(() => {
      expect(problems).toHaveLength(1);
    });
    expect(problems[0]).toHaveProperty('message', SPEECH_PROBLEMS.no_speech);

    const refusal = new ApiError(429, null, 'The day’s speech is used up.');
    api.transcribe.mockRejectedValueOnce(refusal);
    await waitFor(() => {
      expect(mic()).toHaveProperty('disabled', false);
    });
    fireEvent.click(await record());
    await waitFor(() => {
      expect(problems).toHaveLength(2);
    });
    expect(problems[1]).toBe(refusal);
    expect(draft()).toBe('');
  });

  it('sends a recording of up to 4 MB, and never a byte more (Phase 10)', async () => {
    render(<Harness />);
    FakeRecorder.bytes = SPEECH_LIMITS.maxBytes;
    fireEvent.click(await record());
    await waitFor(() => {
      expect(draft()).toBe('Hello there.');
    });
    expect(api.transcribe.mock.calls[0]?.[0].size).toBe(SPEECH_LIMITS.maxBytes);

    FakeRecorder.bytes = SPEECH_LIMITS.maxBytes + 1;
    fireEvent.click(await record());
    await waitFor(() => {
      expect(problems).toHaveLength(1);
    });
    expect(problems[0]).toHaveProperty('message', SPEECH_PROBLEMS.too_large);
    expect(api.transcribe).toHaveBeenCalledOnce();
  });

  it('stops by itself at 2 minutes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    render(<Harness />);
    await record();
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(screen.getByRole('timer')).toHaveProperty('textContent', 'Recorded 1:01 of 2 minutes');
    expect(api.transcribe).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(SPEECH_LIMITS.maxSeconds * 1000 - 61_000);
    });
    await waitFor(() => {
      expect(draft()).toBe('Hello there.');
    });
    expect(api.transcribe).toHaveBeenCalledOnce();
  });

  it('turns what was recorded into text when the microphone goes away', async () => {
    render(<Harness />);
    await record();
    act(() => {
      FakeRecorder.last?.stop();
    });
    await waitFor(() => {
      expect(draft()).toBe('Hello there.');
    });
  });

  it('lets go of the microphone and the request when the screen goes away', async () => {
    const { unmount } = render(<Harness />);
    await record();
    unmount();
    await act(() => Promise.resolve());
    expect(track.stop).toHaveBeenCalledOnce();
    expect(api.transcribe).not.toHaveBeenCalled();

    let signal: AbortSignal | undefined;
    api.transcribe.mockImplementationOnce((_blob, options) => {
      signal = options?.signal;
      return new Promise(() => undefined);
    });
    const second = render(<Harness />);
    fireEvent.click(await record());
    await waitFor(() => {
      expect(signal).toBeDefined();
    });
    second.unmount();
    expect(signal?.aborted).toBe(true);
    expect(problems).toEqual([]);
  });

  it('shows no microphone where the browser can’t record', () => {
    FakeRecorder.supported = [];
    try {
      render(<Harness />);
      expect(screen.queryByRole('button', { name: 'Speak your message' })).toBeNull();
    } finally {
      FakeRecorder.supported = ['audio/webm;codecs=opus'];
    }
  });

  it('records MP4 where WebM isn’t offered', async () => {
    FakeRecorder.supported = ['audio/mp4'];
    try {
      render(<Harness />);
      fireEvent.click(await record());
      await waitFor(() => {
        expect(draft()).toBe('Hello there.');
      });
      expect(api.transcribe.mock.calls[0]?.[0].type).toBe('audio/mp4');
    } finally {
      FakeRecorder.supported = ['audio/webm;codecs=opus'];
    }
  });
});
