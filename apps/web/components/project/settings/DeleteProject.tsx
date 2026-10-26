'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { inputClass, textButton } from './shared';

/**
 * Deleting a project, behind its name.
 *
 * Typed rather than a second click: archive sits right above it and is almost
 * always what was meant, and this takes every task in the project off every
 * board at once.
 */
export function DeleteProject({
  workspaceId,
  workspaceSlug,
  projectId,
  name,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  projectId: string;
  name: string;
}) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');

  const remove = trpc.project.delete.useMutation({
    onSuccess: async () => {
      await utils.project.list.invalidate();
      router.push(`/w/${workspaceSlug}`);
    },
  });

  if (!open) {
    return (
      <div className="flex items-center justify-between gap-3 border-border-subtle border-t pt-3">
        <p className="text-tertiary text-xs">
          Deleting removes the project and its tasks from every board.
        </p>
        <button
          className={cn(textButton, 'hover:text-danger')}
          onClick={() => setOpen(true)}
          type="button"
        >
          Delete project…
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 border-border-subtle border-t pt-3">
      <p className="text-secondary text-xs">
        Type <span className="font-mono text-primary">{name}</span> to delete this project. To keep
        everything and just hide it, archive it instead.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Project name, to confirm deleting it"
          className={cn(inputClass, 'min-w-48 flex-1')}
          onChange={(event) => setTyped(event.target.value)}
          value={typed}
        />
        <button
          className="rounded-md bg-danger px-2.5 py-1.5 font-medium text-on-accent text-xs disabled:opacity-50"
          disabled={!workspaceId || typed.trim() !== name || remove.isPending}
          onClick={() => workspaceId && remove.mutate({ workspaceId, id: projectId })}
          type="button"
        >
          Delete project
        </button>
        <button
          className={textButton}
          onClick={() => {
            setOpen(false);
            setTyped('');
          }}
          type="button"
        >
          Cancel
        </button>
      </div>
      {remove.error ? <p className="text-danger text-xs">{remove.error.message}</p> : null}
    </div>
  );
}
