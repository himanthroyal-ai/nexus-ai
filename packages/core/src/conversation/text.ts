const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The characters of `text` as a reader sees them, so a cut never splits an emoji or a syllable. */
export function graphemes(text: string): string[] {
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
