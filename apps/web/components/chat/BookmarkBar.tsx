'use client';

import { trpc } from '@/lib/trpc';
import { LinkSimple, Plus, X } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { type FormEvent, useCallback, useState } from 'react';

/**
 * A channel's links, on one line under its header.
 *
 * The runbook, the dashboard, the design file — the three things somebody
 * pastes into a channel every fortnight because nobody can find the last time
 * it was pasted. Distinct from pins, which are messages; these are places.
 *
 * Every link opens in a new tab with `rel="noreferrer"`, because a bookmark is
 * a URL a colleague typed. `noopener` in particular is not cosmetic: without
 * it the opened page can navigate this one, which is a phishing move that
 * needs no exploit at all.
 */
export function BookmarkBar({
  workspaceId,
  channelId,
  canEdit,
  className,
}: {
  workspaceId: string | undefined;
  channelId: string;
  /** Members can add; non-members see the bar and cannot change it. */
  canEdit: boolean;
  className?: string;
}) {
  const utils = trpc.useUtils();
  const enabled = Boolean(workspaceId);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  /** The bookmark the form is editing, or null when it is adding one. */
  const [editing, setEditing] = useState<string | null>(null);
  // The form only exists because somebody just clicked "Add a link" (or
  // Edit), so the caret belongs in its first field, once. The callback must
  // be stable: an inline one is a new ref on every render, which React calls
  // again, so each keystroke in the address field pulled focus back here.
  const focusOnMount = useCallback((element: HTMLInputElement | null) => element?.focus(), []);

  const bookmarks = trpc.bookmark.list.useQuery({ workspaceId, channelId }, { enabled });

  const refresh = () => {
    void utils.bookmark.list.invalidate({ workspaceId, channelId });
  };

  const add = trpc.bookmark.add.useMutation({
    onSuccess: () => {
      setTitle('');
      setUrl('');
      setAdding(false);
      refresh();
    },
  });
  const remove = trpc.bookmark.remove.useMutation({ onSuccess: refresh });
  // A link that moved is edited, not removed and re-added — which would also
  // move it to the end of the bar everyone has learned the order of.
  const update = trpc.bookmark.update.useMutation({
    onSuccess: () => {
      setTitle('');
      setUrl('');
      setAdding(false);
      setEditing(null);
      refresh();
    },
  });
  const error = add.error ?? update.error;

  const items = bookmarks.data?.bookmarks ?? [];
  if (items.length === 0 && !canEdit) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId) return;
    if (editing) {
      update.mutate({ workspaceId, id: editing, title: title.trim(), url: url.trim() });
      return;
    }
    add.mutate({ workspaceId, channelId, title: title.trim(), url: url.trim() });
  }

  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-0.5', className)}>
      {items.map((bookmark) => (
        <span className="group/bookmark flex items-center" key={bookmark.id}>
          <a
            className={cn(
              'flex h-7 max-w-56 items-center gap-1.5 rounded-md px-2 text-secondary text-sm',
              'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
            )}
            href={bookmark.url}
            rel="noreferrer"
            target="_blank"
            title={bookmark.url}
          >
            <span aria-hidden="true" className="flex">
              {bookmark.emoji ?? <LinkSimple size={14} />}
            </span>
            <span className="truncate">{bookmark.title}</span>
          </a>
          {canEdit ? (
            <button
              aria-label={`Edit the ${bookmark.title} bookmark`}
              className="rounded px-1 text-transparent text-xs transition-colors duration-fast ease-out group-hover/bookmark:text-tertiary group-focus-within/bookmark:text-tertiary hover:!text-primary focus-visible:!text-primary pointer-coarse:text-tertiary"
              onClick={() => {
                setEditing(bookmark.id);
                setTitle(bookmark.title);
                setUrl(bookmark.url);
                setAdding(true);
              }}
              type="button"
            >
              Edit
            </button>
          ) : null}
          {canEdit ? (
            <button
              aria-label={`Remove the ${bookmark.title} bookmark`}
              className="flex rounded p-0.5 text-transparent transition-colors duration-fast ease-out group-hover/bookmark:text-tertiary group-focus-within/bookmark:text-tertiary hover:!text-danger focus-visible:!text-danger pointer-coarse:text-tertiary"
              onClick={() => workspaceId && remove.mutate({ workspaceId, id: bookmark.id })}
              type="button"
            >
              <X aria-hidden="true" size={12} weight="bold" />
            </button>
          ) : null}
        </span>
      ))}

      {canEdit && !adding ? (
        <button
          className="flex h-7 items-center gap-1 rounded-md px-2 text-sm text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-secondary"
          onClick={() => setAdding(true)}
          type="button"
        >
          <Plus aria-hidden="true" size={14} />
          Add a link
        </button>
      ) : null}

      {adding ? (
        <form className="flex flex-1 items-center gap-1.5" onSubmit={submit}>
          <input
            aria-label="What it is called"
            className="h-7 w-32 rounded-md border border-border-default bg-surface px-2 text-primary text-sm placeholder:text-tertiary"
            maxLength={80}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Runbook"
            ref={focusOnMount}
            value={title}
          />
          <input
            aria-label="Where it points"
            className="h-7 min-w-0 flex-1 rounded-md border border-border-default bg-surface px-2 text-primary text-sm placeholder:text-tertiary"
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://…"
            value={url}
          />
          <button
            className="h-7 rounded-md bg-accent px-2.5 font-semibold text-on-accent text-sm disabled:opacity-50"
            disabled={!title.trim() || !url.trim() || add.isPending || update.isPending}
            type="submit"
          >
            {editing ? 'Save' : 'Add'}
          </button>
          <button
            className="h-7 rounded-md px-2 text-sm text-tertiary hover:text-secondary"
            onClick={() => {
              setAdding(false);
              setEditing(null);
              setUrl('');
              setTitle('');
            }}
            type="button"
          >
            Cancel
          </button>
        </form>
      ) : null}

      {error ? <span className="text-danger text-xs">{error.message}</span> : null}
    </div>
  );
}
