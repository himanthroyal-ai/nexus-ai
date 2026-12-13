import { injectionSignals } from '../security';
import { trimLines, type DocumentBlock } from './blocks';
import { chunkBlocks, type ChunkingOptions, type PreparedChunk } from './chunk';
import { detectLanguage } from './language';
import { inspectUntrusted } from './normalize';

/** A parsed document, ready to be indexed. */
export interface PreparedDocument {
  readonly chunks: readonly PreparedChunk[];
  /** An ISO 639-1 code, or null when unsure. */
  readonly language: string | null;
  /** The full-text search configuration for its passages. */
  readonly ftsConfig: string;
  readonly tokenCount: number;
  /** Hidden characters removed, and chat-template tokens defused (SECURITY §6.2). */
  readonly hiddenCharacters: number;
  readonly templateTokens: number;
  /** Passages that read like instructions to a model (SECURITY §6.4). */
  readonly flaggedChunks: number;
}

/**
 * Blocks from a parser, made into passages: their text normalized (hidden characters out,
 * template tokens defused), empty blocks dropped, the language detected and the passages cut.
 */
export function prepareDocument(
  blocks: readonly DocumentBlock[],
  options?: ChunkingOptions,
): PreparedDocument {
  let hiddenCharacters = 0;
  let templateTokens = 0;
  const clean = (text: string, code = false) => {
    const report = inspectUntrusted(text);
    hiddenCharacters += report.hidden;
    templateTokens += report.templateTokens;
    return code ? trimLines(report.text) : report.text.trim();
  };
  const normalized: DocumentBlock[] = [];
  for (const block of blocks) {
    if (block.kind === 'table') {
      const rows = block.rows.map((row) => row.map((cell) => clean(cell)));
      if (rows.some((row) => row.some((cell) => cell !== ''))) normalized.push({ ...block, rows });
    } else {
      const text = clean(block.text, block.kind === 'code');
      if (text !== '') normalized.push({ ...block, text });
    }
  }

  const sample = normalized
    .filter((block) => block.kind === 'paragraph' || block.kind === 'heading')
    .map((block) => block.text)
    .join('\n');
  const { language, ftsConfig } = detectLanguage(sample);
  const chunks = chunkBlocks(normalized, options);
  return {
    chunks,
    language,
    ftsConfig,
    tokenCount: chunks.reduce((sum, chunk) => sum + chunk.tokenCount, 0),
    hiddenCharacters,
    templateTokens,
    flaggedChunks: chunks.filter((chunk) => injectionSignals(chunk.content).length > 0).length,
  };
}
