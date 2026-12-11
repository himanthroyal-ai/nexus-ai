import { ChatModelError, type ChatChunk } from '@nexus/core';

/** Reads a model stream to the end: every chunk, and the ChatModelError it ended with, if any. */
export async function collect(
  stream: AsyncIterable<ChatChunk>,
): Promise<{ chunks: ChatChunk[]; error: ChatModelError | undefined }> {
  const chunks: ChatChunk[] = [];
  try {
    for await (const chunk of stream) chunks.push(chunk);
  } catch (error) {
    if (error instanceof ChatModelError) return { chunks, error };
    throw error;
  }
  return { chunks, error: undefined };
}

/** All the text of a stream's chunks. */
export function textOf(chunks: readonly ChatChunk[]): string {
  return chunks.map((chunk) => (chunk.type === 'text' ? chunk.text : '')).join('');
}
