/**
 * Running code in the browser (ARCHITECTURE §9, Running code): what the page, the sandbox frame
 * and its worker say to each other, and the limits they keep.
 *
 *   page (lib/sandbox/client.ts)
 *     └ <iframe sandbox="allow-scripts" src="/sandbox/index.html">, an opaque origin
 *       (lib/sandbox/host.ts): no storage, no cookies, no access to the page
 *         └ a Worker (lib/sandbox/runner.ts): Pyodide for Python, QuickJS for JavaScript
 *
 * The frame's policy allows requests only to this site, where the runtimes are loaded from, and
 * the worker removes even those once they are loaded. The frame ends the worker when its time is
 * up or it is stopped.
 */

export type SandboxLanguage = 'python' | 'javascript';

export const SANDBOX_LIMITS = {
  /** How long one run may take, from when its runtime is ready. */
  runMs: 30_000,
  /** How long loading a runtime may take (Python downloads about 13 MB the first time). */
  loadMs: 90_000,
  /** Output kept from one run; the rest is dropped, and the run says so. */
  outputChars: 100_000,
  /** Code longer than this isn't run. */
  codeChars: 100_000,
  /** Files a run may be given, for code to read. */
  files: 5,
  fileBytes: 10 * 1024 * 1024,
  /** JavaScript's heap (QuickJS); Python is bounded by WebAssembly's memory and the clock. */
  javascriptMemoryBytes: 128 * 1024 * 1024,
} as const;

/** The code block's language as written (`py`, `js`…), or undefined when it can't run here. */
export function sandboxLanguage(language: string | undefined): SandboxLanguage | undefined {
  switch (language?.toLowerCase()) {
    case 'python':
    case 'py':
    case 'python3':
      return 'python';
    case 'javascript':
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    default:
      return undefined;
  }
}

export interface SandboxFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export type OutputStream = 'stdout' | 'stderr';

export interface OutputChunk {
  readonly stream: OutputStream;
  readonly text: string;
}

/** How a run ended. */
export type RunOutcome =
  | 'ok'
  /** The code raised an error; `error` says what. */
  | 'error'
  /** It ran out of time and was ended. */
  | 'timeout'
  /** The person stopped it. */
  | 'stopped'
  /** The runtime couldn't load, or its worker died. */
  | 'failed';

export interface RunDone {
  readonly type: 'done';
  readonly id: string;
  readonly outcome: RunOutcome;
  /** The last expression's value, as Python's repr or JSON. */
  readonly value?: string;
  readonly error?: string;
  /** Running time, without loading the runtime. */
  readonly ms: number;
  /** Output past the limit was dropped. */
  readonly truncated: boolean;
}

/** Page → frame, over the port the frame was given. */
export type SandboxRequest =
  | {
      readonly type: 'run';
      readonly id: string;
      readonly language: SandboxLanguage;
      readonly code: string;
      readonly files: readonly SandboxFile[];
    }
  | { readonly type: 'stop'; readonly id: string };

/** Frame → page, over the port; the worker's messages pass through unchanged. */
export type SandboxEvent =
  | { readonly type: 'ready' }
  | { readonly type: 'loading'; readonly id: string; readonly language: SandboxLanguage }
  | { readonly type: 'running'; readonly id: string }
  | { readonly type: 'output'; readonly id: string; readonly chunks: readonly OutputChunk[] }
  | RunDone;

/** Frame → worker. */
export interface WorkerRun {
  readonly type: 'run';
  readonly id: string;
  readonly language: SandboxLanguage;
  readonly code: string;
  readonly files: readonly SandboxFile[];
  readonly runMs: number;
}

/** Worker → frame: everything the page hears, and that the worker is ready for a run. */
export type WorkerEvent = Exclude<SandboxEvent, { type: 'ready' }> | { readonly type: 'started' };

/** The name a file is given in the sandbox: its own, without folders or odd characters. */
export function sandboxFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const safe = base
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}._ -]/gu, '_')
    .replace(/^[.\s]+/, '')
    .trim()
    .slice(0, 100);
  return safe === '' ? 'file' : safe;
}
