import { z } from 'zod';
import type { ToolSpec } from '../chat-model';
import { fenceUntrusted } from '../security';

/**
 * How much a tool may do (SECURITY §7). A `read_only` tool reads the user's own data or works
 * something out, and runs at once. An `external_read` tool reaches outside the app (the web, from
 * Phase 8), and counts against the run's outbound requests. A `consequential` tool changes
 * something, and waits until the user approves the exact action.
 */
export const TOOL_PERMISSIONS = ['read_only', 'external_read', 'consequential'] as const;
export type ToolPermission = (typeof TOOL_PERMISSIONS)[number];

/** A tool's name: what the model calls it, and its id in `tool_definitions`. */
const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;

/** What a call found or did. */
export interface ToolResult {
  /** The tool's own words to the model: the answer, or what it found and how to use it. */
  readonly text: string;
  /**
   * Text that didn't come from the app (documents, files, code from a message). It is fenced as
   * data before the model reads it, so nothing in it can pass for an instruction (SECURITY §6).
   */
  readonly data?: { readonly label: string; readonly text: string };
  /** One line for the timeline, in the user's terms: "Found 3 passages in 2 documents". */
  readonly summary: string;
  /** What the trace keeps, and the step shows when opened: JSON. */
  readonly output?: unknown;
}

/**
 * A failure the model may read and act on, such as a document that doesn't exist or an
 * expression that doesn't parse. Its message goes back to the model, so it must be the tool's own
 * words; anything from outside (the titles there are, say) goes in `data`, fenced.
 */
export class ToolError extends Error {
  override readonly name = 'ToolError';
  readonly data: ToolResult['data'];

  constructor(message: string, options: { readonly data?: ToolResult['data'] } = {}) {
    super(message);
    this.data = options.data;
  }
}

export interface ToolContext {
  /** Aborted when the call runs out of time, or the run is stopped. */
  readonly signal: AbortSignal;
  readonly now: Date;
  /**
   * The most of a result the model will read, in characters: the tool's cap, or less when the
   * run's request has less room. Past it, data is cut; a tool that can fit its result better
   * (whole passages rather than half of one) fits it to this.
   */
  readonly maxChars: number;
}

/** A tool as it is written: its arguments' schema, its limits, and what it does. */
export interface ToolDefinition<A> {
  readonly name: string;
  /** Raised when what the tool takes or does changes, so traces can tell versions apart. */
  readonly version: number;
  /** For the model: what the tool does, and when to use it. */
  readonly description: string;
  readonly permission: ToolPermission;
  readonly arguments: z.ZodType<A>;
  readonly timeoutMs: number;
  /** The most a result may hold, in characters. Data past it is cut. */
  readonly maxResultChars: number;
  /** Outbound requests one call may make, at most, counted against the run's ceiling. */
  readonly maxRequests: number;
  /**
   * The exact action in words, for the approval card: required of a consequential tool. It may
   * look things up, read-only: "Add Lease 2024.pdf to the knowledge base Contracts". It is asked
   * again just before the tool runs, and the call fails if the answer changed. It is for the
   * user, never shown to the model. A ToolError fails the call before anyone is asked, as when
   * there is nothing to do.
   */
  readonly describe?: (args: A, context: ToolContext) => Promise<string>;
  readonly run: (args: A, context: ToolContext) => Promise<ToolResult>;
}

/** A tool ready for a run: what the model is shown, and a way to check and run its calls. */
export interface Tool {
  readonly name: string;
  readonly version: number;
  readonly permission: ToolPermission;
  readonly timeoutMs: number;
  readonly maxResultChars: number;
  readonly maxRequests: number;
  /** As the model is offered it: the description and the arguments' JSON Schema. */
  readonly spec: ToolSpec;
  /** Checks a call's arguments, as the model wrote them (JSON text). */
  check(argumentsJson: string): CheckedCall;
}

export type CheckedCall =
  | {
      readonly ok: true;
      /** The arguments as checked, defaults filled in: what the trace keeps. */
      readonly args: unknown;
      /** The exact action, for a consequential tool. */
      describe(context: ToolContext): Promise<string>;
      run(context: ToolContext): Promise<ToolResult>;
    }
  | { readonly ok: false; readonly problem: string };

/** Turns a definition into a tool, checking its name and limits. */
export function defineTool<A>(definition: ToolDefinition<A>): Tool {
  const { name, permission, describe } = definition;
  if (!TOOL_NAME.test(name)) throw new Error(`Bad tool name: ${name}`);
  if (!(definition.timeoutMs > 0) || !(definition.maxResultChars > 0)) {
    throw new Error(`${name} needs a time limit and a cap on its results`);
  }
  if (!Number.isInteger(definition.maxRequests) || definition.maxRequests < 0) {
    throw new Error(`${name} needs a count of the requests it may make`);
  }
  if (permission === 'consequential' && describe === undefined) {
    throw new Error(`${name} changes things, so it must describe what it will do`);
  }

  // Providers want the schema itself, without the dialect it is written in.
  const parameters: Record<string, unknown> = {
    ...z.toJSONSchema(definition.arguments, { io: 'input' }),
  };
  delete parameters.$schema;
  return {
    name,
    version: definition.version,
    permission,
    timeoutMs: definition.timeoutMs,
    maxResultChars: definition.maxResultChars,
    maxRequests: definition.maxRequests,
    spec: { name, description: definition.description, parameters },
    check(argumentsJson) {
      const raw = parseArguments(argumentsJson);
      if (raw === undefined) return { ok: false, problem: 'The arguments are not a JSON object.' };
      const parsed = definition.arguments.safeParse(raw);
      if (!parsed.success) return { ok: false, problem: argumentProblems(parsed.error) };
      const args = parsed.data;
      return {
        ok: true,
        args,
        describe: (context) =>
          describe === undefined ? Promise.resolve(name) : describe(args, context),
        run: (context) => definition.run(args, context),
      };
    },
  };
}

/**
 * The arguments as a JSON object. No arguments at all count as `{}`, and arguments sent as a
 * JSON string holding the object (as some models do) are read once more.
 */
function parseArguments(text: string): Record<string, unknown> | undefined {
  if (text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
    if (typeof value === 'string') value = JSON.parse(value);
  } catch {
    return undefined;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** What is wrong with the arguments, one problem per field, briefly. */
function argumentProblems(error: z.ZodError): string {
  const problems = error.issues.slice(0, 6).map((issue) => {
    const path = issue.path.map(String).join('.');
    return path === '' ? issue.message : `${path}: ${issue.message}`;
  });
  const more = error.issues.length > problems.length ? ' (and more)' : '';
  return `The arguments don't fit the tool's schema: ${problems.join('; ')}${more}.`;
}

/** The tools offered in a run, by name. */
export interface ToolSet {
  readonly tools: readonly Tool[];
  /** As the model is offered them. */
  readonly specs: readonly ToolSpec[];
  find(name: string): Tool | undefined;
}

export function toolSet(tools: readonly Tool[]): ToolSet {
  const byName = new Map<string, Tool>();
  for (const tool of tools) {
    if (byName.has(tool.name)) throw new Error(`Two tools are called ${tool.name}`);
    byName.set(tool.name, tool);
  }
  return {
    tools,
    specs: tools.map((tool) => tool.spec),
    find: (name) => byName.get(name),
  };
}

/** Why a call didn't give a result. */
export type ToolFailure = 'unknown_tool' | 'bad_arguments' | 'timeout' | 'cancelled' | 'failed';

/** How a call ended. */
export type ToolOutcome =
  | {
      readonly status: 'succeeded';
      readonly result: ToolResult;
      /** What the model reads: the tool's words, then its data, fenced and cut to fit. */
      readonly content: string;
      /** Data was cut to fit the tool's cap. */
      readonly cut: boolean;
      readonly ms: number;
    }
  | {
      readonly status: 'failed';
      readonly reason: ToolFailure;
      /** Safe to show the model and the user. */
      readonly message: string;
      /** What the model reads. */
      readonly content: string;
      readonly ms: number;
      /** An unexpected error, for the log: never shown. */
      readonly cause?: unknown;
    };

/** Said when a tool fails in a way it didn't foresee; the error itself is logged, not shown. */
export const TOOL_FAILED = 'The tool failed unexpectedly.';

export interface RunToolOptions {
  /** Fences the data in results (SECURITY §6.1): the run's random nonce. */
  readonly nonce: string;
  /** Stopping the run aborts it. */
  readonly signal: AbortSignal;
  readonly now: () => Date;
  /** The room the run's request has for the result, in characters, if less than the tool's cap. */
  readonly maxChars?: number;
}

/** The room a call's result has: the tool's cap, or the run's room when that is less. */
function roomFor(tool: Tool, options: RunToolOptions): number {
  return Math.max(0, Math.min(tool.maxResultChars, options.maxChars ?? tool.maxResultChars));
}

/**
 * Runs a checked call within its tool's time limit, and turns what it returns or throws into an
 * outcome the model can read: its data fenced and cut to the tool's cap, or what went wrong.
 */
export async function runTool(
  tool: Tool,
  call: Extract<CheckedCall, { ok: true }>,
  options: RunToolOptions,
): Promise<ToolOutcome> {
  const started = options.now();
  const elapsed = () => Math.max(0, options.now().getTime() - started.getTime());
  const maxChars = roomFor(tool, options);
  try {
    const result = await withinTime(tool.timeoutMs, options.signal, (signal) =>
      call.run({ signal, now: started, maxChars }),
    );
    const { content, cut } = resultContent(result, maxChars, options.nonce);
    return { status: 'succeeded', result, content, cut, ms: elapsed() };
  } catch (error) {
    return failedOutcome(error, maxChars, tool, elapsed(), options.nonce);
  }
}

/** The approval card's text, at most this long: one line or two. */
const MAX_ACTION_CHARS = 600;

/** What a consequential call would do, or why it can't be asked for. */
export type Described =
  | { readonly ok: true; readonly action: string }
  | { readonly ok: false; readonly outcome: Extract<ToolOutcome, { status: 'failed' }> };

/**
 * The exact action a consequential call would take, for the approval card: worked out within
 * the tool's time limit. A ToolError (nothing to do, a name that fits nothing) fails the call
 * as `runTool` would, and the model reads why.
 */
export async function describeCall(
  tool: Tool,
  call: Extract<CheckedCall, { ok: true }>,
  options: RunToolOptions,
): Promise<Described> {
  const started = options.now();
  const elapsed = () => Math.max(0, options.now().getTime() - started.getTime());
  const maxChars = roomFor(tool, options);
  try {
    const action = await withinTime(tool.timeoutMs, options.signal, (signal) =>
      call.describe({ signal, now: started, maxChars }),
    );
    const line = action.replace(/\s+/g, ' ').trim();
    // The user is never asked to approve nothing.
    if (line === '') throw new Error(`${tool.name} described no action.`);
    return {
      ok: true,
      action: line.length > MAX_ACTION_CHARS ? `${line.slice(0, MAX_ACTION_CHARS - 1)}…` : line,
    };
  } catch (error) {
    return { ok: false, outcome: failedOutcome(error, maxChars, tool, elapsed(), options.nonce) };
  }
}

/** The outcome of a call to a tool the run doesn't offer. */
export function unknownToolOutcome(name: string, tools: ToolSet): ToolOutcome {
  const names = tools.tools.map((tool) => tool.name).join(', ');
  const message =
    `There is no tool called ${JSON.stringify(name.slice(0, 64))}. ` +
    (names === '' ? 'No tools are available.' : `The tools are: ${names}.`);
  return failure('unknown_tool', message, 0);
}

/** The outcome of a call whose arguments don't fit. */
export function badArgumentsOutcome(problem: string): ToolOutcome {
  return failure('bad_arguments', `${problem} Call it again with arguments that fit.`, 0);
}

function failure(
  reason: ToolFailure,
  message: string,
  ms: number,
  cause?: unknown,
): Extract<ToolOutcome, { status: 'failed' }> {
  return {
    status: 'failed',
    reason,
    message,
    content: `The call failed: ${message}`,
    ms,
    ...(cause === undefined ? {} : { cause }),
  };
}

function failedOutcome(
  error: unknown,
  maxChars: number,
  tool: Tool,
  ms: number,
  nonce: string,
): Extract<ToolOutcome, { status: 'failed' }> {
  if (error instanceof TimeLimit) {
    return failure('timeout', `${tool.name} took longer than its time limit.`, ms);
  }
  if (error instanceof Cancelled) return failure('cancelled', 'The run was stopped.', ms);
  if (error instanceof ToolError) {
    const failed = failure('failed', error.message, ms);
    if (error.data === undefined) return failed;
    const { content } = resultContent(
      { text: failed.content, data: error.data, summary: '' },
      maxChars,
      nonce,
    );
    return { ...failed, content };
  }
  return failure('failed', TOOL_FAILED, ms, error);
}

/** The characters a fence and the blank line before it add around data. */
function fenceChars(label: string, nonce: string): number {
  return fenceUntrusted(label, '', nonce).length + 2;
}

/** The longest nonce a fence takes: tools fitting their own data count on it. */
const LONGEST_NONCE = 'x'.repeat(64);

/**
 * The room a result has for its data, in characters, once its words (at most `textChars` of
 * them) and the fence are counted: for a tool that fits its own data to `context.maxChars`.
 */
export function roomForData(maxChars: number, label: string, textChars: number): number {
  return Math.max(0, maxChars - textChars - fenceChars(label, LONGEST_NONCE));
}

/** What the model reads of a result: the tool's words, then its data, fenced and cut to fit. */
export function resultContent(
  result: ToolResult,
  maxChars: number,
  nonce: string,
): { content: string; cut: boolean } {
  if (result.data === undefined) {
    const cut = result.text.length > maxChars;
    return { content: cut ? cutText(result.text, maxChars) : result.text, cut };
  }
  const room = Math.max(0, maxChars - result.text.length - fenceChars(result.data.label, nonce));
  const cut = result.data.text.length > room;
  const data = cut ? cutText(result.data.text, room) : result.data.text;
  return {
    content: `${result.text}\n\n${fenceUntrusted(result.data.label, data, nonce)}`,
    cut,
  };
}

const CUT_NOTE = '[Cut here: the rest was too long to show.]';

/** The text cut to `maxChars` at a line or word, with a note that it was. */
function cutText(text: string, maxChars: number): string {
  const room = Math.max(0, maxChars - CUT_NOTE.length - 1);
  const head = text.slice(0, room);
  const end = Math.max(head.lastIndexOf('\n'), head.lastIndexOf(' '));
  return `${(end > room / 2 ? head.slice(0, end) : head).trimEnd()}\n${CUT_NOTE}`;
}

class TimeLimit extends Error {}
class Cancelled extends Error {}

/** Why `withinTime` stopped waiting, if it did: the time was up, or the caller aborted. */
export function stoppedBy(error: unknown): 'timeout' | 'cancelled' | undefined {
  if (error instanceof TimeLimit) return 'timeout';
  if (error instanceof Cancelled) return 'cancelled';
  return undefined;
}

/**
 * Runs `work` with a signal that aborts when the time is up or the caller aborts, and stops
 * waiting then even if the work doesn't stop (`stoppedBy` says which).
 */
export async function withinTime<T>(
  ms: number,
  parent: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (parent.aborted) throw new Cancelled();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeLimit());
      controller.abort(new TimeLimit());
    }, ms);
    onAbort = () => {
      reject(new Cancelled());
      controller.abort(new Cancelled());
    };
    parent.addEventListener('abort', onAbort, { once: true });
  });
  // Started from a promise, so a tool that throws at once still clears the timer below.
  const working = Promise.resolve().then(() => work(controller.signal));
  // A tool that fails after the time is up has nobody waiting for it.
  working.catch(() => undefined);
  try {
    return await Promise.race([working, stopped]);
  } finally {
    clearTimeout(timer);
    if (onAbort) parent.removeEventListener('abort', onAbort);
  }
}
