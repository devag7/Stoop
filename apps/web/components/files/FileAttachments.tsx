'use client';

import type { PreviewFile } from '@/components/files/FileLightbox';
import { fileBadge, fileKind, formatBytes } from '@/lib/files';
import { cn } from '@sprintwire/ui';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// The viewer opens on a click, so it loads on a click.
const FileLightbox = dynamic(
  () => import('@/components/files/FileLightbox').then((m) => m.FileLightbox),
  { ssr: false },
);

export interface AttachedFile {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedById?: string | null;
}

export interface FileAttachmentsProps {
  files: AttachedFile[] | undefined;
  /** id → signed URL, fetched once for everything on screen. */
  urls?: Map<string, string>;
  currentUserId?: string | undefined;
  /** Omitted where renaming is not offered — a read-only thread view, say. */
  onRename?: (id: string, fileName: string) => void;
  onRemove?: (id: string) => void;
  className?: string;
}

/**
 * Files on a message, shown rather than listed.
 *
 * A picture posted in a channel is the message; a row saying `screenshot.png ·
 * 402 KB` makes the reader click to find out what was said. So images and video
 * are rendered where they were posted, audio gets a player, and everything else
 * gets a card that opens the viewer — which can show a PDF or a log without
 * leaving the conversation.
 *
 * Rename and remove are offered on the person's own files. They are the two
 * things people actually want from a file already posted: a screenshot named
 * `Screenshot 2026-09-12 at 14.22.31.png`, and a file posted to the wrong
 * channel.
 */
export function FileAttachments({
  files,
  urls,
  currentUserId,
  onRename,
  onRemove,
  className,
}: FileAttachmentsProps) {
  const [openAt, setOpenAt] = useState<number | null>(null);

  if (!files || files.length === 0) return null;

  const previewable: PreviewFile[] = files.map((file) => ({
    id: file.id,
    fileName: file.fileName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    url: urls?.get(file.id),
  }));

  return (
    <div className={cn('mt-1.5 flex flex-col gap-1.5', className)}>
      {files.map((file, index) => {
        const kind = fileKind(file.mimeType, file.fileName);
        const url = urls?.get(file.id);
        const mine = Boolean(currentUserId && file.uploadedById === currentUserId);

        const actions = (
          <FileActions
            canEdit={mine}
            file={file}
            url={url}
            {...(onRename ? { onRename } : {})}
            {...(onRemove ? { onRemove } : {})}
          />
        );

        if (kind === 'image' && url) {
          return (
            <figure className="group/file relative w-fit max-w-md" key={file.id}>
              <button
                className="block overflow-hidden rounded-xl border border-border-subtle bg-sunken"
                onClick={() => setOpenAt(index)}
                title={`${file.fileName} · ${formatBytes(file.sizeBytes)}`}
                type="button"
              >
                <img
                  alt={file.fileName}
                  className="max-h-72 w-auto max-w-full object-contain"
                  src={url}
                />
              </button>
              <figcaption className="mt-1 flex items-center gap-2 text-tertiary text-xs">
                <span className="max-w-60 truncate">{file.fileName}</span>
                <span className="shrink-0">{formatBytes(file.sizeBytes)}</span>
                {actions}
              </figcaption>
            </figure>
          );
        }

        if (kind === 'video' && url) {
          return (
            <figure className="group/file w-fit max-w-md" key={file.id}>
              {/* biome-ignore lint/a11y/useMediaCaption: an uploaded video carries no caption track. */}
              <video
                className="max-h-72 w-full rounded-xl border border-border-subtle bg-black"
                controls
                preload="metadata"
                src={url}
              />
              <figcaption className="mt-1 flex items-center gap-2 text-tertiary text-xs">
                <span className="max-w-60 truncate">{file.fileName}</span>
                <span className="shrink-0">{formatBytes(file.sizeBytes)}</span>
                {actions}
              </figcaption>
            </figure>
          );
        }

        if (kind === 'audio' && url) {
          return (
            <div
              className="group/file flex w-full max-w-md items-center gap-3 rounded-xl border border-border-subtle bg-surface p-2.5"
              key={file.id}
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold text-primary text-xs">{file.fileName}</p>
                {/* biome-ignore lint/a11y/useMediaCaption: uploaded audio carries no caption track. */}
                <audio className="mt-1.5 w-full" controls preload="metadata" src={url} />
              </div>
              {actions}
            </div>
          );
        }

        return (
          <div
            className="group/file flex w-full max-w-md items-center gap-2.5 rounded-xl border border-border-subtle bg-surface p-2.5 transition-colors duration-fast ease-out hover:border-border-default"
            key={file.id}
          >
            <span
              aria-hidden="true"
              className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-hover font-black text-[10px] text-secondary"
            >
              {fileBadge(file.fileName, file.mimeType)}
            </span>

            <button
              className="min-w-0 flex-1 text-left"
              disabled={!url}
              onClick={() => setOpenAt(index)}
              type="button"
            >
              <span className="block truncate font-bold text-primary text-xs hover:underline">
                {file.fileName}
              </span>
              <span className="block text-tertiary text-[11px]">
                {formatBytes(file.sizeBytes)}
                {url ? '' : ' · preparing'}
              </span>
            </button>

            {actions}
          </div>
        );
      })}

      {openAt !== null ? (
        <FileLightbox
          files={previewable}
          index={openAt}
          onClose={() => setOpenAt(null)}
          onIndex={setOpenAt}
        />
      ) : null}
    </div>
  );
}

/**
 * What can be done with one file.
 *
 * Kept to a menu behind one button: a row of four controls beside every
 * attachment competes with the message for attention, and three of the four are
 * wanted once a month.
 */
function FileActions({
  file,
  url,
  canEdit,
  onRename,
  onRemove,
}: {
  file: AttachedFile;
  url: string | undefined;
  canEdit: boolean;
  onRename?: (id: string, fileName: string) => void;
  onRemove?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [draft, setDraft] = useState(file.fileName);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  /**
   * The menu is drawn into the body, not beside its button.
   *
   * The timeline scrolls, so an absolutely positioned menu is clipped by it —
   * a file near the bottom of a conversation showed half a menu with its own
   * scrollbar. Measuring the trigger and rendering `fixed` puts the menu over
   * everything, which is what a menu is.
   */
  const place = useCallback(() => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    // Right-aligned to the trigger, and flipped above it when there is no room
    // below — the composer sits at the bottom of every channel.
    const below = window.innerHeight - rect.bottom;
    setAt({
      top: below < MENU_MAX_HEIGHT ? rect.top - MENU_MAX_HEIGHT - 4 : rect.bottom + 4,
      left: Math.max(8, rect.right - MENU_WIDTH),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (root.current?.contains(target) || menu.current?.contains(target)) return;
      setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    // Both capture the case where the page moves under an open menu.
    function reposition() {
      place();
    }

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open, place]);

  if (renaming) {
    return (
      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          const next = draft.trim();
          if (next && next !== file.fileName) onRename?.(file.id, next);
          setRenaming(false);
        }}
      >
        <input
          aria-label={`New name for ${file.fileName}`}
          className="h-7 w-48 rounded-md border border-border-accent bg-surface px-2 text-primary text-xs outline-none"
          maxLength={255}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setRenaming(false);
          }}
          ref={(element) => element?.focus()}
          value={draft}
        />
        <button
          className="h-7 rounded-md bg-accent px-2 font-bold text-[11px] text-on-accent"
          type="submit"
        >
          Save
        </button>
        <button
          className="h-7 rounded-md px-1.5 text-[11px] text-tertiary hover:text-secondary"
          onClick={() => setRenaming(false)}
          type="button"
        >
          Cancel
        </button>
      </form>
    );
  }

  return (
    <div className="relative shrink-0" ref={root}>
      <button
        aria-expanded={open}
        aria-label={`Actions for ${file.fileName}`}
        className={cn(
          'flex size-7 items-center justify-center rounded-md text-tertiary',
          'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
          // Quiet until the file is pointed at, like every other per-item
          // control in the timeline.
          open ? 'opacity-100' : 'opacity-0 focus-visible:opacity-100 group-hover/file:opacity-100',
        )}
        onClick={() => {
          place();
          setOpen((value) => !value);
        }}
        ref={trigger}
        type="button"
      >
        <svg aria-hidden="true" fill="currentColor" height="14" viewBox="0 0 16 16" width="14">
          <circle cx="8" cy="3.5" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="8" cy="12.5" r="1.3" />
        </svg>
      </button>

      {open && at
        ? createPortal(
            <div
              className="fixed z-[70] w-44 rounded-lg border border-border-subtle bg-surface-raised p-1 shadow-lg"
              ref={menu}
              style={{ top: at.top, left: at.left }}
            >
              {url ? (
                <a
                  className="flex items-center rounded-md px-2 py-1.5 text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                  href={url}
                  onClick={() => setOpen(false)}
                  rel="noreferrer"
                  target="_blank"
                >
                  Open in a new tab
                </a>
              ) : null}
              {url ? (
                <a
                  className="flex items-center rounded-md px-2 py-1.5 text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                  download={file.fileName}
                  href={url}
                  onClick={() => setOpen(false)}
                  rel="noreferrer"
                >
                  Download
                </a>
              ) : null}

              {canEdit && onRename ? (
                <button
                  className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                  onClick={() => {
                    setDraft(file.fileName);
                    setRenaming(true);
                    setOpen(false);
                  }}
                  type="button"
                >
                  Rename…
                </button>
              ) : null}

              {canEdit && onRemove ? (
                confirming ? (
                  <button
                    className="flex w-full items-center rounded-md bg-danger px-2 py-1.5 text-left font-bold text-on-accent text-xs"
                    onClick={() => {
                      onRemove(file.id);
                      setOpen(false);
                      setConfirming(false);
                    }}
                    type="button"
                  >
                    Remove it for good
                  </button>
                ) : (
                  /*
                Two steps, on the control itself. A file is the one thing in a
                message that cannot be retyped from memory.
              */
                  <button
                    className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-tertiary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-danger"
                    onClick={() => setConfirming(true)}
                    type="button"
                  >
                    Remove…
                  </button>
                )
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/** Enough for four rows; the flip above the trigger is measured against it. */
const MENU_MAX_HEIGHT = 140;
const MENU_WIDTH = 176;
