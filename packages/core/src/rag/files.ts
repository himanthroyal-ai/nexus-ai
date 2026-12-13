import {
  DOCUMENT_LIMITS,
  DOCUMENT_TYPES,
  type DocumentMimeType,
  type DocumentProblem,
} from '@nexus/shared';

/**
 * Checks on a file before anything reads it (SECURITY §4): its extension, the type the browser
 * declared, and its first bytes. A Word file's zip directory is checked too, for macros and for
 * its size once unzipped. The browser runs them before parsing; the API, on what arrived.
 */

/** A file that can't be added, and why (`DOCUMENT_PROBLEMS` holds what to tell the person). */
export class DocumentProblemError extends Error {
  readonly problem: DocumentProblem;

  constructor(problem: DocumentProblem) {
    super(`Document refused: ${problem}`);
    this.name = 'DocumentProblemError';
    this.problem = problem;
  }
}

/** How many of a file's first bytes `contentProblem` looks at. */
export const SNIFF_BYTES = 4096;

const WORD: DocumentMimeType =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const TYPES = Object.entries(DOCUMENT_TYPES) as [
  DocumentMimeType,
  (typeof DOCUMENT_TYPES)[DocumentMimeType],
][];

/** The type a file name says, by its extension; undefined for a type NEXUS doesn't read. */
export function documentTypeOf(name: string): DocumentMimeType | undefined {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return undefined;
  const extension = name.slice(dot).toLowerCase();
  return TYPES.find(([, { extensions }]) =>
    (extensions as readonly string[]).includes(extension),
  )?.[0];
}

/** Whether a declared type fits: one browsers give for this type, or none at all. */
export function declaredTypeFits(type: DocumentMimeType, declared: string): boolean {
  const base = (declared.split(';')[0] ?? '').trim().toLowerCase();
  return (
    base === '' ||
    base === 'application/octet-stream' ||
    (DOCUMENT_TYPES[type].declared as readonly string[]).includes(base)
  );
}

/** What a file's name, size and declared type rule out, before its contents are read. */
export function fileProblem(file: {
  readonly name: string;
  readonly size: number;
  readonly type: string;
}): DocumentProblem | undefined {
  const type = documentTypeOf(file.name);
  if (!type) return 'unsupported_type';
  if (file.size === 0) return 'empty';
  if (file.size > DOCUMENT_LIMITS.maxFileBytes) return 'too_large';
  return declaredTypeFits(type, file.type) ? undefined : 'type_mismatch';
}

type Signature = 'executable' | 'archive' | 'zip' | 'old_office';

/** First bytes that name a format, at an offset. */
const SIGNATURES: readonly {
  readonly kind: Signature;
  readonly bytes: readonly number[];
  readonly offset?: number;
}[] = [
  // Programs: Linux (ELF), macOS (Mach-O, and universal ones, which Java classes share) and
  // WebAssembly. Windows programs ("MZ") are judged separately: those letters can start text.
  { kind: 'executable', bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { kind: 'executable', bytes: [0xfe, 0xed, 0xfa, 0xce] },
  { kind: 'executable', bytes: [0xfe, 0xed, 0xfa, 0xcf] },
  { kind: 'executable', bytes: [0xce, 0xfa, 0xed, 0xfe] },
  { kind: 'executable', bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { kind: 'executable', bytes: [0xca, 0xfe, 0xba, 0xbe] },
  { kind: 'executable', bytes: [0x00, 0x61, 0x73, 0x6d] },
  // Zip, which Word files are; then archives: an empty or split zip, RAR, 7-Zip, gzip, xz,
  // Zstandard and tar.
  { kind: 'zip', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { kind: 'archive', bytes: [0x50, 0x4b, 0x05, 0x06] },
  { kind: 'archive', bytes: [0x50, 0x4b, 0x07, 0x08] },
  { kind: 'archive', bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
  { kind: 'archive', bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
  { kind: 'archive', bytes: [0x1f, 0x8b] },
  { kind: 'archive', bytes: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00] },
  { kind: 'archive', bytes: [0x28, 0xb5, 0x2f, 0xfd] },
  { kind: 'archive', bytes: [0x75, 0x73, 0x74, 0x61, 0x72], offset: 257 },
  // Old Office files (.doc, .xls), which locked new ones are too.
  { kind: 'old_office', bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] },
];

const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

function matchesAt(bytes: Uint8Array, expected: readonly number[], offset: number): boolean {
  return expected.every((byte, index) => bytes[offset + index] === byte);
}

function signatureOf(head: Uint8Array): Signature | undefined {
  // A Windows program's header holds zero bytes straight after "MZ"; text doesn't.
  if (matchesAt(head, [0x4d, 0x5a], 0) && head.subarray(2, 64).includes(0)) return 'executable';
  return SIGNATURES.find(({ bytes, offset = 0 }) => matchesAt(head, bytes, offset))?.kind;
}

/** Whether the PDF header starts within the first 1024 bytes, where readers look for it. */
function hasPdfHeader(head: Uint8Array): boolean {
  const limit = Math.min(head.length, 1024) - PDF_HEADER.length;
  for (let offset = 0; offset <= limit; offset += 1) {
    if (matchesAt(head, PDF_HEADER, offset)) return true;
  }
  return false;
}

/** A byte order mark for UTF-16, whose text holds zero bytes. */
function hasUtf16Mark(head: Uint8Array): boolean {
  return matchesAt(head, [0xff, 0xfe], 0) || matchesAt(head, [0xfe, 0xff], 0);
}

/** What a file's first bytes (`SNIFF_BYTES` of them) show is wrong for its type, if anything. */
export function contentProblem(
  type: DocumentMimeType,
  head: Uint8Array,
): DocumentProblem | undefined {
  const signature = signatureOf(head);
  if (signature === 'executable') return 'executable';
  if (type === 'application/pdf') {
    if (hasPdfHeader(head)) return undefined;
    return signature === 'archive' || signature === 'zip' ? 'archive' : 'type_mismatch';
  }
  if (type === WORD) {
    if (signature === 'zip') return undefined;
    if (signature === 'old_office') return 'old_word';
    return signature === 'archive' ? 'archive' : 'type_mismatch';
  }
  // Text, Markdown and CSV.
  if (signature === 'zip' || signature === 'archive') return 'archive';
  if (signature === 'old_office' || matchesAt(head, PDF_HEADER, 0)) return 'type_mismatch';
  return !hasUtf16Mark(head) && head.includes(0) ? 'not_text' : undefined;
}

/** More entries than any Word file has: a sign of a zip built to exhaust whoever opens it. */
const MAX_ZIP_ENTRIES = 5000;
const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;

/**
 * What a Word file's zip directory shows is wrong, if anything: no Word document inside, macros,
 * encrypted parts, or more than `maxDocxUnzippedBytes` once unzipped (a zip bomb). Sizes are as
 * the directory declares them; the parser runs where a lie can only cost the person's own tab.
 */
export function zipProblem(bytes: Uint8Array): DocumentProblem | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The directory's end record: 22 bytes, then a comment of up to 65,535.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (view.getUint32(at, true) === END_OF_DIRECTORY) {
      end = at;
      break;
    }
  }
  if (end < 0) return 'unreadable';
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const offset = view.getUint32(end + 16, true);
  // Zip64 marks these fields; no Word file within the size limit needs it.
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) return 'unreadable';
  if (count > MAX_ZIP_ENTRIES) return 'too_large_unzipped';
  if (offset + size > end) return 'unreadable';

  const names = new Set<string>();
  let unzipped = 0;
  let position = offset;
  for (let index = 0; index < count; index += 1) {
    if (position + 46 > end || view.getUint32(position, true) !== DIRECTORY_ENTRY) {
      return 'unreadable';
    }
    const flags = view.getUint16(position + 8, true);
    const uncompressed = view.getUint32(position + 24, true);
    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    if ((flags & 1) !== 0) return 'protected';
    unzipped += uncompressed;
    if (unzipped > DOCUMENT_LIMITS.maxDocxUnzippedBytes) return 'too_large_unzipped';
    // Part names are ASCII in Word files; others only need to be told apart.
    let name = '';
    for (const byte of bytes.subarray(position + 46, position + 46 + nameLength)) {
      name += String.fromCharCode(byte);
    }
    names.add(name.toLowerCase());
    position += 46 + nameLength + extraLength + commentLength;
  }
  if ([...names].some((name) => name.endsWith('vbaproject.bin'))) return 'macros';
  return names.has('word/document.xml') && names.has('[content_types].xml')
    ? undefined
    : 'type_mismatch';
}
