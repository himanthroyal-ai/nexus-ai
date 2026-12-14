import { describe, expect, it } from 'vitest';
import {
  organizationOf,
  recencyOf,
  scoreSources,
  siteKind,
  SOURCE_KIND_TRUST,
  SOURCE_KINDS,
  type SourceKind,
} from '../src';

const NOW = Date.UTC(2026, 11, 13);
/** The day `days` before now, `YYYY-MM-DD`. */
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString().slice(0, 10);

describe('siteKind', () => {
  it('tells kinds of site apart by their address alone', () => {
    const cases: [string, SourceKind][] = [
      ['https://www.nasa.gov/moon', 'official'],
      ['https://www.gov.uk/bank-holidays', 'official'],
      ['https://mausam.imd.gov.in/', 'official'],
      ['https://www.service-public.gouv.fr/', 'official'],
      ['https://www.gob.mx/', 'official'],
      ['https://www.mhlw.go.jp/', 'official'],
      ['https://uidai.nic.in/', 'official'],
      ['https://www.who.int/news', 'official'],
      ['https://ec.europa.eu/eurostat', 'official'],
      ['https://www.un.org/en/', 'official'],
      ['https://web.mit.edu/', 'academic'],
      ['https://www.ox.ac.uk/', 'academic'],
      ['https://www.iitb.ac.in/', 'academic'],
      ['https://arxiv.org/abs/2401.00001', 'academic'],
      ['https://www.nature.com/articles/x', 'academic'],
      ['https://en.wikipedia.org/wiki/Moon', 'reference'],
      ['https://hi.wikipedia.org/wiki/x', 'reference'],
      ['https://developer.mozilla.org/en-US/docs/Web', 'reference'],
      ['https://docs.python.org/3/', 'reference'],
      ['https://www.britannica.com/science/Moon', 'reference'],
      ['https://www.bbc.co.uk/news', 'news'],
      ['https://www.reuters.com/world/', 'news'],
      ['https://www.thehindu.com/news/', 'news'],
      ['https://timesofindia.indiatimes.com/india', 'news'],
      ['https://www.reddit.com/r/space/', 'forum'],
      ['https://old.reddit.com/r/space/', 'forum'],
      ['https://stackoverflow.com/questions/1', 'forum'],
      ['https://math.stackexchange.com/q/1', 'forum'],
      ['https://forum.example.com/t/1', 'forum'],
      ['https://x.com/someone/status/1', 'social'],
      ['https://www.youtube.com/watch?v=x', 'social'],
      ['https://medium.com/@someone/post', 'social'],
      ['https://someone.substack.com/p/post', 'social'],
      ['https://example.com/eclipse', 'other'],
      ['https://github.com/org/repo', 'other'],
      ['https://docs.google.com/document/d/x', 'other'],
      ['https://someone.github.io/docs/', 'other'],
    ];
    for (const [address, kind] of cases) {
      expect({ address, kind: siteKind(address) }).toEqual({ address, kind });
    }
  });

  it('isn’t fooled by a host that only looks like one it trusts', () => {
    for (const address of [
      'https://en.wikipedia.org.example.com/wiki/Moon',
      'https://evilwikipedia.org/',
      'https://gov.example.com/',
      'https://fakegov.uk/',
      'https://www.bbc.co.uk.example.com/',
      'https://edu.example.com/',
      'not an address',
    ]) {
      expect({ address, kind: siteKind(address) }).toEqual({ address, kind: 'other' });
    }
  });

  it('trusts each kind less than the one before it', () => {
    const trust = SOURCE_KINDS.map((kind) => SOURCE_KIND_TRUST[kind]);
    expect(trust).toEqual([...trust].sort((a, b) => b - a));
  });
});

describe('organizationOf', () => {
  it('names the organization a site belongs to', () => {
    expect(organizationOf('en.wikipedia.org')).toBe('wikipedia.org');
    expect(organizationOf('news.bbc.co.uk')).toBe('bbc.co.uk');
    expect(organizationOf('bbc.co.uk')).toBe('bbc.co.uk');
    expect(organizationOf('abc.net.au')).toBe('abc.net.au');
    expect(organizationOf('timesofindia.indiatimes.com')).toBe('indiatimes.com');
    expect(organizationOf('www3.nhk.or.jp')).toBe('nhk.or.jp');
    expect(organizationOf('sub.example.de')).toBe('example.de');
    expect(organizationOf('example.com')).toBe('example.com');
    expect(organizationOf('93.184.215.14')).toBe('93.184.215.14');
  });
});

describe('recencyOf', () => {
  it('halves a page’s recency over a time set by how fresh the question asks', () => {
    expect(recencyOf(daysAgo(0), NOW)).toBe(1);
    expect(recencyOf(daysAgo(730), NOW)).toBeCloseTo(0.625);
    expect(recencyOf(daysAgo(7), NOW, 'week')).toBeCloseTo(0.625);
    expect(recencyOf(daysAgo(3), NOW, 'day')).toBeLessThan(recencyOf(daysAgo(3), NOW, 'year'));
    expect(recencyOf(daysAgo(36_500), NOW)).toBeCloseTo(0.25);
  });

  it('counts a page without a date as neither, and less so for recent news', () => {
    expect(recencyOf(undefined, NOW)).toBe(0.5);
    expect(recencyOf('not a date', NOW)).toBe(0.5);
    expect(recencyOf(undefined, NOW, 'month')).toBe(0.35);
  });
});

describe('scoreSources', () => {
  const eclipse = (extra: string) =>
    `The total eclipse on 2 August 2027 lasts 6 min 23 s near Luxor in Egypt. ${extra}`;

  it('counts the other organizations that state the same figures', () => {
    const scores = scoreSources(
      [
        { url: 'https://www.bbc.co.uk/news/eclipse', text: eclipse('Crowds are expected.') },
        { url: 'https://www.reuters.com/science/eclipse', text: eclipse('Hotels are full.') },
        { url: 'https://www.bbc.co.uk/news/eclipse-travel', text: eclipse('Trains are busy.') },
        {
          url: 'https://someone.blogspot.com/eclipse',
          text: 'I think the eclipse comes in 2031 and lasts 4 minutes, says Luxor Tours.',
        },
      ],
      { now: NOW },
    );
    expect(scores.map((score) => [score.site, score.kind, score.agreeingSites])).toEqual([
      ['bbc.co.uk', 'news', 1],
      ['reuters.com', 'news', 1],
      ['bbc.co.uk', 'news', 1],
      ['someone.blogspot.com', 'social', 0],
    ]);
    // A news site that others back, undated: 0.5 × 0.75 + 0.2 × 0.5 + 0.3 × 0.5.
    expect(scores[0]?.score).toBe(0.625);
    // A blog no one backs: 0.5 × 0.3 + 0.2 × 0.5 + 0.3 × 0.
    expect(scores[3]?.score).toBe(0.25);
  });

  it('reads figures written in any script', () => {
    const scores = scoreSources(
      [
        {
          url: 'https://hi.wikipedia.org/wiki/x',
          text: 'पूर्ण सूर्य ग्रहण २ अगस्त २०२७ को लक्सर में ६ मिनट २३ सेकंड तक रहेगा।',
        },
        {
          url: 'https://www.nasa.gov/eclipse',
          text: 'The eclipse of 2 August 2027 lasts 6 min 23 s.',
        },
      ],
      { now: NOW },
    );
    expect(scores.map((score) => score.agreeingSites)).toEqual([1, 1]);
  });

  it('takes a capital for a name only inside a sentence', () => {
    // One figure in common, and three names: only where the names aren't sentences' first words.
    const scores = scoreSources(
      [
        {
          url: 'https://example.org/a',
          text: 'Totality crosses Luxor, Aswan and Hurghada in 2027.',
        },
        {
          url: 'https://example.net/b',
          text: 'Luxor sees it first. Aswan follows. Hurghada is last. All in 2027.',
        },
        { url: 'https://example.com/c', text: 'In 2027 it passes over Luxor, Aswan and Hurghada.' },
      ],
      { now: NOW },
    );
    expect(scores.map((score) => score.agreeingSites)).toEqual([1, 0, 1]);
  });

  it('counts agreement as neither for nor against when one organization is all there is', () => {
    const scores = scoreSources(
      [
        { url: 'https://en.wikipedia.org/wiki/A', text: eclipse('') },
        { url: 'https://hi.wikipedia.org/wiki/B', text: eclipse('') },
      ],
      { now: NOW },
    );
    // A reference site, undated, agreement unknown: 0.5 × 0.85 + 0.2 × 0.5 + 0.3 × 0.5.
    expect(scores.map((score) => [score.agreeingSites, score.score])).toEqual([
      [0, 0.675],
      [0, 0.675],
    ]);
  });

  it('ranks an official page above a post, and a new page above an old one for news', () => {
    const [official, post] = scoreSources(
      [
        { url: 'https://www.nasa.gov/eclipse', text: 'Eclipse.', publishedAt: daysAgo(3) },
        { url: 'https://x.com/someone/status/1', text: 'Eclipse!', publishedAt: daysAgo(3) },
      ],
      { now: NOW },
    );
    expect(official?.score).toBeGreaterThan(post?.score ?? 1);

    const [fresh, stale] = scoreSources(
      [
        { url: 'https://www.reuters.com/a', text: 'Update.', publishedAt: daysAgo(1) },
        { url: 'https://apnews.com/b', text: 'Update.', publishedAt: daysAgo(400) },
      ],
      { now: NOW, freshness: 'week' },
    );
    expect(fresh?.score).toBeGreaterThan(stale?.score ?? 1);
  });
});
