'use client';

import { trpc } from '@/lib/trpc';
import { type FormEvent, useState } from 'react';

/**
 * Add a task to one column, from the column.
 *
 * Created straight into the column's state, so a card typed under "In
 * progress" lands in "In progress" rather than in the backlog and needing a
 * drag. Enter keeps the field open for the next one — adding four tasks in a row
 * is the common case, and closing after each is four extra clicks.
 */
export function QuickCreate({
  workspaceId,
  projectId,
  stateId,
}: {
  workspaceId: string | undefined;
  projectId: string;
  stateId: string;
}) {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');

  const create = trpc.workItem.create.useMutation({
    onSuccess: async () => {
      setTitle('');
      await utils.workItem.list.invalidate();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!workspaceId || !trimmed) return;
    create.mutate({ workspaceId, projectId, stateId, title: trimmed });
  }

  if (!open) {
    return (
      <button
        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-border-subtle border-dashed px-3 py-2 font-bold text-tertiary text-xs transition-colors duration-fast ease-out hover:border-brand hover:text-primary"
        onClick={() => setOpen(true)}
        type="button"
      >
        <span aria-hidden="true" className="text-sm leading-none">
          +
        </span>
        Add task
      </button>
    );
  }

  return (
    <form
      className="rounded-xl border border-border-accent bg-surface p-3 shadow-sm"
      onSubmit={submit}
    >
      <input
        aria-label="Task title"
        className="w-full bg-transparent text-[13.5px] text-primary outline-none placeholder:text-disabled"
        maxLength={500}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setOpen(false);
            setTitle('');
          }
        }}
        placeholder="What needs doing?"
        ref={(element) => element?.focus()}
        value={title}
      />
      <div className="mt-2 flex items-center justify-between">
        <span className="text-2xs text-tertiary">Enter to add · Esc to close</span>
        <div className="flex items-center gap-1">
          <button
            className="rounded px-1.5 py-0.5 text-2xs text-tertiary hover:text-secondary"
            onClick={() => {
              setOpen(false);
              setTitle('');
            }}
            type="button"
          >
            Cancel
          </button>
          <button
            className="rounded-md bg-accent px-2 py-0.5 font-medium text-2xs text-on-accent disabled:opacity-50"
            disabled={!title.trim() || create.isPending || !workspaceId}
            type="submit"
          >
            Add
          </button>
        </div>
      </div>
      {create.error ? <p className="mt-1 text-danger text-2xs">{create.error.message}</p> : null}
    </form>
  );
}
