import { DocumentProblemError } from '@nexus/core';
import { parseDocument, type ParseRequest, type ParseResponse } from './parse';

/**
 * The document worker: it reads one file off the main thread, so a large or hostile file slows
 * only this worker, which the page ends once it answers or takes too long (`readDocument`).
 */

interface WorkerScope {
  onmessage: ((event: MessageEvent<ParseRequest>) => void) | null;
  postMessage(message: ParseResponse): void;
}

const scope = globalThis as unknown as WorkerScope;

scope.onmessage = ({ data }) => {
  parseDocument(data.type, data.bytes, {
    cMapUrl: data.cMapUrl,
    onProgress: (progress) => {
      scope.postMessage({ kind: 'progress', ...progress });
    },
  }).then(
    (document) => {
      scope.postMessage({ kind: 'done', document });
    },
    (error: unknown) => {
      if (error instanceof DocumentProblemError) {
        scope.postMessage({ kind: 'problem', problem: error.problem });
      } else {
        // The reader's own failure, such as a parser that didn't load; seen only in this
        // browser's console.
        console.error('The document reader failed:', error);
        scope.postMessage({ kind: 'failed' });
      }
    },
  );
};
