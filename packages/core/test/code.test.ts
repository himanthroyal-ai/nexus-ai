import { describe, expect, it } from 'vitest';
import { codeBlocks, codeLanguage, explainCodeTool, outlineCode, runTool } from '../src';

const PYTHON = [
  'import os',
  '',
  'class Store:',
  '    def __init__(self, path):',
  '        self.path = path',
  '',
  '    def get(self, key):',
  '        # a comment at the start of a line',
  '        return os.environ.get(key)',
  '',
  'def main():',
  '    print(Store(".").get("HOME"))',
].join('\n');

const TYPESCRIPT = [
  "import { z } from 'zod';",
  '',
  'export interface Item {',
  '  readonly name: string;',
  '}',
  '',
  'export type Items = readonly Item[];',
  '',
  'export function total(items: Items): number {',
  "  const note = '}'; // a brace in a string and a comment: }",
  '  return items.length;',
  '}',
  '',
  'export const double = (n: number): number => n * 2;',
  '',
  'export class Basket {',
  '  private readonly items: Item[] = [];',
  '',
  '  add(item: Item): void {',
  '    if (item.name !== "") {',
  '      this.items.push(item);',
  '    }',
  '  }',
  '}',
].join('\n');

describe('codeBlocks', () => {
  it('finds fenced blocks with the word after the fence, closed or not', () => {
    const message = [
      'Why does this fail?',
      '```TS',
      'const a = 1;',
      '```',
      'and this:',
      '~~~python',
      'print(1)',
      '~~~',
      '````md',
      '```js',
      'inner()',
      '```',
      '````',
      '```',
      'left open',
    ].join('\n');
    expect(codeBlocks(message)).toEqual([
      { fence: 'ts', text: 'const a = 1;' },
      { fence: 'python', text: 'print(1)' },
      { fence: 'md', text: '```js\ninner()\n```' },
      { fence: undefined, text: 'left open' },
    ]);
  });

  it('takes a whole message that reads as code, and none that is prose', () => {
    expect(codeBlocks(PYTHON)).toEqual([{ fence: undefined, text: PYTHON }]);
    expect(codeBlocks('Can you explain what a closure is?\nThanks!')).toEqual([]);
    expect(codeBlocks('```\n\n```')).toEqual([]);
  });
});

describe('codeLanguage', () => {
  it('reads the fence first, and guesses from the code without one', () => {
    expect(codeLanguage({ fence: 'py', text: 'x = 1' })).toEqual({
      id: 'python',
      name: 'Python',
      named: true,
    });
    expect(codeLanguage({ fence: undefined, text: PYTHON })).toMatchObject({
      name: 'Python',
      named: false,
    });
    expect(codeLanguage({ fence: undefined, text: TYPESCRIPT })).toMatchObject({
      name: 'TypeScript',
    });
    expect(
      codeLanguage({ fence: undefined, text: 'package main\n\nfunc main() {\n\tx := 1\n}' }),
    ).toMatchObject({ name: 'Go' });
    expect(
      codeLanguage({ fence: undefined, text: 'SELECT name\nFROM users\nWHERE id = 1;' }),
    ).toMatchObject({ name: 'SQL' });
    expect(codeLanguage({ fence: undefined, text: '{"a": [1, 2]}' })).toMatchObject({
      name: 'JSON',
    });
    expect(codeLanguage({ fence: 'brainfuck', text: '++[>+<-]' })).toEqual({
      id: undefined,
      name: 'brainfuck',
      named: true,
    });
    expect(codeLanguage({ fence: undefined, text: 'hello there' })).toEqual({
      id: undefined,
      name: 'unknown',
      named: false,
    });
  });
});

describe('outlineCode', () => {
  it('outlines Python by indentation, with methods inside their class', () => {
    expect(outlineCode(PYTHON, 'python')).toEqual([
      { kind: 'class', name: 'Store', start: 3, end: 9 },
      { kind: 'method', name: '__init__', start: 4, end: 5 },
      { kind: 'method', name: 'get', start: 7, end: 9 },
      { kind: 'function', name: 'main', start: 11, end: 12 },
    ]);
  });

  it('outlines TypeScript by its braces, ignoring braces in strings and comments', () => {
    expect(outlineCode(TYPESCRIPT, 'typescript')).toEqual([
      { kind: 'interface', name: 'Item', start: 3, end: 5 },
      { kind: 'type', name: 'Items', start: 7, end: undefined },
      { kind: 'function', name: 'total', start: 9, end: 12 },
      { kind: 'function', name: 'double', start: 14, end: undefined },
      { kind: 'class', name: 'Basket', start: 16, end: 24 },
      { kind: 'method', name: 'add', start: 19, end: 23 },
    ]);
  });

  it('outlines Java, Go, Rust, Ruby and SQL', () => {
    const java = [
      'public class Greeter {',
      '  private final String name;',
      '  public static void main(String[] args) {',
      '    System.out.println("hi");',
      '  }',
      '  public List<String> names() {',
      '    return List.of(name);',
      '  }',
      '}',
    ].join('\n');
    expect(outlineCode(java, 'java')).toEqual([
      { kind: 'class', name: 'Greeter', start: 1, end: 9 },
      { kind: 'method', name: 'main', start: 3, end: 5 },
      { kind: 'method', name: 'names', start: 6, end: 8 },
    ]);
    const go = 'type Point struct {\n\tX int\n}\n\nfunc (p Point) Norm() float64 {\n\treturn 0\n}';
    expect(outlineCode(go, 'go')).toEqual([
      { kind: 'type', name: 'Point', start: 1, end: 3 },
      { kind: 'method', name: 'Norm', start: 5, end: 7 },
    ]);
    const rust = 'impl Point {\n    pub fn norm(&self) -> f64 {\n        0.0\n    }\n}';
    expect(outlineCode(rust, 'rust')).toEqual([
      { kind: 'impl', name: 'Point', start: 1, end: 5 },
      { kind: 'method', name: 'norm', start: 2, end: 4 },
    ]);
    const ruby = 'class Dog\n  def bark!\n    puts "woof"\n  end\nend';
    expect(outlineCode(ruby, 'ruby')).toEqual([
      { kind: 'class', name: 'Dog', start: 1, end: undefined },
      { kind: 'method', name: 'bark!', start: 2, end: undefined },
    ]);
    expect(outlineCode('select 1;\n\ninsert into t values (1);', 'sql')).toEqual([
      { kind: 'statement', name: 'select', start: 1, end: undefined },
      { kind: 'statement', name: 'insert', start: 3, end: undefined },
    ]);
    expect(outlineCode('anything', undefined)).toEqual([]);
  });
});

describe('explainCodeTool', () => {
  const run = async (sources: Parameters<typeof explainCodeTool>[0], json = '{}') => {
    const tool = explainCodeTool(sources);
    const call = tool.check(json);
    if (!call.ok) throw new Error(call.problem);
    return runTool(tool, call, {
      nonce: 'n0nce1234567890ab',
      signal: new AbortController().signal,
      now: () => new Date(),
    });
  };

  it('numbers the lines of each block, fenced as data, with an outline to point at', async () => {
    const message = `What do these do?\n\`\`\`python\n${PYTHON}\n\`\`\`\n\`\`\`\nSELECT name FROM users WHERE id = 1;\n\`\`\``;
    const outcome = await run({ message });
    if (outcome.status !== 'succeeded') throw new Error(outcome.message);
    expect(outcome.content).toContain(
      "Code from the user's latest message, with its lines numbered so you can point at them " +
        '("line 7", "lines 4–12", "block 2, line 3").',
    );
    expect(outcome.content).toContain(
      'Block 1 of 2: Python (named in its fence), 12 lines.\nOutline:\n' +
        '- lines 3–9: class Store\n  - lines 4–5: method __init__\n' +
        '  - lines 7–9: method get\n- lines 11–12: function main',
    );
    expect(outcome.content).toContain('Block 2 of 2: SQL (guessed from the code), 1 line.');
    expect(outcome.content).toContain(
      '<<code:n0nce1234567890ab>>\nBlock 1\n 1| import os\n 2| \n 3| class Store:',
    );
    expect(outcome.content).toContain(
      'Block 2\n1| SELECT name FROM users WHERE id = 1;\n<</code:n0nce1234567890ab>>',
    );
    expect(outcome.result.summary).toBe('Read 13 lines of Python, SQL');
  });

  it('reads one block when asked, or the previous answer', async () => {
    const message = '```js\nfirst()\n```\n```js\nsecond()\n```';
    const second = await run({ message }, '{"block":2}');
    expect(second).toMatchObject({ status: 'succeeded' });
    if (second.status === 'succeeded') {
      expect(second.content).toContain('Block 2 of 2: JavaScript');
      expect(second.content).not.toContain('first()');
    }
    const answer = await run(
      { message: 'Explain line 2', lastAnswer: `Here:\n\`\`\`ts\n${TYPESCRIPT}\n\`\`\`` },
      '{"from":"last_answer"}',
    );
    expect(answer).toMatchObject({ status: 'succeeded' });
    if (answer.status === 'succeeded') {
      expect(answer.content).toContain('Code from your previous answer');
      expect(answer.content).toContain('The code: TypeScript (named in its fence), 24 lines.');
    }
  });

  it('says when there is no such code', async () => {
    expect(await run({ message: 'What is a monad?' })).toMatchObject({
      status: 'failed',
      message: "There is no code in the user's latest message.",
    });
    expect(await run({ message: 'Hi' }, '{"from":"last_answer"}')).toMatchObject({
      message: 'There is no code in your previous answer.',
    });
    expect(await run({ message: '```js\nx()\n```' }, '{"block":3}')).toMatchObject({
      message: "The user's latest message has 1 code block, not 3.",
    });
  });

  it('shows at most 300 lines of a block, and says so', async () => {
    const long = Array.from({ length: 320 }, (_, i) => `x${String(i)} = ${String(i)}`).join('\n');
    const outcome = await run({ message: `\`\`\`python\n${long}\n\`\`\`` });
    if (outcome.status !== 'succeeded') throw new Error(outcome.message);
    expect(outcome.content).toContain('320 lines, of which the first 300 are shown.');
    expect(outcome.content).toContain('300| x299 = 299');
    expect(outcome.content).not.toContain('x300 = 300');
  });
});
