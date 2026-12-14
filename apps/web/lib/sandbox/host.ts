import {
  SANDBOX_LIMITS,
  type RunDone,
  type SandboxEvent,
  type SandboxRequest,
  type WorkerEvent,
  type WorkerRun,
} from './protocol';

/**
 * The sandbox frame's script (see protocol.ts). It runs in an opaque origin: it can't read this
 * site's storage, cookies or pages, and the page can reach it only through the port it hands
 * over. It keeps one worker, gives it one run at a time, and ends it when time is up or the
 * person stops the run. scripts/sandbox-assets.ts bundles it into public/sandbox/host.js.
 */

const RUNNER_URL = new URL('runner.mjs', location.href).href;
/** The worker's own deadline (JavaScript) comes first; this one ends what can't stop itself. */
const GRACE_MS = 1_000;

let port: MessagePort | null = null;
let worker: Worker | null = null;
let started: Promise<void> | null = null;

interface Current {
  readonly id: string;
  timer: ReturnType<typeof setTimeout> | undefined;
}
let current: Current | null = null;

const send = (event: SandboxEvent) => {
  port?.postMessage(event);
};

function end(id: string, outcome: RunDone['outcome'], error?: string) {
  if (current?.id !== id) return;
  clearTimeout(current.timer);
  current = null;
  // A worker that didn't finish its run is ended: Python can't be interrupted.
  worker?.terminate();
  worker = null;
  started = null;
  send({
    type: 'done',
    id,
    outcome,
    ...(error === undefined ? {} : { error }),
    ms: 0,
    truncated: false,
  });
}

function startWorker(): Promise<void> {
  if (started) return started;
  // A classic worker from this frame (Chromium won't start a module worker in an opaque
  // origin); it imports the runner from the site.
  const source = `import(${JSON.stringify(RUNNER_URL)}).catch((error) => { postMessage({ type: 'load-failed', error: String(error) }); });`;
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const next = new Worker(url);
  URL.revokeObjectURL(url);
  worker = next;
  started = new Promise<void>((resolve, reject) => {
    next.addEventListener(
      'message',
      (event: MessageEvent<WorkerEvent | { type: 'load-failed'; error: string }>) => {
        const message = event.data;
        if (message.type === 'started') {
          resolve();
          return;
        }
        if (message.type === 'load-failed') {
          reject(new Error(message.error));
          return;
        }
        if (current?.id !== message.id) return;
        if (message.type === 'loading') {
          clearTimeout(current.timer);
          const { id } = current;
          current.timer = setTimeout(() => {
            end(id, 'failed', 'The runtime took too long to load.');
          }, SANDBOX_LIMITS.loadMs);
        } else if (message.type === 'running') {
          clearTimeout(current.timer);
          const { id } = current;
          current.timer = setTimeout(() => {
            end(id, 'timeout');
          }, SANDBOX_LIMITS.runMs + GRACE_MS);
        } else if (message.type === 'done') {
          clearTimeout(current.timer);
          current = null;
        }
        send(message);
      },
    );
    next.addEventListener('error', (event) => {
      event.preventDefault();
      reject(new Error(event.message || 'The sandbox worker failed.'));
      if (current) end(current.id, 'failed', 'The sandbox stopped unexpectedly.');
    });
  });
  return started;
}

function onRequest(request: SandboxRequest) {
  if (request.type === 'stop') {
    end(request.id, 'stopped');
    return;
  }
  // One run at a time: a new one ends the last.
  if (current) end(current.id, 'stopped');
  const run: Current = { id: request.id, timer: undefined };
  current = run;
  run.timer = setTimeout(() => {
    end(run.id, 'failed', 'The sandbox took too long to start.');
  }, SANDBOX_LIMITS.loadMs);
  startWorker().then(
    () => {
      if (current !== run) return;
      const message: WorkerRun = {
        type: 'run',
        id: request.id,
        language: request.language,
        code: request.code,
        files: request.files,
        runMs: SANDBOX_LIMITS.runMs,
      };
      worker?.postMessage(message);
    },
    (error: unknown) => {
      end(run.id, 'failed', error instanceof Error ? error.message : String(error));
    },
  );
}

// The page hands over a port once; everything else goes through it.
window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (event.source !== window.parent || port) return;
  const data = event.data as { type?: unknown } | null;
  const [given] = event.ports;
  if (data?.type !== 'connect' || !given) return;
  port = given;
  port.onmessage = (message: MessageEvent<SandboxRequest>) => {
    onRequest(message.data);
  };
  send({ type: 'ready' });
});

window.parent.postMessage({ type: 'sandbox-loaded' }, '*');
