'use client';

import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, ROW } from '@/components/ui/Page';
import { ListSkeleton, Skeleton } from '@/components/ui/Skeleton';
import { useSession } from '@/lib/auth-client';
import { withGlyphs } from '@/lib/chat/emoji';
import { relativeTime } from '@/lib/dates';
import { trpc } from '@/lib/trpc';
import { BookmarkSimple, Hash, House } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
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
      <Page>
        <PageHeader icon={<House size={20} />} title="Home" />
        <PageBody>
          <HomeSkeleton />
        </PageBody>
      </Page>
    );
  }

  // A workspace that is not there (or not yours) is one thing; a request that
  // failed is another, and "not found" for a dropped connection sent people
  // looking for a workspace they still had.
  if (workspace.error && workspace.error.data?.code !== 'NOT_FOUND') {
    return (
      <Page>
        <PageHeader icon={<House size={20} />} title="Home" />
        <PageBody>
          <LoadFailed
            error={workspace.error}
            onRetry={() => void workspace.refetch()}
            what="this workspace"
          />
        </PageBody>
      </Page>
    );
  }

  if (workspace.error) {
    return (
      <Page>
        <PageHeader icon={<House size={20} />} title="Home" />
        <PageBody>
          <EmptyState
            icon={<House size={24} />}
            title="Workspace not found"
            description="It may have been renamed, or you may not be a member of it."
            action={
              <Link href="/w" className="font-medium text-link text-sm hover:underline">
                See your workspaces
              </Link>
            }
          />
        </PageBody>
      </Page>
    );
  }

  const catchUp = (channels.data?.channels ?? [])
    .filter((channel) => channel.hasUnread && !channel.isMuted)
    .slice(0, 6);
  const savedItems = saved.data?.items ?? [];
  const savedTitles = saved.data?.titles ?? {};
  const firstName = session?.user?.name ? `, ${session.user.name.split(' ')[0]}` : '';

  return (
    <Page>
      {/*
        The workspace's name is the title: somebody with two workspaces asks
        "which one am I in" on every visit, and a page that only says their own
        name does not answer it. The greeting sits beside it.
      */}
      <PageHeader
        icon={<House size={20} />}
        subtitle={`${greeting()}${firstName}`}
        title={workspace.data?.name ?? 'Home'}
      />
      <PageBody>
        <p className="border-border-subtle border-b px-5 py-3 text-base text-secondary">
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

        {/*
          Catch up: the conversations with something new, as cards. Channels show
          their mention count; a direct message shows as unread, because
          everything in one is addressed to you.
        */}
        <section>
          <SectionHeading title="Catch up" />
          {channels.isPending ? (
            <CardsSkeleton />
          ) : channels.isError ? (
            <SectionFailed onRetry={() => void channels.refetch()} what="your channels" />
          ) : catchUp.length === 0 ? (
            <p className="px-5 pb-2 text-base text-secondary">
              You&rsquo;re all caught up — nothing unread in your channels or direct messages.
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-2 px-5 pb-2 md:grid-cols-2">
              {catchUp.map((channel) => {
                const directOne = channel.type === 'dm' || channel.type === 'group_dm';
                const title = directOne
                  ? (channel.name ?? channel.participants.map((person) => person.name).join(', '))
                  : `#${channel.name ?? 'channel'}`;
                return (
                  <li key={channel.id}>
                    <Link
                      className="flex items-center gap-3 rounded-lg border border-border-subtle px-3 py-2.5 transition-colors duration-fast ease-out hover:border-border-default hover:bg-hover"
                      href={`/w/${slug}/c/${channel.id}`}
                    >
                      {directOne ? (
                        <Avatar id={channel.participants[0]?.userId} name={title} size="md" />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-brand text-on-accent"
                        >
                          <Hash size={16} weight="bold" />
                        </span>
                      )}
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-bold text-message text-primary">
                          {title}
                        </span>
                        <span className="truncate text-secondary text-xs">
                          {directOne ? 'Direct message' : (channel.topic ?? 'New messages')}
                        </span>
                      </span>
                      {channel.unreadMentions > 0 ? (
                        <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-badge px-1.5 font-bold text-on-accent text-xs">
                          {channel.unreadMentions}
                        </span>
                      ) : (
                        <span className="size-2 shrink-0 rounded-full bg-badge">
                          <span className="sr-only">Unread</span>
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section>
          <SectionHeading href={`/w/${slug}/inbox`} title="Recent activity" />
          {recent.isPending ? (
            <ListSkeleton label="Loading recent activity" lead="avatar" rows={3} trailing />
          ) : recent.isError ? (
            <SectionFailed onRetry={() => void recent.refetch()} what="recent activity" />
          ) : (recent.data?.notifications ?? []).length === 0 ? (
            <p className="px-5 pb-2 text-base text-secondary">
              Nothing new has happened around you yet.
            </p>
          ) : (
            <ul className="border-border-subtle border-t">
              {(recent.data?.notifications ?? []).map((note) => (
                <li key={note.id}>
                  <Link
                    className={cn(ROW, 'items-center py-2.5')}
                    href={note.url ? `/w/${slug}${note.url}` : `/w/${slug}/inbox`}
                  >
                    <Avatar
                      id={note.actorId}
                      image={note.actorImage}
                      name={note.actorName ?? 'Stoop'}
                      size="md"
                    />
                    <span className="min-w-0 flex-1 truncate text-message">
                      <span className="font-bold text-primary">{note.actorName ?? 'Stoop'}</span>{' '}
                      <span className="text-secondary">
                        {note.body ? withGlyphs(note.body) : note.title}
                      </span>
                    </span>
                    <span className="shrink-0 text-tertiary text-xs">
                      {relativeTime(new Date(note.createdAt))}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <SectionHeading href={`/w/${slug}/saved`} title="Saved for later" />
          {saved.isPending ? (
            <ListSkeleton label="Loading saved items" lines={2} rows={2} />
          ) : saved.isError ? (
            <SectionFailed onRetry={() => void saved.refetch()} what="what you saved" />
          ) : savedItems.length === 0 ? (
            <EmptyState
              icon={<BookmarkSimple size={24} />}
              size="sm"
              title="Nothing saved"
              description="Save a message from its menu to come back to it, with a reminder if you like."
            />
          ) : (
            <ul className="border-border-subtle border-t">
              {savedItems.map((item) => {
                const target = item.messageId ?? item.documentId ?? '';
                return (
                  <li key={item.id}>
                    <Link className={cn(ROW, 'items-center py-2.5')} href={`/w/${slug}/saved`}>
                      <BookmarkSimple
                        aria-hidden="true"
                        className="shrink-0 text-tertiary"
                        size={16}
                      />
                      <span className="min-w-0 flex-1 truncate text-base text-primary">
                        {item.note ?? savedTitles[target] ?? 'Saved item'}
                      </span>
                      {item.remindAt ? (
                        <span className="shrink-0 text-tertiary text-xs">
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
      </PageBody>
    </Page>
  );
}

/** A section heading on the home page, with an optional link to the full list. */
/** The home page's own shape: a summary line, two cards, a short list. */
function HomeSkeleton() {
  return (
    <output className="block">
      <span className="sr-only">Loading your workspace</span>
      <div className="border-border-subtle border-b px-5 py-3">
        <Skeleton className="h-4 w-64" />
      </div>
      <div className="px-5 pt-6 pb-2">
        <Skeleton className="h-4 w-24" />
      </div>
      <CardsSkeleton />
      <div className="px-5 pt-6 pb-2">
        <Skeleton className="h-4 w-32" />
      </div>
      <ListSkeleton label="" lead="avatar" rows={3} trailing />
    </output>
  );
}

function CardsSkeleton() {
  return (
    <div aria-hidden="true" className="grid grid-cols-1 gap-2 px-5 pb-2 md:grid-cols-2">
      <Skeleton className="h-16 w-full rounded-lg" />
      <Skeleton className="h-16 w-full rounded-lg" />
    </div>
  );
}

/** A section that could not load says so in place, with a way to try again. */
function SectionFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p className="flex items-center gap-2 px-5 pb-2 text-base text-secondary" role="alert">
      Couldn’t load {what}.
      <Button onClick={onRetry} size="sm" variant="ghost">
        Try again
      </Button>
    </p>
  );
}

function SectionHeading({ title, href }: { title: string; href?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-5 pt-6 pb-2">
      <h2 className="font-semibold text-md text-primary">{title}</h2>
      {href ? (
        <Link className="text-link text-sm hover:underline" href={href}>
          See all
        </Link>
      ) : null}
    </div>
  );
}

function greeting(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}
