'use client';

import { useTopic } from '@/components/realtime/RealtimeProvider';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, ROW } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { FileText } from '@phosphor-icons/react';
import { topics } from '@stoop/realtime';
import { cn } from '@stoop/ui';
import Link from 'next/link';

/**
 * The workspace wiki.
 *
 * A flat list ordered by recency rather than a tree, deliberately for now: the
 * rows carry `parentId`, so the tree can be built here without another query
 * when there is a sidebar to put it in. Shipping a collapsible tree before
 * anyone has more than a handful of pages would be building the navigation for
 * a wiki that does not exist yet.
 *
 * Titles only, and no way to make one from here. A document's contents are
 * never previewed in a list — an excerpt of a page called "Incident 2026-03"
 * leaks the incident to everyone who can see the sidebar, and there is no
 * per-document permission to hide behind. You open the page or you learn
 * nothing.
 */

export function DocumentList({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  const documents = trpc.document.list.useQuery({ workspaceId }, { enabled: ready });

  // Creations and deletions are announced on the workspace, not on a document
  // that may not exist yet.
  const readList = () => {
    void utils.document.list.invalidate();
  };
  useTopic(workspaceId ? topics.workspace(workspaceId) : undefined, readList, readList);

  const items = documents.data?.documents ?? [];
  const state = listState(workspace, documents);

  return (
    <Page>
      <PageHeader
        icon={<FileText size={20} />}
        subtitle={items.length > 0 ? `${items.length} in this workspace` : undefined}
        title="Documents"
      />
      <PageBody>
        {state.status === 'loading' ? (
          <ListSkeleton label="Loading documents" lead="icon" />
        ) : state.status === 'error' ? (
          <LoadFailed error={state.error} onRetry={state.retry} what="documents" />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<FileText size={24} />}
            title="No documents"
            description="Ask the AI assistant to start a document, or create one over the API. Creating one on this page is not built yet."
          />
        ) : (
          <ul>
            {items.map((document) => (
              <li key={document.id}>
                <Link
                  className={cn(ROW, 'items-center py-2.5')}
                  href={`/w/${workspaceSlug}/d/${document.id}`}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-5 shrink-0 items-center justify-center text-tertiary"
                  >
                    {document.icon ?? <FileText size={18} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-semibold text-message text-primary">
                    {document.title}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </PageBody>
    </Page>
  );
}
