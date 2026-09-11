'use client';

import { CreateProjectForm } from '@/components/CreateProjectForm';
import { EmptyState } from '@/components/EmptyState';
import { PriorityIcon } from '@/components/PriorityIcon';
import { Skeleton } from '@/components/Skeleton';
import { Button } from '@/components/ui/Button';
import { useSession } from '@/lib/auth-client';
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
  const overdue = assigned.filter(
    (item) => item.targetDate && new Date(item.targetDate) < startOfToday(),
  ).length;

  return (
    <Shell>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          {/*
            The workspace is the heading and the greeting is the label above it.
            The other way round, somebody who has just created "Acme" arrives on
            a page titled with their own first name and nothing on screen says
            which workspace they are in — the one question a person with two of
            them has on every visit.
          */}
          <p className="label-caps">
            {greeting()}
            {session?.user?.name ? `, ${session.user.name.split(' ')[0]}` : ''}
          </p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
            {workspace.data?.name}
          </h1>
        </div>
        {!creating && items.length > 0 ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            New project
          </Button>
        ) : null}
      </header>

      {/*
        Four numbers, and only four. A dashboard that answers eight questions
        answers none of them at a glance, and every extra tile is another query
        on the first paint of the app.
      */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Assigned to you" value={assigned.length} href={`/w/${slug}/p`} />
        <Stat label="Overdue" value={overdue} tone={overdue > 0 ? 'danger' : undefined} />
        <Stat
          label="Unread"
          value={unread.data?.unread ?? 0}
          href={`/w/${slug}/inbox`}
          tone={(unread.data?.unread ?? 0) > 0 ? 'accent' : undefined}
        />
        <Stat
          label="Reminders due"
          value={dueSaved.data?.items.length ?? 0}
          href={`/w/${slug}/saved`}
        />
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="label-caps">Your work</h2>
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
        <h2 className="label-caps">Projects</h2>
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

/**
 * One number, big enough to read without stopping.
 *
 * A zero is rendered rather than hidden: "overdue: 0" is information, and a
 * tile that disappears when it is empty makes the row jump about as the
 * numbers change.
 */
function Stat({
  label,
  value,
  href,
  tone,
}: {
  label: string;
  value: number;
  href?: string;
  tone?: 'accent' | 'danger';
}) {
  const body = (
    <>
      <span
        className={cn(
          'font-display font-semibold text-[22px] tabular-nums leading-none',
          tone === 'danger' ? 'text-danger' : tone === 'accent' ? 'text-accent' : 'text-primary',
        )}
      >
        {value}
      </span>
      <span className="text-2xs text-tertiary">{label}</span>
    </>
  );

  const className = cn(
    'flex h-full flex-col gap-1.5 rounded-lg border border-border-subtle bg-surface px-3.5 py-3',
    href && 'transition-colors duration-fast ease-out hover:border-border-default hover:bg-hover',
  );

  return href ? (
    <Link className={className} href={href}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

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
