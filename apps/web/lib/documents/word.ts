import { DocumentProblemError, htmlBlocks, zipProblem, type DocumentBlock } from '@nexus/core';
import mammoth from 'mammoth';

/**
 * Word files, read with mammoth in the document worker (ARCHITECTURE §5.2). Its zip directory is
 * checked first (SECURITY §4): macros, encrypted parts and zip bombs are refused before anything
 * is unzipped. mammoth makes HTML of the headings, lists and tables, which become blocks; images
 * are left out unread, and nothing outside the file is ever opened.
 */
export async function readWord(buffer: ArrayBuffer): Promise<DocumentBlock[]> {
  const problem = zipProblem(new Uint8Array(buffer));
  if (problem) throw new DocumentProblemError(problem);
  // Browsers run mammoth's build that reads `arrayBuffer`; Node, where the tests run, `buffer`.
  const input = { arrayBuffer: buffer, buffer };
  let html: string;
  try {
    const result = await mammoth.convertToHtml(input, {
      externalFileAccess: false,
      convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: '' })),
    });
    html = result.value;
  } catch {
    throw new DocumentProblemError('unreadable');
  }
  return htmlBlocks(html);
}
