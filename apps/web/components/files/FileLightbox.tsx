'use client';

import {
  type FileKind,
  TEXT_PREVIEW_LIMIT,
  delimiterFor,
  fileKind,
  formatBytes,
  textShape,
} from '@/lib/files';
import { RichText } from '@/lib/rich-text';
import { useSwipe } from '@/lib/use-swipe';
import { cn } from '@stoop/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface PreviewFile {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  /** A signed URL. Absent while it is still being fetched. */
  url?: string | undefined;
}

/**
 * A file, full size, over the conversation.
 *
 * One viewer for every kind rather than a link that hands the file to the
 * browser: opening a new tab loses the thread you were reading, and for the
 * two most common cases — a screenshot and a log — the answer is usually one
 * glance long.
 *
 * Paging with the arrow keys is the reason this takes a list rather than a
 * file: four screenshots posted together are read one after another, and going
 * back to the message between each one is the thing that makes people stop
 * looking.
 */
export function FileLightbox({
  files,
  index,
  onIndex,
  onClose,
}: {
  files: PreviewFile[];
  index: number;
  onIndex: (next: number) => void;
  onClose: () => void;
}) {
  const file = files[index];

  const step = useCallback(
    (by: number) => {
      if (files.length < 2) return;
      const next = (index + by + files.length) % files.length;
      onIndex(next);
    },
    [files.length, index, onIndex],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight') step(1);
      if (event.key === 'ArrowLeft') step(-1);
      // Tab stays inside while it is open: the page behind is covered.
      if (event.key === 'Tab') {
        const controls = Array.from(
          root.current?.querySelectorAll<HTMLElement>(
            'a[href], button:not([tabindex="-1"]), video, audio, iframe',
          ) ?? [],
        );
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, step]);

  // Focus starts on Close and goes back to the file that was opened.
  const root = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  // On a phone: swipe sideways for the next or previous file, down to close.
  useSwipe(root, {
    onSwipe: (direction) => {
      if (direction === 'left') step(1);
      else if (direction === 'right') step(-1);
      else if (direction === 'down') onClose();
    },
    follow: 'down',
    release: 'keep',
  });

  if (!file) return null;
  const kind = fileKind(file.mimeType, file.fileName);

  return (
    <div
      aria-label={`Preview of ${file.fileName}`}
      aria-modal="true"
      className="fixed inset-0 z-[60] flex touch-pinch-zoom flex-col bg-black/85 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
      ref={root}
      // biome-ignore lint/a11y/useSemanticElements: full-screen and themed black; focus is kept inside by hand (Tab, Escape).
      role="dialog"
    >
      {/*
        A button rather than a div with a click handler, so closing by clicking
        away is reachable from the keyboard too. It sits behind the content.
      */}
      <button
        aria-label="Close the file viewer"
        className="absolute inset-0 cursor-default"
        onClick={onClose}
        tabIndex={-1}
        type="button"
      />

      <div className="relative z-10 flex shrink-0 items-center gap-3 px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-bold text-sm text-white">{file.fileName}</span>
          <span className="text-white/70 text-xs">
            {formatBytes(file.sizeBytes)}
            {files.length > 1 ? ` · ${index + 1} of ${files.length}` : ''}
          </span>
        </div>

        <span className="flex-1" />

        {file.url ? (
          <a
            className="flex h-8 items-center rounded-md border border-white/25 px-3 pointer-coarse:h-10 font-bold text-white text-xs transition-colors duration-fast ease-out hover:bg-white/10"
            download={file.fileName}
            href={file.url}
            rel="noreferrer"
            target="_blank"
          >
            Download
          </a>
        ) : null}
        <button
          aria-label="Close"
          ref={closeButton}
          className="flex size-8 items-center justify-center rounded-md border border-white/25 text-white pointer-coarse:size-10 transition-colors duration-fast ease-out hover:bg-white/10"
          onClick={onClose}
          type="button"
        >
          ✕
        </button>
      </div>

      <div className="relative z-10 flex min-h-0 flex-1 items-center gap-2 px-4 pb-6">
        {files.length > 1 ? <Arrow direction="previous" onClick={() => step(-1)} /> : null}

        <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center">
          {file.url ? (
            <Body kind={kind} file={file} url={file.url} />
          ) : (
            <p className="text-sm text-white/70">Preparing the file…</p>
          )}
        </div>

        {files.length > 1 ? <Arrow direction="next" onClick={() => step(1)} /> : null}
      </div>
    </div>
  );
}

function Body({ kind, file, url }: { kind: FileKind; file: PreviewFile; url: string }) {
  if (kind === 'image') {
    return (
      <img
        alt={file.fileName}
        className="max-h-full max-w-full rounded-lg object-contain shadow-xl"
        src={url}
      />
    );
  }

  if (kind === 'video') {
    return (
      // biome-ignore lint/a11y/useMediaCaption: an uploaded video carries no caption track.
      <video
        className="max-h-full max-w-full rounded-lg shadow-xl"
        controls
        playsInline
        src={url}
      />
    );
  }

  if (kind === 'audio') {
    return (
      <div className="w-full max-w-xl rounded-xl bg-surface p-5 shadow-xl">
        <p className="mb-3 truncate font-bold text-primary text-sm">{file.fileName}</p>
        {/* biome-ignore lint/a11y/useMediaCaption: uploaded audio carries no caption track. */}
        <audio className="w-full" controls src={url} />
      </div>
    );
  }

  if (kind === 'pdf') {
    // An iframe, because every browser this runs in has a PDF viewer and none
    // of them can be driven from JavaScript. `title` is what a screen reader
    // announces for the frame.
    return (
      <iframe
        className="h-full w-full rounded-lg bg-white shadow-xl"
        src={url}
        title={file.fileName}
      />
    );
  }

  if (kind === 'text') return <TextBody file={file} url={url} />;

  return (
    <div className="rounded-xl bg-surface p-6 text-center shadow-xl">
      <p className="font-bold text-primary text-sm">No preview for this kind of file</p>
      <p className="mt-1 text-secondary text-xs">
        {file.fileName} · {formatBytes(file.sizeBytes)}
      </p>
      <a
        className="mt-4 inline-flex h-8 items-center rounded-md bg-accent px-3 font-bold text-on-accent text-xs"
        download={file.fileName}
        href={url}
        rel="noreferrer"
        target="_blank"
      >
        Download it
      </a>
    </div>
  );
}

/**
 * A text file, fetched rather than framed.
 *
 * Storage serves these with a type the browser would rather download than
 * render, and an iframe pointed at one produces a save dialog in the middle of
 * reading a thread. Fetching the bytes and printing them keeps it on the page.
 */
function TextBody({ file, url }: { file: PreviewFile; url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setText(null);
    setFailed(false);

    fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.text();
      })
      .then((body) => {
        if (!live) return;
        setTruncated(body.length > TEXT_PREVIEW_LIMIT);
        setText(body.slice(0, TEXT_PREVIEW_LIMIT));
      })
      .catch(() => live && setFailed(true));

    return () => {
      live = false;
    };
  }, [url]);

  if (failed) {
    return (
      <div className="rounded-xl bg-surface p-6 text-center shadow-xl">
        <p className="font-bold text-primary text-sm">This file could not be read</p>
        <a
          className="mt-3 inline-flex h-8 items-center rounded-md bg-accent px-3 font-bold text-on-accent text-xs"
          download={file.fileName}
          href={url}
          rel="noreferrer"
          target="_blank"
        >
          Download it instead
        </a>
      </div>
    );
  }

  const shape = textShape(file.fileName, file.mimeType);

  return (
    <div className="flex h-full w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-surface shadow-xl">
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {text === null ? (
          <p className="text-secondary text-sm">Loading…</p>
        ) : shape === 'csv' ? (
          <Table delimiter={delimiterFor(file.fileName)} text={text} />
        ) : shape === 'json' ? (
          <pre className="font-mono text-primary text-xs leading-relaxed">{prettyJson(text)}</pre>
        ) : shape === 'markdown' ? (
          <RichText body={text} className="text-[15px] text-primary leading-relaxed" />
        ) : (
          <pre className="font-mono text-primary text-xs leading-relaxed">{text}</pre>
        )}
      </div>
      {truncated ? (
        <p className="border-border-subtle border-t bg-subtle px-4 py-2 text-tertiary text-xs">
          Showing the first {Math.round(TEXT_PREVIEW_LIMIT / 1000)} KB. Download the file for the
          rest.
        </p>
      ) : null}
    </div>
  );
}

function Arrow({ direction, onClick }: { direction: 'previous' | 'next'; onClick: () => void }) {
  return (
    <button
      aria-label={direction === 'next' ? 'Next file' : 'Previous file'}
      className={cn(
        'flex size-10 shrink-0 items-center justify-center rounded-full border border-white/25',
        'text-lg text-white transition-colors duration-fast ease-out hover:bg-white/10',
      )}
      onClick={onClick}
      type="button"
    >
      {direction === 'next' ? '›' : '‹'}
    </button>
  );
}

/**
 * A delimited file as the table it is.
 *
 * Deliberately naive about quoting — enough to read a column, not enough to be
 * a CSV parser. A field containing the delimiter inside quotes is the one case
 * it handles, because an exported spreadsheet is full of them.
 */
function Table({ text, delimiter }: { text: string; delimiter: string }) {
  const rows = text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(0, 500)
    .map((line) => splitRow(line, delimiter));

  const [header, ...body] = rows;
  if (!header) return <p className="text-secondary text-sm">This file is empty.</p>;

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="bg-subtle">
          <tr>
            {header.map((cell, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a cell in a delimited file has no id, and repeated values are normal in a spreadsheet. The table is rebuilt from the file's text and never reorders.
              <th className="label-caps whitespace-nowrap px-2.5 py-2" key={`h${at}`}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {body.map((row, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a cell in a delimited file has no id, and repeated values are normal in a spreadsheet. The table is rebuilt from the file's text and never reorders.
            <tr key={`r${at}`}>
              {row.map((cell, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a cell in a delimited file has no id, and repeated values are normal in a spreadsheet. The table is rebuilt from the file's text and never reorders.
                <td className="whitespace-nowrap px-2.5 py-1.5 text-primary" key={`c${index}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function splitRow(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;

  for (let at = 0; at < line.length; at++) {
    const character = line[at];
    if (character === '"') {
      // A doubled quote inside a quoted field is one literal quote.
      if (quoted && line[at + 1] === '"') {
        current += '"';
        at++;
        continue;
      }
      quoted = !quoted;
      continue;
    }
    if (character === delimiter && !quoted) {
      out.push(current);
      current = '';
      continue;
    }
    current += character;
  }

  out.push(current);
  return out;
}

/** Indented JSON, or the original text when it is not JSON after all. */
function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
