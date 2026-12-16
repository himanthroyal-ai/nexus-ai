import { describe, expect, it } from 'vitest';
import { loadSignalSet } from '../src/datasets';
import { scoreSignals, signalsSection, summarizeSignals, type SignalScore } from '../src/signals';

/*
 * The memory quick check in other languages (Phase 12, task 9). The check is offline, so CI runs
 * every labelled set: a weaker pattern, or one that starts firing on ordinary messages, shows
 * here before a person's lasting fact goes unremembered or every turn costs a model call.
 */

/** What each set got wrong when measured (reports/memory-signals-after-2026-12-16.md). */
const KNOWN: Record<string, { readonly missed: string[]; readonly needless: string[] }> = {
  'memory-signals.v1': { missed: [], needless: [] },
  'memory-signals-held-out.v1': { missed: ['నేను టీచర్‌ని.'], needless: [] },
  // "My dog won't eat" and "I'm working on a React project" go through as their English
  // versions do ("my dog", "I work"): the check errs towards yes, and the model decides.
  'memory-signals-trigger-words.v1': {
    missed: [],
    needless: [
      'Mi perro no come, ¿qué hago?',
      'Je travaille sur un projet React, comment ajouter un routeur ?',
    ],
  },
  'memory-signals-trigger-words-held-out.v1': {
    missed: ['Je suis végétalienne.', 'Antworte bitte immer auf Englisch.'],
    needless: [],
  },
};

const sets = Object.keys(KNOWN).map((name) => [name, loadSignalSet(name)] as const);

describe('the quick-check sets', () => {
  it('hold no message twice, in one set or across them', () => {
    const texts = sets.flatMap(([, set]) => set.cases.map((item) => item.text.toLowerCase()));
    expect(new Set(texts).size).toBe(texts.length);
  });

  it('give every language of the first two sets messages on both sides', () => {
    for (const [name, set] of sets.slice(0, 2)) {
      for (const language of new Set(set.cases.map((item) => item.language))) {
        const ofLanguage = set.cases.filter((item) => item.language === language);
        expect(new Set(ofLanguage.map((item) => item.signal)).size, `${name}, ${language}`).toBe(2);
      }
    }
  });
});

describe.each(sets)('the quick check on %s', (name, set) => {
  const scores = scoreSignals(set);
  const known = KNOWN[name] ?? { missed: [], needless: [] };

  it('misses and lets through only what it did when measured', () => {
    const missed = scores.filter((s) => s.signal && s.fired === null).map((s) => s.text);
    const needless = scores.filter((s) => !s.signal && s.fired !== null).map((s) => s.text);
    expect(missed).toEqual(known.missed);
    expect(needless).toEqual(known.needless);
  });
});

const score = (fields: Partial<SignalScore>): SignalScore => ({
  language: 'es',
  text: 'Soy de Bogotá.',
  signal: true,
  fired: 'about_me',
  ...fields,
});

describe('summarizeSignals', () => {
  it('counts what was caught of the messages worth remembering, and the needless calls', () => {
    expect(
      summarizeSignals([
        score({}),
        score({ text: 'Vivo en Lima.', fired: null }),
        score({ text: '¿Qué hora es?', signal: false, fired: null }),
        score({ text: 'Mi perro no come.', signal: false, fired: 'about_me' }),
      ]),
    ).toEqual({ worth: 2, caught: 1, notWorth: 2, needless: 1 });
  });
});

describe('signalsSection', () => {
  it('gives each language a row, the totals, and every message it got wrong', () => {
    const section = signalsSection('Held out', 'Never tuned on.', [
      score({}),
      score({ language: 'fr', text: 'Je suis infirmière.', fired: null }),
      score({ language: 'fr', text: 'Quelle heure est-il ?', signal: false, fired: 'asked' }),
    ]);
    expect(section).toContain('| es | 1/1 (100.0%) | 0/0 |');
    expect(section).toContain('| fr | 0/1 (0.0%) | 1/1 (100.0%) |');
    expect(section).toContain('| All | 1/2 (50.0%) | 1/1 (100.0%) |');
    expect(section).toContain('### Wrong (2)');
    expect(section).toContain('- fr, “Je suis infirmière.”: missed.');
    expect(section).toContain('- fr, “Quelle heure est-il ?”: let through (asked).');
  });

  it('says so when nothing was wrong', () => {
    expect(signalsSection('Tuning', 'Tuned on.', [score({})])).toContain('### Wrong (0)\n\nNone.');
  });
});
