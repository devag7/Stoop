'use client';

import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { trpc } from '@/lib/trpc';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * The channel index.
 *
 * Deliberately a list rather than a redirect into whichever channel happens to
 * be first: a redirect makes the back button useless, and "which channel is
 * first" is not a decision anyone made.
 */
export default function ChannelsPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const router = useRouter();
  const slug = params.workspaceSlug;

  const workspace = trpc.workspace.bySlug.useQuery({ slug });
  const workspaceId = workspace.data?.id;
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });

  const [name, setName] = useState('');
  const utils = trpc.useUtils();
  const create = trpc.channel.create.useMutation({
    async onSuccess(channel) {
      setName('');
      await utils.channel.list.invalidate({ workspaceId });
      router.push(`/w/${slug}/c/${channel.id}`);
    },
  });

  if (channels.isLoading) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-6 py-8">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const items = channels.data?.channels ?? [];

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-8">
      <h1 className="font-medium text-primary text-sm">Channels</h1>

      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) create.mutate({ workspaceId, name: name.trim() });
        }}
      >
        <TextField
          label="New channel"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="engineering"
          className="flex-1"
        />
        <Button type="submit" size="sm" loading={create.isPending} disabled={!name.trim()}>
          Create
        </Button>
      </form>

      {create.error ? (
        <p className="text-danger text-xs" role="alert">
          {create.error.message}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          title="No channels yet"
          description="A channel is where a team talks about one thing. Messages in it can become work items without leaving the conversation."
        />
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((channel) => (
            <li key={channel.id}>
              <Link
                href={`/w/${slug}/c/${channel.id}`}
                className="flex items-baseline gap-2 rounded-md px-2 py-1.5 transition-colors duration-fast ease-out hover:bg-hover"
              >
                <span aria-hidden="true" className="font-mono text-tertiary text-xs">
                  #
                </span>
                <span className="font-medium text-primary text-sm">{channel.name}</span>
                {channel.topic ? (
                  <span className="truncate text-tertiary text-xs">{channel.topic}</span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
