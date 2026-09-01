'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { trpc } from '@/lib/trpc';
import { type FormEvent, useState } from 'react';

/**
 * Preview of the key the server will derive: initials for a multi-word name,
 * a truncation for a single word. Shown so the identifier on every future work
 * item is not a surprise. The server still decides, and handles collisions.
 */
function previewKey(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  if (words.length === 1) return (words[0] ?? '').slice(0, 5).toUpperCase();
  return words
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 5)
    .toUpperCase();
}

export interface CreateProjectFormProps {
  workspaceId: string;
  onCreated: (projectId: string) => void;
  onCancel: () => void;
}

export function CreateProjectForm({ workspaceId, onCreated, onCancel }: CreateProjectFormProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const utils = trpc.useUtils();

  const create = trpc.project.create.useMutation({
    onSuccess: async (project) => {
      await utils.project.list.invalidate();
      onCreated(project.id);
    },
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    create.mutate({
      workspaceId,
      name: name.trim(),
      description: description.trim() || undefined,
    });
  }

  const key = previewKey(name);

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-5 rounded-xl border border-border-subtle bg-surface p-5 shadow-sm"
      noValidate
    >
      <h2 className="font-display font-semibold text-lg text-primary tracking-tight">
        New project
      </h2>

      {create.error ? (
        <p
          className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-danger text-sm"
          role="alert"
        >
          {create.error.message}
        </p>
      ) : null}

      <TextField
        label="Name"
        required
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Design System"
        hint={
          key
            ? `Work items will be numbered ${key}-1, ${key}-2, and so on.`
            : 'Work items get a short prefix derived from this name.'
        }
      />

      <TextField
        label="Description"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="Optional"
      />

      <div className="flex items-center gap-2">
        <Button type="submit" loading={create.isPending} disabled={!name.trim()}>
          Create project
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={create.isPending}>
          Cancel
        </Button>
      </div>

      <p className="text-sm text-tertiary leading-body">
        Comes with a Backlog → Todo → In Progress → Done workflow. You can change it later.
      </p>
    </form>
  );
}
