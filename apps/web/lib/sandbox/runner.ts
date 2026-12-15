import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import type { loadPyodide as LoadPyodide, PyodideAPI } from 'pyodide';
import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core';
import {
  SANDBOX_LIMITS,
  type OutputChunk,
  type OutputStream,
  type RunOutcome,
  type SandboxFile,
  type WorkerEvent,
  type WorkerRun,
} from './protocol';

/**
 * The sandbox's worker (see protocol.ts): it runs one piece of code at a time, Python with
 * Pyodide and JavaScript with QuickJS, and reports its output as it goes. scripts/sandbox-assets.ts
 * bundles it into public/sandbox/runner.mjs; the frame starts it in a worker of its own.
 */

declare const PYODIDE_DIR: string;

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRun>) => void) | null;
  postMessage(message: WorkerEvent): void;
}

const scope = globalThis as unknown as WorkerScope & Record<string, unknown>;
const post = (message: WorkerEvent) => {
  scope.postMessage(message);
};

/**
 * What code could reach the network or start more code with. The frame's policy already allows
 * requests only to this site; these go once the runtimes are loaded, so code can't use even that.
 */
const NETWORK = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'EventSource',
  'WebTransport',
  'importScripts',
  'Worker',
  'SharedWorker',
  'BroadcastChannel',
] as const;
/** Where each of them was found (the global object or a prototype it inherits from), to put back. */
const removed: { owner: object; name: string; descriptor: PropertyDescriptor }[] = [];

function disconnect() {
  for (const name of NETWORK) {
    // Workers keep most of these on WorkerGlobalScope's prototype, not on the global itself.
    for (
      let owner: object | null = scope;
      owner !== null;
      owner = Object.getPrototypeOf(owner) as object | null
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, name);
      if (descriptor && Reflect.deleteProperty(owner, name)) {
        removed.push({ owner, name, descriptor });
      }
    }
  }
}

/**
 * Loading Python needs this site's files, so they are given back while it loads. No code can
 * catch them then: Python loads before any Python has run (until a load succeeds, none can), and
 * JavaScript's code runs in
 * QuickJS, which can't reach this worker's globals and is thrown away after each run. Never
 * importScripts: Pyodide calls it with a data: URL to tell a classic worker from a module one,
 * which the frame's policy refuses (and Firefox reports); without it, Pyodide gets the same answer
 * quietly, and loads as a module, which works here.
 */
async function connected<T>(load: () => Promise<T>): Promise<T> {
  const kept = removed.splice(0);
  for (const entry of kept) {
    if (entry.name === 'importScripts') removed.push(entry);
    else Object.defineProperty(entry.owner, entry.name, entry.descriptor);
  }
  try {
    return await load();
  } finally {
    disconnect();
  }
}

/** A run's output: sent in batches, at most every 100 ms, and cut off at the limit. */
class Output {
  private chars = 0;
  private pending: OutputChunk[] = [];
  private sentAt = 0;
  truncated = false;
  private readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  write(stream: OutputStream, text: string) {
    if (this.truncated || text === '') return;
    const room = SANDBOX_LIMITS.outputChars - this.chars;
    const kept = text.length > room ? text.slice(0, room) : text;
    if (kept.length < text.length) this.truncated = true;
    this.chars += kept.length;
    const last = this.pending.at(-1);
    if (last?.stream === stream)
      this.pending[this.pending.length - 1] = { stream, text: last.text + kept };
    else this.pending.push({ stream, text: kept });
    if (performance.now() - this.sentAt >= 100) this.flush();
  }

  flush() {
    this.sentAt = performance.now();
    if (this.pending.length === 0) return;
    post({ type: 'output', id: this.id, chunks: this.pending });
    this.pending = [];
  }
}

interface Ran {
  readonly outcome: RunOutcome;
  readonly value?: string | undefined;
  readonly error?: string | undefined;
}

// ── Python ──────────────────────────────────────────────────────────────────────────────────

/** Runs code as a fresh `__main__`, in /data with the run's files; errors show the code's own frames. */
const PYTHON_HELPER = `
import os, shutil, traceback
from pyodide.code import eval_code_async

def _format(error):
    tb = error.__traceback__
    while tb is not None and tb.tb_frame.f_code.co_filename != '<code>':
        tb = tb.tb_next
    return ''.join(traceback.format_exception(type(error), error, tb))

def _prepare(files):
    # Out of /data first: the last run left us in it, and a folder in use can't be removed.
    os.chdir('/')
    shutil.rmtree('/data', ignore_errors=True)
    os.makedirs('/data', exist_ok=True)
    for entry in os.listdir('/data'):
        path = os.path.join('/data', entry)
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path)
        else:
            os.remove(path)
    for name, data in files:
        with open(os.path.join('/data', name), 'wb') as f:
            f.write(data.to_bytes())
    os.chdir('/data')

async def run(source, files):
    _prepare(files)
    try:
        value = await eval_code_async(source, {'__name__': '__main__'}, filename='<code>')
    except SystemExit as stop:
        if stop.code in (None, 0):
            return ['ok', None, None]
        return ['error', None, f'Exited with code {stop.code}']
    except BaseException as error:
        return ['error', None, _format(error)]
    return ['ok', None if value is None else repr(value), None]
`;

/** Python objects as JavaScript sees them: only what is used here. */
interface PyResult {
  toJs: () => unknown;
  destroy: () => void;
}
type PyRun = (source: string, files: unknown) => Promise<PyResult>;

let python: Promise<{ readonly pyodide: PyodideAPI; readonly run: PyRun }> | undefined;
let pythonLoaded = false;

function loadPython() {
  if (python) return python;
  const loading = connected(async () => {
    const indexURL = new URL(PYODIDE_DIR, import.meta.url).href;
    const { loadPyodide } = (await import(
      /* webpackIgnore: true */ new URL('pyodide.mjs', indexURL).href
    )) as { loadPyodide: typeof LoadPyodide };
    const pyodide = await loadPyodide({ indexURL, packages: [] });
    // input() reads nothing: there is no one to type.
    pyodide.setStdin({ error: true });
    // The helper lives in a namespace of its own, not in __main__.
    const run: unknown = pyodide.runPython(
      `def _nexus_helper():\n    namespace = {}\n    exec(${JSON.stringify(PYTHON_HELPER)}, namespace)\n` +
        `    return namespace['run']\n_nexus_run = _nexus_helper()\ndel _nexus_helper\n_nexus_run`,
    );
    pyodide.runPython('del _nexus_run');
    pythonLoaded = true;
    return { pyodide, run: run as PyRun };
  });
  python = loading;
  // A load that failed (a dropped connection mid-download) is tried again by the next run, still
  // before any Python has run: the worker is kept between runs, so it would otherwise fail every
  // Python run until the page is reloaded.
  loading.catch(() => {
    if (python === loading) python = undefined;
  });
  return loading;
}

async function runPython(
  code: string,
  files: readonly SandboxFile[],
  output: Output,
): Promise<Ran> {
  const { pyodide, run } = await loadPython();
  post({ type: 'running', id: currentId });
  pyodide.setStdout({
    batched: (line: string) => {
      output.write('stdout', `${line}\n`);
    },
  });
  pyodide.setStderr({
    batched: (line: string) => {
      output.write('stderr', `${line}\n`);
    },
  });
  const result = await run(
    code,
    files.map((file) => [file.name, file.bytes]),
  );
  const [outcome, value, error] = result.toJs() as [RunOutcome, string | null, string | null];
  result.destroy();
  return { outcome, value: value ?? undefined, error: error ?? undefined };
}

// ── JavaScript ──────────────────────────────────────────────────────────────────────────────

let quickjs: Promise<QuickJSWASMModule> | undefined;

/**
 * QuickJS is in this file (its WebAssembly too), so it loads with nothing given back: Python may
 * have run here already and left timers behind that would catch fetch the moment it returned.
 */
function loadJavaScript() {
  quickjs ??= newQuickJSWASMModuleFromVariant(variant);
  return quickjs;
}

/** How a value from the sandboxed code is shown: strings as they are, the rest as JSON. */
function shown(vm: QuickJSContext, handle: QuickJSHandle): string {
  const value: unknown = vm.dump(handle);
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  try {
    // JSON.stringify gives undefined for a function or symbol.
    const json = JSON.stringify(value, null, 2) as string | undefined;
    return json ?? typeof value;
  } catch {
    return `[a ${typeof value} that can’t be shown]`;
  }
}

function errorText(vm: QuickJSContext, handle: QuickJSHandle): string {
  const error: unknown = vm.dump(handle);
  if (error !== null && typeof error === 'object') {
    const { name, message, stack } = error as {
      name?: unknown;
      message?: unknown;
      stack?: unknown;
    };
    const head = `${typeof name === 'string' ? name : 'Error'}: ${typeof message === 'string' ? message : ''}`;
    return typeof stack === 'string' && stack.trim() !== '' ? `${head}\n${stack.trimEnd()}` : head;
  }
  return `Uncaught ${String(error)}`;
}

async function runJavaScript(
  code: string,
  files: readonly SandboxFile[],
  output: Output,
  runMs: number,
): Promise<Ran> {
  const engine = await loadJavaScript();
  post({ type: 'running', id: currentId });
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(SANDBOX_LIMITS.javascriptMemoryBytes);
  runtime.setMaxStackSize(1024 * 1024);
  const deadline = Date.now() + runMs;
  const interrupt = shouldInterruptAfterDeadline(deadline);
  runtime.setInterruptHandler(interrupt);
  const vm = runtime.newContext();
  try {
    // console.log and friends, and the run's files as text: the only things given to the code.
    const consoleObject = vm.newObject();
    for (const [method, stream] of [
      ['log', 'stdout'],
      ['info', 'stdout'],
      ['debug', 'stdout'],
      ['warn', 'stderr'],
      ['error', 'stderr'],
    ] as const) {
      const fn = vm.newFunction(method, (...args) => {
        output.write(stream, `${args.map((arg) => shown(vm, arg)).join(' ')}\n`);
      });
      vm.setProp(consoleObject, method, fn);
      fn.dispose();
    }
    vm.setProp(vm.global, 'console', consoleObject);
    consoleObject.dispose();
    const filesObject = vm.newObject();
    const decoder = new TextDecoder();
    for (const file of files) {
      const text = vm.newString(decoder.decode(file.bytes));
      vm.setProp(filesObject, file.name, text);
      text.dispose();
    }
    vm.setProp(vm.global, 'files', filesObject);
    filesObject.dispose();

    const result = vm.evalCode(code, 'code.js');
    const timedOut = () => Date.now() >= deadline;
    if (result.error) {
      const error = errorText(vm, result.error);
      result.error.dispose();
      return timedOut() ? { outcome: 'timeout' } : { outcome: 'error', error };
    }
    // Promises the code made settle now (it has no timers to wait for).
    const jobs = runtime.executePendingJobs();
    let jobError: string | undefined;
    if (jobs.error) {
      jobError = errorText(vm, jobs.error);
      jobs.error.dispose();
    }
    const value = result.value;
    const text = vm.typeof(value) === 'undefined' ? undefined : shown(vm, value);
    value.dispose();
    if (timedOut()) return { outcome: 'timeout' };
    return jobError === undefined
      ? { outcome: 'ok', value: text }
      : { outcome: 'error', error: jobError };
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────

let currentId = '';

scope.onmessage = ({ data }) => {
  currentId = data.id;
  const output = new Output(data.id);
  const python = data.language === 'python';
  if (!(python ? pythonLoaded : quickjs)) {
    post({ type: 'loading', id: data.id, language: data.language });
  }
  let started = performance.now();
  const ready = python ? loadPython() : loadJavaScript();
  void ready
    .then((): Promise<Ran> => {
      started = performance.now();
      return python
        ? runPython(data.code, data.files, output)
        : runJavaScript(data.code, data.files, output, data.runMs);
    })
    .catch((error: unknown): Ran => ({
      outcome: 'failed',
      error: error instanceof Error ? error.message : String(error),
    }))
    .then((ran) => {
      output.flush();
      post({
        type: 'done',
        id: data.id,
        outcome: ran.outcome,
        ...(ran.value === undefined ? {} : { value: ran.value }),
        ...(ran.error === undefined ? {} : { error: ran.error }),
        ms: Math.round(performance.now() - started),
        truncated: output.truncated,
      });
    });
};

// Nothing reaches the network until a runtime loads, and then only to load it.
disconnect();
post({ type: 'started' });
