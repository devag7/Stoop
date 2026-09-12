/**
 * What a file is, for the purpose of showing it.
 *
 * The decision is made from the MIME type first and the extension second.
 * Browsers and upload clients disagree about types constantly — a `.md` file
 * arrives as `text/markdown`, `application/octet-stream` or an empty string
 * depending on the operating system — and a preview that only trusts the type
 * shows a download card for half the text files people post.
 */

export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'archive' | 'other';

/** Text-ish extensions, for the files whose type arrives wrong or missing. */
const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'log',
  'csv',
  'tsv',
  'json',
  'jsonl',
  'yaml',
  'yml',
  'toml',
  'ini',
  'env',
  'xml',
  'html',
  'css',
  'scss',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'c',
  'h',
  'cpp',
  'cs',
  'php',
  'sh',
  'bash',
  'zsh',
  'sql',
  'diff',
  'patch',
]);

const ARCHIVE_EXTENSIONS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar']);

/** The text types that are not `text/*`. */
const TEXT_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/x-yaml',
  'application/yaml',
  'application/javascript',
  'application/x-sh',
  'application/sql',
]);

export function extensionOf(fileName: string): string {
  const at = fileName.lastIndexOf('.');
  if (at <= 0 || at === fileName.length - 1) return '';
  return fileName.slice(at + 1).toLowerCase();
}

export function fileKind(mimeType: string, fileName: string): FileKind {
  const type = mimeType.toLowerCase();
  const extension = extensionOf(fileName);

  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type === 'application/pdf' || extension === 'pdf') return 'pdf';
  if (type.startsWith('text/') || TEXT_TYPES.has(type)) return 'text';

  // The type said nothing useful. Fall back to what the name says.
  if (TEXT_EXTENSIONS.has(extension)) return 'text';
  if (ARCHIVE_EXTENSIONS.has(extension)) return 'archive';
  if (extension === 'svg') return 'image';
  return 'other';
}

/** Whether this is something the browser can put on screen without help. */
export function canPreview(kind: FileKind): boolean {
  return kind !== 'archive' && kind !== 'other';
}

/**
 * How much of a text file to fetch for a preview.
 *
 * A log somebody drops into a channel can be tens of megabytes, and pulling all
 * of it to show the first screenful would spend the reader's bandwidth on text
 * nobody scrolls to. The viewer says plainly when it has truncated.
 */
export const TEXT_PREVIEW_LIMIT = 200_000;

/**
 * Which of the text shapes this is.
 *
 * All three are `text/*` to a browser and all three read badly as raw
 * characters: a spreadsheet exported as CSV is columns, an API response is
 * nested, and a README is prose with structure. The viewer draws each the way
 * it is meant to be read.
 */
export function textShape(
  fileName: string,
  mimeType: string,
): 'csv' | 'json' | 'markdown' | 'plain' {
  const extension = extensionOf(fileName);
  const type = mimeType.toLowerCase();
  if (extension === 'csv' || extension === 'tsv' || type === 'text/csv') return 'csv';
  if (extension === 'json' || extension === 'jsonl' || type.includes('json')) return 'json';
  if (extension === 'md' || extension === 'markdown' || type === 'text/markdown') return 'markdown';
  return 'plain';
}

/** The separator a delimited file uses, from its name. */
export function delimiterFor(fileName: string): string {
  return extensionOf(fileName) === 'tsv' ? '\t' : ',';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * A short label for the corner of a file card — "PDF", "ZIP", "FILE".
 *
 * The extension rather than the MIME type: `application/vnd.openxmlformats-
 * officedocument.wordprocessingml.document` is not a label, and "DOCX" is.
 */
export function fileBadge(fileName: string, mimeType: string): string {
  const extension = extensionOf(fileName);
  if (extension) return extension.slice(0, 4).toUpperCase();
  const subtype = mimeType.split('/')[1] ?? '';
  return (subtype || 'file').slice(0, 4).toUpperCase();
}
