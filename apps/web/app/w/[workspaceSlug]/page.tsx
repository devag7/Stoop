'use client';

import { Avatar } from '@/components/ui/Avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useSession } from '@/lib/auth-client';
import { relativeTime } from '@/lib/dates';
import { trpc } from '@/lib/trpc';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * The first screen after signing in, and the one that has to answer "what do I
 * do now" without being clicked.
 *
 * What a person arriving wants is what is new for them: the conversations with
 * something unread, what happened around them, and what they saved for later.
 *
 * The URL carries a slug, so the workspace is resolved first and everything
 * else keys off the id it returns. Doing it in that order means a slug the
 * caller cannot reach fails once, here, rather than producing a page of
 * individually-failing panels.
 */
export default function WorkspacePage() {
  const router = useRouter();
  const params = useParams<{ workspaceSlug: string }>();
  const slug = params.workspaceSlug;

  const { data: session, isPending: sessionLoading } = useSession();

  useEffect(() => {
    if (!sessionLoading && !session) {
      router.replace(`/sign-in?next=${encodeURIComponent(`/w/${slug}`)}`);
    }
  }, [session, sessionLoading, router, slug]);

  const workspace = trpc.workspace.bySlug.useQuery({ slug }, { enabled: Boolean(session) });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  const unread = trpc.inbox.unreadCount.useQuery({ workspaceId }, { enabled: ready });
  // The same input the shell already asked for, so this reads the cache rather
  // than making a second request.
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled: ready });
  const recent = trpc.inbox.list.useQuery({ workspaceId, limit: 4 }, { enabled: ready });
  const dueSaved = trpc.saved.list.useQuery({ workspaceId, dueOnly: true }, { enabled: ready });
  const saved = trpc.saved.list.useQuery({ workspaceId, limit: 5 }, { enabled: ready });

  if (sessionLoading || workspace.isLoading) {
    return (
      <Shell>
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-32 w-full" />
      </Shell>
    );
  }

  if (workspace.error) {
    return (
      <Shell>
        <EmptyState
          title="Workspace not found"
          description="It may have been renamed, or you may not be a member of it."
          action={
            <Link href="/w" className="font-medium text-link text-sm hover:underline">
              See your workspaces
            </Link>
          }
        />
      </Shell>
    );
  }

  const catchUp = (channels.data?.channels ?? [])
    .filter((channel) => channel.hasUnread && !channel.isMuted)
    .slice(0, 6);
  const savedItems = saved.data?.items ?? [];
  const savedTitles = saved.data?.titles ?? {};

  return (
    <Shell>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          {/*
            The workspace stays on screen above the greeting: somebody with two
            workspaces asks "which one am I in" on every visit, and a page that
            only says their own name does not answer it.
          */}
          <h1 className="flex flex-col gap-1">
            <span className="font-bold text-[13px] text-tertiary">{workspace.data?.name}</span>
            <span className="font-black text-2xl text-primary">
              {greeting()}
              {session?.user?.name ? `, ${session.user.name.split(' ')[0]}` : ''}
            </span>
          </h1>
          <p className="text-[15px] text-secondary">
            You have{' '}
            <Link className="font-bold text-primary hover:underline" href={`/w/${slug}/inbox`}>
              {unread.data?.unread ?? 0} unread
            </Link>{' '}
            {(unread.data?.unread ?? 0) === 1 ? 'notification' : 'notifications'}
            {(dueSaved.data?.items.length ?? 0) > 0 ? (
              <>
                {' '}
                and{' '}
                <Link className="font-bold text-primary hover:underline" href={`/w/${slug}/saved`}>
                  {dueSaved.data?.items.length} reminders due
                </Link>
              </>
            ) : null}
            .
          </p>
        </div>
      </header>

      {/*
        Catch up: the conversations with something new, as cards. Channels show
        their mention count; a direct message shows as unread, because
        everything in one is addressed to you.
      */}
      <section className="flex flex-col gap-3">
        <h2 className={sectionHeading}>Catch up</h2>
        {catchUp.length === 0 ? (
          <p className="text-[15px] text-secondary">
            You&rsquo;re all caught up — nothing unread in your channels or direct messages.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {catchUp.map((channel) => {
              const directOne = channel.type === 'dm' || channel.type === 'group_dm';
              const title = directOne
                ? (channel.name ?? channel.participants.map((person) => person.name).join(', '))
                : `#${channel.name ?? 'channel'}`;
              return (
                <li key={channel.id}>
                  <Link
                    className="flex items-center gap-3 rounded-xl border border-border-subtle p-4 transition-all duration-fast ease-out hover:border-border-strong hover:shadow-sm"
                    href={`/w/${slug}/c/${channel.id}`}
                  >
                    {directOne ? (
                      <Avatar id={channel.participants[0]?.userId} name={title} size="lg" />
                    ) : (
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand font-black text-lg text-white">
                        #
                      </span>
                    )}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-black text-[15px] text-primary">{title}</span>
                      <span className="truncate text-tertiary text-xs">
                        {directOne ? 'Direct message' : (channel.topic ?? 'New messages')}
                      </span>
                    </span>
                    {channel.unreadMentions > 0 ? (
                      <span className="flex h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-full bg-badge px-1.5 font-bold text-white text-xs">
                        {channel.unreadMentions}
                      </span>
                    ) : (
                      <span aria-label="Unread" className="size-2 shrink-0 rounded-full bg-badge" />
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between">
          <h2 className={sectionHeading}>Recent activity</h2>
          <Link className="text-link text-xs hover:underline" href={`/w/${slug}/inbox`}>
            See all
          </Link>
        </div>
        {recent.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : (recent.data?.notifications ?? []).length === 0 ? (
          <p className="text-[15px] text-secondary">Nothing new has happened around you yet.</p>
        ) : (
          <ul className="overflow-hidden rounded-xl border border-border-subtle">
            {(recent.data?.notifications ?? []).map((note) => (
              <li className="border-border-subtle border-b last:border-b-0" key={note.id}>
                <Link
                  className="flex items-center gap-3 px-4 py-3 transition-colors duration-fast ease-out hover:bg-hover"
                  href={note.url ? `/w/${slug}${note.url}` : `/w/${slug}/inbox`}
                >
                  <Avatar
                    id={note.actorId}
                    image={note.actorImage}
                    name={note.actorName ?? 'SprintWire'}
                    size="md"
                  />
                  <span className="min-w-0 flex-1 truncate text-[15px]">
                    <span className="font-bold text-primary">{note.actorName ?? 'SprintWire'}</span>{' '}
                    <span className="text-secondary">{note.body ?? note.title}</span>
                  </span>
                  <span className="shrink-0 text-[11px] text-tertiary">
                    {relativeTime(new Date(note.createdAt))}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 className={sectionHeading}>Saved for later</h2>
          <Link className="text-link text-xs hover:underline" href={`/w/${slug}/saved`}>
            See all
          </Link>
        </div>
        {saved.isPending ? (
          <Skeleton className="h-20 w-full" />
        ) : savedItems.length === 0 ? (
          <EmptyState
            size="sm"
            title="Nothing saved"
            description="Save a message from its menu to come back to it, with a reminder if you like."
          />
        ) : (
          <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
            {savedItems.map((item) => {
              const target = item.messageId ?? item.documentId ?? '';
              return (
                <li key={item.id}>
                  <Link
                    className="flex items-center gap-2.5 bg-surface px-3.5 py-2.5 transition-colors duration-fast ease-out hover:bg-hover"
                    href={`/w/${slug}/saved`}
                  >
                    <span className="min-w-0 flex-1 truncate text-[13.5px] text-primary">
                      {item.note ?? savedTitles[target] ?? 'Saved item'}
                    </span>
                    {item.remindAt ? (
                      <span className="shrink-0 font-mono text-2xs text-tertiary">
                        {new Date(item.remindAt).toLocaleDateString(undefined, {
                          day: 'numeric',
                          month: 'short',
                        })}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </Shell>
  );
}

/** The design's section heading: small, heavy, upper-case, muted. */
const sectionHeading = 'font-black text-[13px] text-secondary uppercase tracking-wider';

function greeting(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-8">{children}</div>;
}
