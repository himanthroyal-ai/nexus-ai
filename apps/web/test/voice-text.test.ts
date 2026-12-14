import { MESSAGE_MAX_CHARS } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import { appendTranscript, speakableText, speechChunks } from '@/lib/voice/text';

describe('appendTranscript', () => {
  it('fills an empty draft, or follows what is there after one space', () => {
    expect(appendTranscript('', '  Hello there. ')).toBe('Hello there.');
    expect(appendTranscript('Draft so far  \n', 'and more.')).toBe('Draft so far and more.');
    expect(appendTranscript('Keep me', '   ')).toBe('Keep me');
  });

  it('stays within the message limit', () => {
    const long = 'a'.repeat(MESSAGE_MAX_CHARS - 3);
    expect(appendTranscript(long, 'word word')).toHaveLength(MESSAGE_MAX_CHARS);
  });
});

describe('speakableText', () => {
  it('reads the words, not the formatting', () => {
    const markdown = [
      '# Planning a trip',
      '',
      'Here is **what to pack** and _why_ [1]:',
      '',
      '- A rain jacket',
      '- Shoes [2, 3]',
      '1. Book the train',
      '> Pack light',
      '',
      '---',
    ].join('\n');
    expect(speakableText(markdown)).toBe(
      'Planning a trip. Here is what to pack and why: A rain jacket. Shoes. Book the train. ' +
        'Pack light.',
    );
  });

  it('leaves out code blocks and addresses, but keeps link words and inline code', () => {
    const markdown = [
      'Run `pnpm test` first, as [the guide](https://example.com/guide) says.',
      '```ts',
      'const secret = 1;',
      '```',
      'See https://example.com/a for more. ![A cat](https://example.com/cat.png)',
    ].join('\n');
    expect(speakableText(markdown)).toBe(
      'Run pnpm test first, as the guide says. Code block left out. See a link for more. A cat.',
    );
  });

  it('reads a table row by row, without its rule', () => {
    const markdown = '| City | Rain |\n| --- | :---: |\n| Pune | 72 mm |';
    expect(speakableText(markdown)).toBe('City, Rain. Pune, 72 mm.');
  });

  it('keeps underscores and stars inside words and sums', () => {
    expect(speakableText('Set max_file_size to 2 * 3 * 4.')).toBe(
      'Set max_file_size to 2 * 3 * 4.',
    );
  });

  it('leaves out an unclosed code block to the end', () => {
    expect(speakableText('Look:\n```\nnever closed\nstill code')).toBe(
      'Look: Code block left out.',
    );
  });
});

describe('speechChunks', () => {
  it('keeps sentences whole and joins short ones', () => {
    expect(speechChunks('One. Two! Three?', 10)).toEqual(['One. Two!', 'Three?']);
  });

  it('cuts a long sentence between words', () => {
    const chunks = speechChunks(`${'word '.repeat(30).trim()}.`, 40);
    expect(chunks.every((chunk) => chunk.length <= 40)).toBe(true);
    expect(chunks.join(' ')).toBe(`${'word '.repeat(30).trim()}.`);
  });

  it('gives nothing for nothing', () => {
    expect(speechChunks('')).toEqual([]);
  });
});
