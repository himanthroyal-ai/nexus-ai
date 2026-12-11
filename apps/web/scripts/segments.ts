/**
 * Workaround for a Next.js 16.5 static-export bug on Windows.
 *
 * The client router prefetches route segments from flat files such as
 * `/__next.!KGFwcCk.__PAGE__.txt`. `next export` derives those names with `path.relative()`,
 * which yields backslashes on Windows, and then replaces only forward slashes — so on Windows
 * the files land in nested folders (`__next.!KGFwcCk/__PAGE__.txt`) and every prefetch 404s.
 * Linux builds (CI, deploys) are unaffected; there this step finds nothing to move.
 */

/**
 * Given an output-relative path with `/` separators, returns the flat path the client
 * requests, or `null` when the file is already where it belongs.
 */
export function flattenedSegmentPath(relativePath: string): string | null {
  const parts = relativePath.split('/');
  const start = parts.findIndex((part) => part.startsWith('__next.'));
  if (start === -1 || start === parts.length - 1) return null;
  return [...parts.slice(0, start), parts.slice(start).join('.')].join('/');
}
