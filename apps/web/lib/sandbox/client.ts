import {
  SANDBOX_LIMITS,
  type OutputChunk,
  type RunDone,
  type SandboxEvent,
  type SandboxFile,
  type SandboxLanguage,
  type SandboxRequest,
} from './protocol';

/**
 * The page's side of the code sandbox (see protocol.ts): one hidden frame, opened the first time
 * code is run, that it talks to through a port of its own. The frame is an opaque origin, so it
 * can't touch this page, its storage or the account; it only hears the code and files it is
 * given, and only its answers on that port are listened to.
 */

export const SANDBOX_PATH = '/sandbox/index.html';
const CONNECT_MS = 20_000;
/** If the frame itself stops answering, a run still ends. */
const BACKSTOP_MS = SANDBOX_LIMITS.loadMs + SANDBOX_LIMITS.runMs + 10_000;

export type RunResult = Omit<RunDone, 'type' | 'id'>;

export interface RunHandlers {
  /** The language's runtime is loading (the first run of each). */
  readonly onLoading?: (language: SandboxLanguage) => void;
  readonly onRunning?: () => void;
  readonly onOutput?: (chunks: readonly OutputChunk[]) => void;
}

interface Connection {
  readonly frame: HTMLIFrameElement;
  readonly port: MessagePort;
}

let connection: Promise<Connection> | null = null;
const runs = new Map<string, (event: SandboxEvent) => void>();

function connect(): Promise<Connection> {
  connection ??= new Promise<Connection>((resolve, reject) => {
    const frame = document.createElement('iframe');
    // Scripts only: no same origin, forms, pop-ups, navigation of this page or downloads.
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.title = 'Code sandbox';
    frame.tabIndex = -1;
    frame.hidden = true;
    frame.referrerPolicy = 'no-referrer';
    frame.src = SANDBOX_PATH;

    const fail = (error: Error) => {
      clearTimeout(timer);
      window.removeEventListener('message', onLoaded);
      frame.remove();
      connection = null;
      reject(error);
    };
    const timer = setTimeout(() => {
      fail(new Error('The code sandbox didn’t start. Reload the page and try again.'));
    }, CONNECT_MS);

    const onLoaded = (event: MessageEvent<unknown>) => {
      // Only the frame's own window, an opaque origin, saying it has loaded.
      if (event.source !== frame.contentWindow || event.origin !== 'null') return;
      if ((event.data as { type?: unknown } | null)?.type !== 'sandbox-loaded') return;
      window.removeEventListener('message', onLoaded);
      const channel = new MessageChannel();
      channel.port1.onmessage = ({ data }: MessageEvent<SandboxEvent>) => {
        if (data.type === 'ready') {
          clearTimeout(timer);
          resolve({ frame, port: channel.port1 });
          return;
        }
        runs.get(data.id)?.(data);
      };
      // The frame has no origin to name; the port it is given is the only way back to it.
      frame.contentWindow?.postMessage({ type: 'connect' }, '*', [channel.port2]);
    };
    window.addEventListener('message', onLoaded);
    document.body.append(frame);
  });
  return connection;
}

/** Closes the frame (and anything running in it); the next run opens a new one. */
export function closeSandbox() {
  const closing = connection;
  connection = null;
  for (const [id, deliver] of runs) {
    deliver({ type: 'done', id, outcome: 'stopped', ms: 0, truncated: false });
  }
  runs.clear();
  void closing?.then(
    ({ frame, port }) => {
      port.close();
      frame.remove();
    },
    () => undefined,
  );
}

/**
 * Runs code in the sandbox. One run at a time: starting another stops this one. Resolves when
 * it ends, however it ends; aborting `signal` stops it.
 */
export async function runCode(
  request: {
    readonly language: SandboxLanguage;
    readonly code: string;
    readonly files?: readonly SandboxFile[];
  },
  handlers: RunHandlers = {},
  signal?: AbortSignal,
): Promise<RunResult> {
  if (request.code.length > SANDBOX_LIMITS.codeChars) {
    return {
      outcome: 'failed',
      error: 'This code is too long to run here.',
      ms: 0,
      truncated: false,
    };
  }
  let port: MessagePort;
  try {
    ({ port } = await connect());
  } catch (error) {
    return {
      outcome: 'failed',
      error: error instanceof Error ? error.message : String(error),
      ms: 0,
      truncated: false,
    };
  }
  const id = crypto.randomUUID();
  return new Promise<RunResult>((resolve) => {
    const finish = (result: RunResult) => {
      clearTimeout(backstop);
      signal?.removeEventListener('abort', stop);
      runs.delete(id);
      resolve(result);
    };
    const backstop = setTimeout(() => {
      finish({
        outcome: 'failed',
        error: 'The code sandbox stopped answering.',
        ms: 0,
        truncated: false,
      });
      closeSandbox();
    }, BACKSTOP_MS);
    const stop = () => {
      port.postMessage({ type: 'stop', id } satisfies SandboxRequest);
    };
    runs.set(id, (event) => {
      if (event.type === 'loading') handlers.onLoading?.(event.language);
      else if (event.type === 'running') handlers.onRunning?.();
      else if (event.type === 'output') handlers.onOutput?.(event.chunks);
      else if (event.type === 'done') {
        finish({
          outcome: event.outcome,
          ms: event.ms,
          truncated: event.truncated,
          ...(event.value === undefined ? {} : { value: event.value }),
          ...(event.error === undefined ? {} : { error: event.error }),
        });
      }
    });
    if (signal?.aborted) {
      finish({ outcome: 'stopped', ms: 0, truncated: false });
      return;
    }
    signal?.addEventListener('abort', stop, { once: true });
    port.postMessage({
      type: 'run',
      id,
      language: request.language,
      code: request.code,
      files: request.files ?? [],
    } satisfies SandboxRequest);
  });
}
