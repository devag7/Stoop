'use client';

import { BoardLayout } from '@/components/BoardLayout';
import { EmptyState } from '@/components/EmptyState';
import { LayoutSwitcher, useStoredLayout } from '@/components/LayoutSwitcher';
import { ListLayout } from '@/components/ListLayout';
import { BoardSkeleton, Skeleton } from '@/components/Skeleton';
import { TableLayout } from '@/components/TableLayout';
import { trpc } from '@/lib/trpc';
import type { MemberSummary, WorkItemListInput, WorkItemView } from '@/lib/work-items';
import { useMemo } from 'react';

export interface ProjectViewProps {
  workspaceSlug: string;
  projectId: string;
}

/**
 * The project surface: one item query, three ways to read it.
 *
 * The query lives here rather than inside each layout so switching layouts is
 * free — the cache entry is shared, and a move made optimistically on the board
 * is already reflected when the table renders.
 */
export function ProjectView({ workspaceSlug, projectId }: ProjectViewProps) {
  const [layout, setLayout] = useStoredLayout();

  const listInput: WorkItemListInput = useMemo(
    () => ({ projectId, orderBy: 'sortOrder', limit: 200 }),
    [projectId],
  );

  const project = trpc.project.byId.useQuery({ id: projectId });
  const workItems = trpc.workItem.list.useQuery(listInput);
  // Names for the table's assignee column. Cheap, cached, and shared by every
  // project in the workspace.
  const members = trpc.workspace.members.useQuery({ limit: 200 });

  const items: WorkItemView[] = workItems.data?.items ?? [];
  const memberList: MemberSummary[] = members.data?.members ?? [];

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
        <div className="min-w-0">
          <p className="label-caps">{workspaceSlug}</p>
          {project.data ? (
            <h1 className="truncate font-display text-xl font-semibold text-primary">
              {project.data.name}
              <span className="ml-2 font-mono text-sm font-normal text-tertiary">
                {project.data.key}
              </span>
            </h1>
          ) : (
            <Skeleton className="mt-1 h-7 w-56" />
          )}
        </div>

        <LayoutSwitcher value={layout} onChange={setLayout} />
      </div>

      {project.isPending || workItems.isPending ? <BoardSkeleton /> : null}

      {project.isError ? (
        <LoadFailure
          title="This project could not be loaded"
          detail={project.error.message}
          onRetry={() => void project.refetch()}
        />
      ) : null}

      {!project.isError && workItems.isError ? (
        <LoadFailure
          title="The work items could not be loaded"
          detail={workItems.error.message}
          onRetry={() => void workItems.refetch()}
        />
      ) : null}

      {project.data && workItems.data ? (
        <>
          {layout === 'board' ? (
            <BoardLayout project={project.data} items={items} listInput={listInput} />
          ) : null}
          {layout === 'list' ? <ListLayout project={project.data} items={items} /> : null}
          {layout === 'table' ? (
            <TableLayout project={project.data} items={items} members={memberList} />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

interface LoadFailureProps {
  title: string;
  detail: string;
  onRetry: () => void;
}

function LoadFailure({ title, detail, onRetry }: LoadFailureProps) {
  return (
    <div className="px-4 pb-10">
      <EmptyState
        title={title}
        description={detail}
        action={
          <button
            type="button"
            onClick={onRetry}
            className="h-8 rounded-md bg-accent px-3 text-sm font-medium text-on-accent transition-colors duration-150 ease-out hover:bg-accent-hover"
          >
            Try again
          </button>
        }
      />
    </div>
  );
}
