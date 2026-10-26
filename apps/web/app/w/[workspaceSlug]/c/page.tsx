'use client';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';

/**
 * The channel directory.
 *
 * Deliberately a list rather than a redirect into whichever channel happens to
 * be first: a redirect makes the back button useless, and "which channel is
 * first" is not a decision anyone made.
 *
 * It answers the two questions somebody arriving here actually has — what is
 * there, and am I in it — so joining happens from the row rather than by
 * opening a channel to find a Join button in its header. The filter is a plain
 * substring over what is already loaded; a workspace with more channels than
 * this page loads has a search box in the top bar that covers them.
 */
export default function ChannelsPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const router = useRouter();
  const slug = params.workspaceSlug;

  const workspace = trpc.workspace.bySlug.useQuery({ slug });
  const workspaceId = workspace.data?.id;
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });

  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');

  const utils = trpc.useUtils();
  const create = trpc.channel.create.useMutation({
    async onSuccess(channel) {
      setName('');
      setCreating(false);
      await utils.channel.list.invalidate({ workspaceId });
      router.push(`/w/${slug}/c/${channel.id}`);
    },
  });

  const join = trpc.channel.join.useMutation({
    onSuccess: () => {
      void utils.channel.list.invalidate({ workspaceId });
    },
  });

  const all = channels.data?.channels ?? [];
  const named = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return all
      .filter((channel) => channel.type === 'public' || channel.type === 'private')
      .filter((channel) => !needle || (channel.name ?? '').toLowerCase().includes(needle));
  }, [all, query]);

  if (channels.isLoading) {
    return (
      <Page>
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-40 w-full" />
      </Page>
    );
  }

  return (
    <Page>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="label-caps">{workspace.data?.name ?? 'Workspace'}</p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
            Channels
          </h1>
          <p className="max-w-prose text-secondary text-sm">
            A channel is where a team talks about one thing. Anything said in one can become a work
            item without leaving the conversation.
          </p>
        </div>

        <Button size="sm" onClick={() => setCreating((value) => !value)}>
          {creating ? 'Cancel' : 'New channel'}
        </Button>
      </header>

      {creating ? (
        <form
          className="flex items-center gap-2 rounded-lg border border-border-subtle bg-subtle p-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) create.mutate({ workspaceId, name: name.trim() });
          }}
        >
          <span aria-hidden="true" className="pl-1.5 font-mono text-sm text-tertiary">
            #
          </span>
          <input
            aria-label="Channel name"
            className="min-w-0 flex-1 bg-transparent text-primary text-sm outline-none placeholder:text-disabled"
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            placeholder="deploys"
            // The form appears because somebody asked for it, so the caret
            // belongs in it. A ref rather than `autoFocus`, which fires on any
            // remount — including the one after a failed submit.
            ref={(element) => element?.focus()}
            value={name}
          />
          <Button type="submit" size="sm" loading={create.isPending} disabled={!name.trim()}>
            Create
          </Button>
        </form>
      ) : null}

      {create.error ? (
        <p className="text-danger text-xs" role="alert">
          {create.error.message}
        </p>
      ) : null}

      {all.length === 0 ? (
        <EmptyState
          title="No channels yet"
          description="Make the first one. A channel per project or per topic is the usual shape; you can always split one later."
          action={<Button onClick={() => setCreating(true)}>New channel</Button>}
        />
      ) : (
        <>
          <label className="relative flex items-center">
            <span className="sr-only">Filter channels</span>
            <SearchGlyph />
            <input
              className={cn(
                'w-full rounded-lg border border-border-subtle bg-surface py-2 pr-3 pl-9',
                'text-primary text-sm outline-none transition-colors duration-fast ease-out',
                'placeholder:text-disabled focus:border-border-accent',
              )}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter by name"
              value={query}
            />
          </label>

          {named.length === 0 ? (
            <p className="py-6 text-center text-tertiary text-sm">Nothing matches “{query}”.</p>
          ) : (
            <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
              {named.map((channel) => (
                <li key={channel.id}>
                  <div className="group/row flex items-center gap-3 bg-surface px-3.5 py-2.5 transition-colors duration-fast ease-out hover:bg-hover">
                    <Link
                      className="flex min-w-0 flex-1 flex-col gap-0.5"
                      href={`/w/${slug}/c/${channel.id}`}
                    >
                      <span className="flex items-center gap-1.5">
                        <span aria-hidden="true" className="font-mono text-sm text-tertiary">
                          {channel.type === 'private' ? '🔒' : '#'}
                        </span>
                        <span className="truncate font-semibold text-[13.5px] text-primary">
                          {channel.name}
                        </span>
                        {channel.isJoined ? (
                          <span className="rounded bg-accent-subtle px-1.5 py-0.5 font-medium text-[10px] text-accent-subtle-text uppercase tracking-caps">
                            Joined
                          </span>
                        ) : null}
                      </span>
                      <span className="truncate text-tertiary text-xs">
                        {channel.topic ?? channel.description ?? 'No topic set'}
                        {' · '}
                        <span className="font-mono tabular-nums">{channel.messageCount}</span>{' '}
                        {channel.messageCount === 1 ? 'message' : 'messages'}
                      </span>
                    </Link>

                    {channel.isJoined ? null : (
                      <button
                        className={cn(
                          'shrink-0 rounded-md border border-border-subtle px-2.5 py-1',
                          'font-medium text-2xs text-secondary transition-colors duration-fast ease-out',
                          'hover:border-border-accent hover:text-accent disabled:opacity-60',
                        )}
                        disabled={!workspaceId || join.isPending}
                        onClick={() => workspaceId && join.mutate({ workspaceId, id: channel.id })}
                        type="button"
                      >
                        Join
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-10">{children}</div>;
}

function SearchGlyph() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute left-3 text-tertiary"
      fill="none"
      height="15"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="1.6"
      viewBox="0 0 20 20"
      width="15"
    >
      <circle cx="8.9" cy="8.9" r="5.3" />
      <path d="m12.9 12.9 3.4 3.4" />
    </svg>
  );
}
