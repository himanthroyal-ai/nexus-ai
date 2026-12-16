/**
 * Made on first use, not when the module loads: creating a segmenter loads Unicode data, which
 * took about 20 ms of the Worker's startup CPU (Phase 12), on requests that never cut text.
 */
let segmenter: Intl.Segmenter | undefined;

/** The characters of `text` as a reader sees them, so a cut never splits an emoji or a syllable. */
export function graphemes(text: string): string[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

/** The number of Unicode code points in `text` (a surrogate pair counts once). */
export function codePointCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    // The high half of a surrogate pair is skipped; its low half counts the pair.
    if (unit < 0xd800 || unit > 0xdbff) count += 1;
  }
  return count;
}
