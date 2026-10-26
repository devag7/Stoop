'use client';

import { CreateProjectForm } from '@/components/project/CreateProjectForm';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { PriorityIcon } from '@/components/work-item/PriorityIcon';
import { useSession } from '@/lib/auth-client';
import { relativeTime } from '@/lib/dates';
import { trpc } from '@/lib/trpc';
import { identifierFor } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * The first screen after signing in, and the one that has to answer "what do I
 * do now" without being clicked.
 *
 * It was a list of projects, which answers "where does work live" — a question
 * nobody has twice. What a person arriving actually wants is their own queue,
 * so that is the body of the page and the projects are the footer of it.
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
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!sessionLoading && !session) {
      router.replace(`/sign-in?next=${encodeURIComponent(`/w/${slug}`)}`);
    }
  }, [session, sessionLoading, router, slug]);

  const workspace = trpc.workspace.bySlug.useQuery({ slug }, { enabled: Boolean(session) });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  const projects = trpc.project.list.useQuery({ workspaceId }, { enabled: ready });

  const userId = session?.user?.id;
  const mine = trpc.workItem.list.useQuery(
    { workspaceId, assigneeIds: userId ? [userId] : [], orderBy: 'priority', limit: 8 },
    { enabled: ready && Boolean(userId) },
  );

  const unread = trpc.inbox.unreadCount.useQuery({ workspaceId }, { enabled: ready });
  // The same input the shell already asked for, so this reads the cache rather
  // than making a second request.
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled: ready });
  const recent = trpc.inbox.list.useQuery({ workspaceId, limit: 4 }, { enabled: ready });
  const dueSaved = trpc.saved.list.useQuery({ workspaceId, dueOnly: true }, { enabled: ready });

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

  const items = projects.data?.projects ?? [];
  // The identifier is `<project key>-<sequence>`, and a work item carries the
  // sequence but not the key — so the key comes from the project list that is
  // already loaded rather than from a second query per row.
  const keyByProject = new Map(items.map((project) => [project.id, project.key]));
  const assigned = mine.data?.items ?? [];
  const catchUp = (channels.data?.channels ?? [])
    .filter((channel) => channel.hasUnread && !channel.isMuted)
    .slice(0, 6);
  const overdue = assigned.filter(
    (item) => item.targetDate && new Date(item.targetDate) < startOfToday(),
  ).length;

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
            {(unread.data?.unread ?? 0) === 1 ? 'notification' : 'notifications'},{' '}
            <span className="font-bold text-primary">{assigned.length}</span>{' '}
            {assigned.length === 1 ? 'task' : 'tasks'} assigned
            {overdue > 0 ? (
              <>
                {' '}
                (<span className="font-bold text-danger">{overdue} overdue</span>)
              </>
            ) : null}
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
        {!creating && items.length > 0 ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            New project
          </Button>
        ) : null}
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
        <h2 className={sectionHeading}>Your work</h2>
        {mine.isPending ? (
          <Skeleton className="h-28 w-full" />
        ) : assigned.length === 0 ? (
          <EmptyState
            size="sm"
            title="Nothing assigned to you"
            description="Pick something off a board, or ask the assistant to triage the backlog."
          />
        ) : (
          <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
            {assigned.map((item) => {
              const late = item.targetDate && new Date(item.targetDate) < startOfToday();

              return (
                <li key={item.id}>
                  <Link
                    className="flex items-center gap-2.5 bg-surface px-3.5 py-2.5 transition-colors duration-fast ease-out hover:bg-hover"
                    href={`/w/${slug}/i/${item.id}`}
                  >
                    {/*
                      Priority rather than state: this list is ordered by
                      priority, and a column of dots that do not explain the
                      order is decoration.
                    */}
                    <PriorityIcon priority={item.priority} />
                    <span className="shrink-0 font-mono text-2xs text-tertiary">
                      {identifierFor(keyByProject.get(item.projectId) ?? '', item.sequence)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13.5px] text-primary">
                      {item.title}
                    </span>
                    {item.targetDate ? (
                      <span
                        className={cn(
                          'shrink-0 font-mono text-2xs',
                          late ? 'text-danger' : 'text-tertiary',
                        )}
                      >
                        {new Date(item.targetDate).toLocaleDateString(undefined, {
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

      {creating && workspace.data ? (
        <CreateProjectForm
          workspaceId={workspace.data.id}
          onCancel={() => setCreating(false)}
          onCreated={(projectId) => router.push(`/w/${slug}/p/${projectId}`)}
        />
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className={sectionHeading}>Projects</h2>
        {projects.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : items.length === 0 && !creating ? (
          <EmptyState
            title="No projects yet"
            description="A project holds work items, cycles and a workflow. Most teams start with one per product or stream of work."
            action={<Button onClick={() => setCreating(true)}>Create your first project</Button>}
          />
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {items.map((project) => (
              <li key={project.id}>
                <Link
                  href={`/w/${slug}/p/${project.id}`}
                  className={cn(
                    'flex h-full flex-col gap-1 rounded-lg border border-border-subtle bg-surface p-3.5',
                    'shadow-xs transition-[box-shadow,border-color,transform] duration-fast ease-out',
                    'hover:-translate-y-px hover:border-border-default hover:shadow-sm',
                    'active:translate-y-0 active:shadow-xs',
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-2xs text-tertiary">
                      {project.key}
                    </span>
                    <span className="font-medium text-primary">{project.name}</span>
                  </span>
                  {project.description ? (
                    <span className="line-clamp-2 text-secondary text-sm">
                      {project.description}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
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

/** Midnight today, so "overdue" means a day has passed and not an hour. */
function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-8">{children}</div>;
}
