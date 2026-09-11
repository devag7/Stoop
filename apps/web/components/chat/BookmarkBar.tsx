'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useState } from 'react';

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
}: {
  workspaceId: string | undefined;
  channelId: string;
  /** Members can add; non-members see the bar and cannot change it. */
  canEdit: boolean;
}) {
  const utils = trpc.useUtils();
  const enabled = Boolean(workspaceId);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  /** The bookmark the form is editing, or null when it is adding one. */
  const [editing, setEditing] = useState<string | null>(null);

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
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-border-subtle border-b px-4 py-1.5">
      {items.map((bookmark) => (
        <span className="group/bookmark flex items-center" key={bookmark.id}>
          <a
            className={cn(
              'flex max-w-56 items-center gap-1.5 rounded-md px-2 py-1 text-2xs text-secondary',
              'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
            )}
            href={bookmark.url}
            rel="noreferrer"
            target="_blank"
            title={bookmark.url}
          >
            <span aria-hidden="true">{bookmark.emoji ?? <LinkGlyph />}</span>
            <span className="truncate">{bookmark.title}</span>
          </a>
          {canEdit ? (
            <button
              aria-label={`Edit the ${bookmark.title} bookmark`}
              className="rounded px-1 text-2xs text-transparent transition-colors duration-fast ease-out group-hover/bookmark:text-tertiary hover:!text-primary"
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
              className="rounded px-1 text-2xs text-transparent transition-colors duration-fast ease-out group-hover/bookmark:text-tertiary hover:!text-danger"
              onClick={() => workspaceId && remove.mutate({ workspaceId, id: bookmark.id })}
              type="button"
            >
              ×
            </button>
          ) : null}
        </span>
      ))}

      {canEdit && !adding ? (
        <button
          className="rounded-md px-2 py-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-secondary"
          onClick={() => setAdding(true)}
          type="button"
        >
          + Add a link
        </button>
      ) : null}

      {adding ? (
        <form className="flex flex-1 items-center gap-1.5" onSubmit={submit}>
          <input
            aria-label="What it is called"
            className="w-32 rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-2xs placeholder:text-disabled"
            maxLength={80}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Runbook"
            // The form only exists because somebody just clicked "Add a link",
            // so the caret belongs here. A ref rather than `autoFocus`: the
            // attribute steals focus on any render that mounts the element,
            // including a re-render after a failed submit.
            ref={(element) => element?.focus()}
            value={title}
          />
          <input
            aria-label="Where it points"
            className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-2xs placeholder:text-disabled"
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://…"
            value={url}
          />
          <button
            className="rounded-md bg-accent px-2 py-1 font-medium text-2xs text-on-accent disabled:opacity-50"
            disabled={!title.trim() || !url.trim() || add.isPending || update.isPending}
            type="submit"
          >
            {editing ? 'Save' : 'Add'}
          </button>
          <button
            className="rounded-md px-1.5 py-1 text-2xs text-tertiary hover:text-secondary"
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

      {error ? <span className="text-danger text-2xs">{error.message}</span> : null}
    </div>
  );
}

function LinkGlyph() {
  return (
    <svg aria-hidden="true" fill="none" height="11" viewBox="0 0 16 16" width="11">
      <path
        d="M6.8 9.2a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-.8.8M9.2 6.8a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l.8-.8"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}
