'use client';

import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';

/**
 * Starting another workspace, alongside this one.
 *
 * `workspace.create` existed and nothing could reach it: the only way to get a
 * second workspace was onboarding, which only ever runs once. A workspace is a
 * heavyweight container — separate people, channels and documents — so this
 * sits in settings rather than behind a "+" in the sidebar, where it would get
 * clicked when a channel was meant.
 *
 * The address is suggested from the name and can be changed before creating,
 * never after: every shared link is built on it.
 */

/** Keeps what an address may contain, as it is typed — a trailing dash included. */
function sanitize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48);
}

/** The finished address: no dash at either end. */
function toAddress(value: string): string {
  return sanitize(value).replace(/^-+|-+$/g, '');
}

const inputClass =
  'rounded-md border border-border-subtle bg-surface px-2.5 py-1.5 text-primary text-sm outline-none placeholder:text-disabled focus:border-border-accent disabled:opacity-60';

export function NewWorkspace({ workspaceSlug }: { workspaceSlug: string }) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  // `workspace:update` — admins and owners. The API decides; this only avoids
  // showing a form that is certain to be refused.
  const canCreate = workspace.data?.role === 'admin' || workspace.data?.role === 'owner';

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [addressEdited, setAddressEdited] = useState(false);
  const [description, setDescription] = useState('');

  const slug = addressEdited ? toAddress(address) : toAddress(name);

  const create = trpc.workspace.create.useMutation({
    onSuccess: async (created) => {
      await utils.workspace.list.invalidate();
      router.push(`/w/${created.slug}`);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim() || !slug) return;
    create.mutate({
      workspaceId,
      name: name.trim(),
      slug,
      // Most second workspaces are the same team starting something separate,
      // so the clock carries over. It can be changed in the new one's settings.
      timezone: workspace.data?.timezone ?? 'UTC',
      ...(description.trim() ? { description: description.trim() } : {}),
    });
  }

  if (workspace.isPending) {
    return (
      <Page>
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-48 w-full" />
      </Page>
    );
  }

  return (
    <Page>
      <header className="flex flex-col gap-1">
        <p className="label-caps">{workspace.data?.name}</p>
        <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
          New workspace
        </h1>
        <p className="text-secondary text-sm">
          A separate space with its own channels, documents and people. You will be its owner, and
          nobody else joins until you invite them.
        </p>
      </header>

      {canCreate ? (
        <form
          className="flex flex-col gap-4 rounded-lg border border-border-subtle bg-surface p-4"
          onSubmit={submit}
        >
          <label className="flex flex-col gap-1">
            <span className="text-2xs text-tertiary">Name</span>
            <input
              className={inputClass}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
              placeholder="Acme Research"
              value={name}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-2xs text-tertiary">Address</span>
            <span className="flex items-center gap-1 text-sm">
              <span className="text-tertiary">/w/</span>
              <input
                className={inputClass}
                maxLength={48}
                onChange={(event) => {
                  setAddressEdited(true);
                  // Trimming here would eat the dash somebody just typed.
                  setAddress(sanitize(event.target.value));
                }}
                placeholder="acme-research"
                value={addressEdited ? address : slug}
              />
            </span>
            <span className="text-2xs text-tertiary">
              Lowercase letters, numbers and dashes. It cannot be changed later.
            </span>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-2xs text-tertiary">Description</span>
            <textarea
              className={`${inputClass} min-h-20 resize-y`}
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Optional — what this workspace is for."
              value={description}
            />
          </label>

          {create.error ? <p className="text-danger text-xs">{create.error.message}</p> : null}

          <div className="flex justify-end">
            <Button
              disabled={!name.trim() || !slug}
              loading={create.isPending}
              size="sm"
              type="submit"
            >
              Create workspace
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-secondary text-sm">
          Only admins and owners can start a new workspace from here.
        </p>
      )}
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-10">{children}</div>;
}
