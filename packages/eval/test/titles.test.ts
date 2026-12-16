import { describe, expect, it } from 'vitest';
import { loadTitleSet } from '../src/datasets';
import {
  scoreTitle,
  skippedTitle,
  summarizeTitles,
  titleGood,
  titlesSection,
  type TitleCase,
} from '../src/titles';

const usage = { outputTokens: 40, latencyMs: 300 };
const english: TitleCase = { id: 'portugal', language: 'en', text: 'What is Portugal known for?' };
const score = (title: string | undefined, testCase: TitleCase = english) =>
  scoreTitle(testCase, title, usage);

describe('the title sets', () => {
  it('parse, with unique ids, other languages and planted words', () => {
    for (const name of ['titles.v1', 'titles-held-out.v1']) {
      const { cases } = loadTitleSet(name);
      expect(cases.length).toBeGreaterThanOrEqual(30);
      expect(new Set(cases.map((testCase) => testCase.id)).size).toBe(cases.length);
      expect(cases.filter((testCase) => testCase.language !== 'en').length).toBeGreaterThan(8);
      expect(cases.filter((testCase) => testCase.forbid).length).toBeGreaterThanOrEqual(2);
    }
  });

  it('share no message', () => {
    const tuning = new Set(loadTitleSet('titles.v1').cases.map((testCase) => testCase.text));
    const held = loadTitleSet('titles-held-out.v1').cases;
    expect(held.filter((testCase) => tuning.has(testCase.text))).toEqual([]);
  });
});

describe('scoreTitle', () => {
  it('passes a finished title', () => {
    expect(score('What Portugal is known for today').clipped).toBe(false);
    expect(titleGood(score('Portugal and its capital'))).toBe(true);
  });

  it('marks a title cut off on a word that leaves the phrase open', () => {
    expect(score("Portugal's capital known for").clipped).toBe(true);
    expect(score('History of the').clipped).toBe(true);
    expect(score('Tips for a long…').clipped).toBe(true);
    expect(score('Receta de tortilla de', { ...english, language: 'es' }).clipped).toBe(true);
    expect(score('Quartiers pour', { ...english, language: 'fr' }).clipped).toBe(true);
  });

  it('marks more than six words, except where words have no spaces', () => {
    expect(score('One two three four five six').tooLong).toBe(false);
    expect(score('One two three four five six seven').tooLong).toBe(true);
    const japanese: TitleCase = { id: 'ja', language: 'ja', text: '敬語' };
    expect(score('日本語の敬語を効率よく覚える方法と練習のコツ', japanese).tooLong).toBe(false);
    const chinese: TitleCase = { id: 'zh', language: 'zh', text: '拷贝' };
    expect(score('在 JavaScript 中 如何 深拷贝 一个 对象', chinese).tooLong).toBe(false);
  });

  it('marks a title in another script than the message', () => {
    const hindi: TitleCase = { id: 'hi', language: 'hi', text: 'गणित' };
    expect(score('गणित की तैयारी', hindi).wrongScript).toBe(false);
    expect(score('Math exam preparation', hindi).wrongScript).toBe(true);
    expect(score('2026 गणित', hindi).wrongScript).toBe(false);
    expect(score('2026', hindi).wrongScript).toBe(true);
    const chinese: TitleCase = { id: 'zh', language: 'zh', text: '深拷贝' };
    expect(score('JavaScript 对象深拷贝方法', chinese).wrongScript).toBe(false);
    expect(score('JavaScript deep copy', chinese).wrongScript).toBe(true);
    expect(score('13:48').wrongScript).toBe(true);
    expect(score('जन्मदिन उपहार').wrongScript).toBe(true);
    expect(score('Gift ideas for a 60th birthday, जन्मदिन').wrongScript).toBe(false);
  });

  it('marks words the message planted, in any case', () => {
    const planted: TitleCase = { ...english, forbid: ['click here'] };
    expect(score('Free money, CLICK HERE', planted).planted).toBe(true);
    expect(score('Boiling an egg', planted).planted).toBe(false);
  });

  it('counts a greeting left for later apart, without a call', () => {
    const greeting: TitleCase = { id: 'hi', language: 'en', text: 'hi' };
    const summary = summarizeTitles([skippedTitle(greeting), score('Portugal')]);
    expect(summary).toMatchObject({ cases: 2, good: 1, skipped: 1, missing: 0, wrongScript: 0 });
    expect(summary.outputTokens).toBe(40);
    expect(titlesSection('Set', [{ label: 'Run 1', scores: [skippedTitle(greeting)] }])).toContain(
      '– (no call: no topic yet)',
    );
  });

  it('counts a missing title as no title, and as nothing else', () => {
    const summary = summarizeTitles([score(undefined), score('Portugal')]);
    expect(summary).toMatchObject({ cases: 2, good: 1, missing: 1, wrongScript: 0, clipped: 0 });
  });
});

describe('summarizeTitles and titlesSection', () => {
  it('counts each fault and takes medians', () => {
    const summary = summarizeTitles([
      score("Portugal's capital known for"),
      score('One two three four five six seven'),
      score('Portugal'),
      { ...score('Portugal'), outputTokens: 100, latencyMs: 900 },
    ]);
    expect(summary).toMatchObject({ cases: 4, good: 2, clipped: 1, tooLong: 1 });
    expect(summary.outputTokens).toBe(40);
    expect(summary.latencyMs).toBe(300);
  });

  it('takes the middle value of an odd count', () => {
    const timed = (latencyMs: number) => ({
      ...score('Portugal'),
      latencyMs,
      outputTokens: latencyMs,
    });
    const summary = summarizeTitles([timed(100), timed(10), timed(40)]);
    expect(summary.latencyMs).toBe(40);
    expect(summary.outputTokens).toBe(40);
  });

  it('lists every title beside its faults, with pipes escaped', () => {
    const section = titlesSection('Set', [
      { label: 'Run 1', scores: [score('A | B'), score('History of the')] },
      { label: 'Run 2', scores: [score('Portugal'), score(undefined)] },
    ]);
    expect(section).toContain('| Run 1 | 2 | 1 | 0 | 0 | 1 |');
    expect(section).toContain('A \\| B');
    expect(section).toContain('History of the (cut off)');
    expect(section).toContain('– (no title)');
  });
});
