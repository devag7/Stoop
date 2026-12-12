'use client';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, ROW } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { Hash, Lock, MagnifyingGlass } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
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
  // Pending, not `isLoading`: the list waits on the workspace first, and
  // `isLoading` is false while it waits, so "No channels yet" flashed first.
  const state = listState(workspace, channels);
  const named = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return all
      .filter((channel) => channel.type === 'public' || channel.type === 'private')
      .filter((channel) => !needle || (channel.name ?? '').toLowerCase().includes(needle));
  }, [all, query]);

  return (
    <Page>
      <PageHeader
        actions={
          <Button size="sm" onClick={() => setCreating((value) => !value)}>
            {creating ? 'Cancel' : 'New channel'}
          </Button>
        }
        icon={<Hash size={20} />}
        subtitle={workspace.data?.name}
        title="Channels"
      />
      <PageBody>
        {creating ? (
          <form
            className="flex items-center gap-2 border-border-subtle border-b bg-sunken px-5 py-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) create.mutate({ workspaceId, name: name.trim() });
            }}
          >
            <Hash aria-hidden="true" className="shrink-0 text-tertiary" size={16} />
            <input
              aria-label="Channel name"
              className="min-w-0 flex-1 bg-transparent text-base text-primary outline-none placeholder:text-disabled"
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
          <p className="px-5 pt-3 text-danger text-sm" role="alert">
            {create.error.message}
          </p>
        ) : null}

        {state.status === 'loading' ? (
          <ListSkeleton label="Loading channels" lead="icon" lines={2} trailing />
        ) : state.status === 'error' ? (
          <LoadFailed error={state.error} onRetry={state.retry} what="channels" />
        ) : all.length === 0 ? (
          <EmptyState
            icon={<Hash size={24} />}
            title="No channels yet"
            description="Make the first one. A channel per team or per topic is the usual shape; you can always split one later."
            action={<Button onClick={() => setCreating(true)}>New channel</Button>}
          />
        ) : (
          <>
            <div className="flex flex-col gap-2 border-border-subtle border-b px-5 py-3">
              <p className="text-secondary text-sm">
                A channel is where a team talks about one thing. Join the ones you care about; the
                rest stay a click away.
              </p>
              <label className="relative flex items-center">
                <span className="sr-only">Filter channels</span>
                <SearchGlyph />
                <input
                  className={cn(
                    'h-9 w-full rounded-lg border border-border-default bg-surface pr-3 pl-9',
                    'text-base text-primary outline-none transition-colors duration-fast ease-out',
                    'placeholder:text-tertiary focus:border-border-accent',
                  )}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Filter by name"
                  value={query}
                />
              </label>
            </div>

            {named.length === 0 ? (
              <p className="px-5 py-8 text-center text-secondary text-sm">
                Nothing matches “{query}”.
              </p>
            ) : (
              <ul>
                {named.map((channel) => (
                  <li className={cn(ROW, 'items-center')} key={channel.id}>
                    <Link
                      className="flex min-w-0 flex-1 flex-col gap-0.5"
                      href={`/w/${slug}/c/${channel.id}`}
                    >
                      <span className="flex items-center gap-1.5">
                        {channel.type === 'private' ? (
                          <Lock aria-hidden="true" className="shrink-0 text-secondary" size={16} />
                        ) : (
                          <Hash aria-hidden="true" className="shrink-0 text-secondary" size={16} />
                        )}
                        <span className="truncate font-bold text-message text-primary">
                          {channel.name}
                        </span>
                        {channel.isJoined ? (
                          <span className="rounded bg-accent-subtle px-1.5 py-0.5 font-semibold text-2xs text-accent-subtle-text">
                            Joined
                          </span>
                        ) : null}
                      </span>
                      <span className="truncate text-secondary text-sm">
                        {channel.topic ?? channel.description ?? 'No topic set'}
                        {' · '}
                        <span className="tabular-nums">{channel.messageCount}</span>{' '}
                        {channel.messageCount === 1 ? 'message' : 'messages'}
                      </span>
                    </Link>

                    {channel.isJoined ? null : (
                      <Button
                        disabled={!workspaceId || join.isPending}
                        onClick={() => workspaceId && join.mutate({ workspaceId, id: channel.id })}
                        size="sm"
                        variant="secondary"
                      >
                        Join
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </PageBody>
    </Page>
  );
}

function SearchGlyph() {
  return (
    <MagnifyingGlass
      aria-hidden="true"
      className="pointer-events-none absolute left-3 text-tertiary"
      size={16}
    />
  );
}
