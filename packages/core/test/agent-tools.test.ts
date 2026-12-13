import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  badArgumentsOutcome,
  defineTool,
  describeCall,
  runTool,
  TOOL_FAILED,
  ToolError,
  toolSet,
  unknownToolOutcome,
  type CheckedCall,
  type Tool,
  type ToolDefinition,
  type ToolResult,
} from '../src';

const NONCE = 'n0nce1234567890ab';

/** A clock that moves 5 ms each time it is read. */
function ticking(): () => Date {
  let ms = Date.parse('2026-12-13T10:00:00.000Z');
  return () => {
    ms += 5;
    return new Date(ms);
  };
}

const options = (signal = new AbortController().signal) => ({
  nonce: NONCE,
  signal,
  now: ticking(),
});

const EchoArguments = z.strictObject({
  text: z.string().min(1).max(50).describe('What to echo.'),
  times: z.int().min(1).max(3).default(1),
});

/** A read-only tool that echoes its text, as `run` decides. */
function echoTool(
  run: ToolDefinition<z.infer<typeof EchoArguments>>['run'] = ({ text, times }) =>
    Promise.resolve({ text: text.repeat(times), summary: `Echoed ${text}` }),
  overrides: Partial<ToolDefinition<z.infer<typeof EchoArguments>>> = {},
): Tool {
  return defineTool({
    name: 'echo',
    version: 1,
    description: 'Echoes text.',
    permission: 'read_only',
    arguments: EchoArguments,
    timeoutMs: 1_000,
    maxResultChars: 200,
    maxRequests: 0,
    run,
    ...overrides,
  });
}

function ready(tool: Tool, json: string): Extract<CheckedCall, { ok: true }> {
  const call = tool.check(json);
  if (!call.ok) throw new Error(call.problem);
  return call;
}

describe('defineTool', () => {
  it('offers the tool with its arguments as JSON Schema, without the dialect', () => {
    expect(echoTool().spec).toEqual({
      name: 'echo',
      description: 'Echoes text.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', minLength: 1, maxLength: 50, description: 'What to echo.' },
          times: { type: 'integer', minimum: 1, maximum: 3, default: 1 },
        },
        required: ['text'],
        additionalProperties: false,
      },
    });
  });

  it('refuses a tool without a proper name, limits, or a description of its action', () => {
    expect(() => echoTool(undefined, { name: 'Echo Tool' })).toThrow('Bad tool name');
    expect(() => echoTool(undefined, { timeoutMs: 0 })).toThrow('needs a time limit');
    expect(() => echoTool(undefined, { maxResultChars: 0 })).toThrow('needs a time limit');
    expect(() => echoTool(undefined, { maxRequests: 1.5 })).toThrow('count of the requests');
    expect(() => echoTool(undefined, { permission: 'consequential' })).toThrow(
      'must describe what it will do',
    );
  });

  it('checks arguments, filling in defaults, and says what is wrong with bad ones', () => {
    const tool = echoTool();
    expect(ready(tool, '{"text":"hi"}').args).toEqual({ text: 'hi', times: 1 });
    // Some models send the object as a JSON string.
    expect(ready(tool, JSON.stringify('{"text":"hi","times":2}')).args).toEqual({
      text: 'hi',
      times: 2,
    });
    expect(tool.check('{"text":')).toEqual({
      ok: false,
      problem: 'The arguments are not a JSON object.',
    });
    expect(tool.check('[1]')).toMatchObject({ ok: false });
    const wrong = tool.check('{"times":9,"extra":true}');
    expect(wrong.ok).toBe(false);
    if (wrong.ok) return;
    expect(wrong.problem).toMatch(/^The arguments don't fit the tool's schema: /);
    expect(wrong.problem).toContain('text: ');
    expect(wrong.problem).toContain('times: ');
  });

  it('reads no arguments at all as an empty object', () => {
    const tool = defineTool({
      name: 'clock',
      version: 1,
      description: 'Tells the time.',
      permission: 'read_only',
      arguments: z.strictObject({}),
      timeoutMs: 100,
      maxResultChars: 100,
      maxRequests: 0,
      run: () => Promise.resolve({ text: '10:00', summary: 'Told the time' }),
    });
    expect(ready(tool, '').args).toEqual({});
    expect(ready(tool, '  ').args).toEqual({});
  });

  it('describes a consequential call by its own words, and any other by its name', async () => {
    const save = echoTool(undefined, {
      name: 'save_note',
      permission: 'consequential',
      describe: ({ text }) => Promise.resolve(`Save the note "${text}"`),
    });
    const context = { signal: new AbortController().signal, now: new Date(), maxChars: 100 };
    expect(await ready(save, '{"text":"milk"}').describe(context)).toBe('Save the note "milk"');
    expect(await ready(echoTool(), '{"text":"milk"}').describe(context)).toBe('echo');
  });
});

describe('toolSet', () => {
  it('finds tools by name and lists what the model is offered', () => {
    const tools = toolSet([echoTool()]);
    expect(tools.find('echo')).toBe(tools.tools[0]);
    expect(tools.find('missing')).toBeUndefined();
    expect(tools.specs.map((spec) => spec.name)).toEqual(['echo']);
    expect(() => toolSet([echoTool(), echoTool()])).toThrow('Two tools are called echo');
  });
});

describe('runTool', () => {
  it('gives the model the tool’s words, and times the call', async () => {
    const tool = echoTool();
    const outcome = await runTool(tool, ready(tool, '{"text":"ab","times":2}'), options());
    expect(outcome).toEqual({
      status: 'succeeded',
      result: { text: 'abab', summary: 'Echoed ab' },
      content: 'abab',
      cut: false,
      ms: 5,
    });
  });

  it('fences data as untrusted, and cuts it to the tool’s cap', async () => {
    const page = (text: string): ToolResult => ({
      text: 'Found one page.',
      data: { label: 'pages', text },
      summary: 'Found a page',
    });
    const tool = echoTool(({ text }) => Promise.resolve(page(text.repeat(10))), {
      maxResultChars: 160,
    });

    const short = await runTool(tool, ready(tool, '{"text":"x"}'), options());
    expect(short).toMatchObject({
      status: 'succeeded',
      content: `Found one page.\n\n<<pages:${NONCE}>>\nxxxxxxxxxx\n<</pages:${NONCE}>>`,
      cut: false,
    });

    const long = await runTool(tool, ready(tool, `{"text":"${'word '.repeat(9)}"}`), options());
    if (long.status !== 'succeeded') throw new Error('It failed');
    expect(long.cut).toBe(true);
    expect(long.content).toMatch(
      new RegExp(`^Found one page\\.\\n\\n<<pages:${NONCE}>>\\n(word )+word\\n\\[Cut here`),
    );
    // The fence still closes, after the note, and counts against the cap.
    expect(
      long.content.endsWith(`[Cut here: the rest was too long to show.]\n<</pages:${NONCE}>>`),
    ).toBe(true);
    expect(long.content.length).toBeLessThanOrEqual(160);
  });

  it('cuts a result of words alone, too', async () => {
    const tool = echoTool(() => Promise.resolve({ text: 'y'.repeat(500), summary: 'Long' }));
    const outcome = await runTool(tool, ready(tool, '{"text":"x"}'), options());
    expect(outcome).toMatchObject({ status: 'succeeded', cut: true });
    if (outcome.status === 'succeeded') expect(outcome.content.length).toBeLessThanOrEqual(200);
  });

  it('passes a ToolError’s message on, and hides any other error', async () => {
    const refusing = echoTool(() => Promise.reject(new ToolError('No note is called milk.')));
    expect(await runTool(refusing, ready(refusing, '{"text":"x"}'), options())).toEqual({
      status: 'failed',
      reason: 'failed',
      message: 'No note is called milk.',
      content: 'The call failed: No note is called milk.',
      ms: 5,
    });

    const bug = new TypeError('Cannot read properties of undefined');
    const broken = echoTool(() => {
      throw bug;
    });
    expect(await runTool(broken, ready(broken, '{"text":"x"}'), options())).toEqual({
      status: 'failed',
      reason: 'failed',
      message: TOOL_FAILED,
      content: `The call failed: ${TOOL_FAILED}`,
      ms: 5,
      cause: bug,
    });
  });

  it('stops waiting at the time limit, and aborts the tool', async () => {
    let aborted = false;
    const slow = echoTool(
      (_args, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
      { timeoutMs: 20 },
    );
    const outcome = await runTool(slow, ready(slow, '{"text":"x"}'), options());
    expect(outcome).toMatchObject({
      status: 'failed',
      reason: 'timeout',
      message: 'echo took longer than its time limit.',
    });
    expect(aborted).toBe(true);

    // A tool that ignores its signal is left behind all the same.
    const stubborn = echoTool(() => new Promise(() => undefined), { timeoutMs: 20 });
    expect(await runTool(stubborn, ready(stubborn, '{"text":"x"}'), options())).toMatchObject({
      reason: 'timeout',
    });
  });

  it('stops when the run is stopped, before or during the call', async () => {
    const stop = new AbortController();
    const waiting = echoTool(() => {
      stop.abort();
      return new Promise(() => undefined);
    });
    expect(
      await runTool(waiting, ready(waiting, '{"text":"x"}'), options(stop.signal)),
    ).toMatchObject({ status: 'failed', reason: 'cancelled', message: 'The run was stopped.' });

    let ran = false;
    const never = echoTool(() => {
      ran = true;
      return Promise.resolve({ text: '', summary: '' });
    });
    expect(await runTool(never, ready(never, '{"text":"x"}'), options(stop.signal))).toMatchObject({
      reason: 'cancelled',
    });
    expect(ran).toBe(false);
  });
});

describe('the room a result has', () => {
  it('gives the tool the run’s room when it is less than its cap, and cuts to it', async () => {
    const seen: number[] = [];
    const tool = echoTool(({ text }, { maxChars }) => {
      seen.push(maxChars);
      return Promise.resolve({ text: text.repeat(10), summary: 'Echoed' });
    });
    const tight = await runTool(tool, ready(tool, '{"text":"word word "}'), {
      ...options(),
      maxChars: 60,
    });
    expect(tight).toMatchObject({ status: 'succeeded', cut: true });
    if (tight.status === 'succeeded') expect(tight.content.length).toBeLessThanOrEqual(60);
    await runTool(tool, ready(tool, '{"text":"x"}'), { ...options(), maxChars: 5_000 });
    expect(seen).toEqual([60, 200]);
  });
});

describe('describeCall', () => {
  const consequential = (describe: (text: string) => Promise<string>, timeoutMs = 1_000) =>
    echoTool(undefined, {
      name: 'save_note',
      permission: 'consequential',
      timeoutMs,
      describe: ({ text }) => describe(text),
    });

  it('gives the action in one line, cut short if it runs long', async () => {
    const tool = consequential((text) => Promise.resolve(`Save the note\n   "${text}"`));
    expect(await describeCall(tool, ready(tool, '{"text":"milk"}'), options())).toEqual({
      ok: true,
      action: 'Save the note "milk"',
    });
    const long = consequential(() => Promise.resolve('word '.repeat(200)));
    const described = await describeCall(long, ready(long, '{"text":"x"}'), options());
    expect(described.ok && described.action.length).toBe(600);
    expect(described.ok && described.action.endsWith('…')).toBe(true);
  });

  it('fails the call as a run would: in the tool’s words, or at its time limit', async () => {
    const nothing = consequential(() =>
      Promise.reject(
        new ToolError('There is nothing to do.', { data: { label: 'notes', text: 'a' } }),
      ),
    );
    const refused = await describeCall(nothing, ready(nothing, '{"text":"x"}'), options());
    expect(refused).toMatchObject({
      ok: false,
      outcome: { status: 'failed', reason: 'failed', message: 'There is nothing to do.' },
    });
    if (!refused.ok) {
      expect(refused.outcome.content).toBe(
        `The call failed: There is nothing to do.\n\n<<notes:${NONCE}>>\na\n<</notes:${NONCE}>>`,
      );
    }
    const slow = consequential(() => new Promise(() => undefined), 20);
    expect(await describeCall(slow, ready(slow, '{"text":"x"}'), options())).toMatchObject({
      ok: false,
      outcome: { reason: 'timeout', message: 'save_note took longer than its time limit.' },
    });
  });

  it('never asks the user to approve nothing', async () => {
    const blank = consequential(() => Promise.resolve(' \n '));
    const described = await describeCall(blank, ready(blank, '{"text":"x"}'), options());
    expect(described).toMatchObject({
      ok: false,
      outcome: { reason: 'failed', message: TOOL_FAILED },
    });
    expect(!described.ok && described.outcome.cause).toEqual(
      new Error('save_note described no action.'),
    );
  });
});

describe('failed calls the loop reports itself', () => {
  it('names the tools there are when a call names one there isn’t', () => {
    expect(unknownToolOutcome('weather', toolSet([echoTool()]))).toEqual({
      status: 'failed',
      reason: 'unknown_tool',
      message: 'There is no tool called "weather". The tools are: echo.',
      content: 'The call failed: There is no tool called "weather". The tools are: echo.',
      ms: 0,
    });
    expect(unknownToolOutcome('weather', toolSet([]))).toMatchObject({
      message: 'There is no tool called "weather". No tools are available.',
    });
  });

  it('asks for arguments that fit', () => {
    expect(badArgumentsOutcome('The arguments are not a JSON object.')).toMatchObject({
      reason: 'bad_arguments',
      content:
        'The call failed: The arguments are not a JSON object. Call it again with arguments ' +
        'that fit.',
    });
  });
});
