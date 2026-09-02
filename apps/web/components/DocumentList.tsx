'use client';

import { EmptyState } from '@/components/EmptyState';
import { useTopic } from '@/components/RealtimeProvider';
import { Skeleton } from '@/components/Skeleton';
import { Button } from '@/components/ui/Button';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { topics } from '@sprintwire/realtime';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * The workspace wiki.
 *
 * A flat list ordered by recency rather than a tree, deliberately for now: the
 * rows carry `parentId`, so the tree can be built here without another query
 * when there is a sidebar to put it in. Shipping a collapsible tree before
 * anyone has more than a handful of pages would be building the navigation for
 * a wiki that does not exist yet.
 */

export function DocumentList({ workspaceSlug }: { workspaceSlug: string }) {
  const router = useRouter();
  const utils = trpc.useUtils();

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const documents = trpc.document.list.useQuery({ workspaceId }, { enabled: ready });

  // Creations and deletions are announced on the workspace, not on a document
  // that may not exist yet.
  useTopic(workspaceId ? topics.workspace(workspaceId) : undefined, () => {
    void utils.document.list.invalidate();
  });

  const create = trpc.document.create.useMutation({
    onSuccess: (created) => {
      // Straight into the new page. A document with no body is only useful once
      // someone is typing in it.
      router.push(`/w/${workspaceSlug}/d/${created.id}`);
    },
  });

  if (workspace.isPending || documents.isPending) {
    return (
      <Shell>
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-32 w-full" />
      </Shell>
    );
  }

  const items = documents.data?.documents ?? [];

  return (
    <Shell>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <p className="label-caps">Workspace</p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
            Documents
          </h1>
        </div>
        {items.length > 0 ? (
          <Button
            size="sm"
            disabled={!workspaceId || create.isPending}
            onClick={() => workspaceId && create.mutate({ workspaceId, title: 'Untitled' })}
          >
            New document
          </Button>
        ) : null}
      </header>

      {items.length === 0 ? (
        <EmptyState
          title="No documents yet"
          description="Documents are for the things a work item is the wrong shape for — a spec, a decision, a runbook. Everyone edits them at the same time."
          action={
            <Button
              disabled={!workspaceId || create.isPending}
              onClick={() => workspaceId && create.mutate({ workspaceId, title: 'Untitled' })}
            >
              Create your first document
            </Button>
          }
        />
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((document) => (
            <li key={document.id}>
              <Link
                href={`/w/${workspaceSlug}/d/${document.id}`}
                className="flex items-center gap-2 rounded-lg border border-border-subtle bg-surface px-4 py-3 transition-colors hover:bg-hover"
              >
                <span aria-hidden="true" className="text-tertiary">
                  {document.icon ?? '¶'}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium text-primary">
                  {document.title}
                </span>
                {document.ydocVersion === 0 ? (
                  <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-2xs text-tertiary">
                    empty
                  </span>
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
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-12">{children}</div>;
}
