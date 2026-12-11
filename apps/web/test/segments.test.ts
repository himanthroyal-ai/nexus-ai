import { describe, expect, it } from 'vitest';
import { flattenedSegmentPath } from '../scripts/segments.ts';

describe('flattenedSegmentPath', () => {
  it('flattens nested segment files at the root', () => {
    expect(flattenedSegmentPath('__next.!KGFwcCk/__PAGE__.txt')).toBe(
      '__next.!KGFwcCk.__PAGE__.txt',
    );
  });

  it('flattens nested segment files below a route folder', () => {
    expect(flattenedSegmentPath('_not-found/__next._not-found/__PAGE__.txt')).toBe(
      '_not-found/__next._not-found.__PAGE__.txt',
    );
  });

  it('handles several levels of nesting', () => {
    expect(flattenedSegmentPath('docs/__next.docs/a/@modal/__PAGE__.txt')).toBe(
      'docs/__next.docs.a.@modal.__PAGE__.txt',
    );
  });

  it('leaves files that are already flat or unrelated alone', () => {
    expect(flattenedSegmentPath('__next._tree.txt')).toBeNull();
    expect(flattenedSegmentPath('_not-found/__next._tree.txt')).toBeNull();
    expect(flattenedSegmentPath('index.html')).toBeNull();
    expect(flattenedSegmentPath('_next/static/chunks/a.js')).toBeNull();
  });
});
