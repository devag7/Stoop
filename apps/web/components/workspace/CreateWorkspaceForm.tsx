'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { trpc } from '@/lib/trpc';
import { type FormEvent, useState } from 'react';

/** Same rule the server enforces. Mirrored here only for immediate feedback. */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function CreateWorkspaceForm({ onCreated }: { onCreated: (slug: string) => void }) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  // Once someone edits the address by hand, stop overwriting it from the name.
  const [slugTouched, setSlugTouched] = useState(false);

  const create = trpc.onboarding.createFirstWorkspace.useMutation({
    onSuccess: (workspace) => onCreated(workspace.slug),
  });

  const effectiveSlug = slugTouched ? slug : slugify(name);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !effectiveSlug) return;
    create.mutate({ name: name.trim(), slug: effectiveSlug });
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-5 rounded-xl border border-border-subtle bg-surface p-6 shadow-sm"
      noValidate
    >
      {create.error ? (
        <p
          className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-danger text-sm"
          role="alert"
        >
          {create.error.message}
        </p>
      ) : null}

      <TextField
        label="Workspace name"
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Acme"
        autoFocus
      />

      <TextField
        label="Address"
        required
        prefix="/w/"
        value={effectiveSlug}
        onChange={(e) => {
          setSlugTouched(true);
          setSlug(slugify(e.target.value));
        }}
        placeholder="acme"
        hint="Appears in every link to this workspace."
      />

      <Button
        type="submit"
        loading={create.isPending}
        disabled={!name.trim() || !effectiveSlug}
        className="w-full"
      >
        Create workspace
      </Button>
    </form>
  );
}
