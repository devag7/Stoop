'use client';

import { CreateProjectForm } from '@/components/CreateProjectForm';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import { Button } from '@/components/ui/Button';
import { useSession } from '@/lib/auth-client';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * A workspace's projects.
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

  const projects = trpc.project.list.useQuery(
    { workspaceId: workspace.data?.id },
    { enabled: Boolean(workspace.data?.id) },
  );

  if (sessionLoading || workspace.isLoading) {
    return (
      <Shell>
        <Skeleton className="h-9 w-56" />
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

  return (
    <Shell>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <p className="label-caps">Workspace</p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
            {workspace.data?.name}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          {!creating && items.length > 0 ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              New project
            </Button>
          ) : null}
        </div>
      </header>

      {creating && workspace.data ? (
        <CreateProjectForm
          workspaceId={workspace.data.id}
          onCancel={() => setCreating(false)}
          onCreated={(projectId) => router.push(`/w/${slug}/p/${projectId}`)}
        />
      ) : null}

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
                  <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-tertiary text-2xs">
                    {project.key}
                  </span>
                  <span className="font-medium text-primary">{project.name}</span>
                </span>
                {project.description ? (
                  <span className="line-clamp-2 text-secondary text-sm">{project.description}</span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-8">{children}</div>;
}
