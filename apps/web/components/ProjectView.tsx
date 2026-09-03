'use client';

import { BoardLayout } from '@/components/BoardLayout';
import { CalendarLayout } from '@/components/CalendarLayout';
import { EmptyState } from '@/components/EmptyState';
import { LayoutSwitcher, useStoredLayout } from '@/components/LayoutSwitcher';
import { ListLayout } from '@/components/ListLayout';
import { LiveCursors } from '@/components/LiveCursors';
import { PresenceBar } from '@/components/PresenceBar';
import { usePresence, useTopic } from '@/components/RealtimeProvider';
import { BoardSkeleton, Skeleton } from '@/components/Skeleton';
import { TableLayout } from '@/components/TableLayout';
import { TimelineLayout } from '@/components/TimelineLayout';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import type { MemberSummary, WorkItemListInput, WorkItemView } from '@/lib/work-items';
import { topics } from '@sprintwire/realtime';
import { useEffect, useMemo, useRef } from 'react';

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
  const utils = trpc.useUtils();
  const boardRef = useRef<HTMLDivElement>(null);

  /**
   * The URL carries a slug; every procedure below is workspace-scoped and needs
   * an id. Resolving it first — and gating the rest on it — is the same order
   * the workspace page uses, and the reason is the same: a slug the caller
   * cannot reach should fail once, here, rather than as three panels each
   * failing on their own.
   *
   * Omitting `workspaceId` and letting the server infer it is not an option.
   * `workspaceProcedure` will only ever take the id from the call that names
   * it; there is no ambient workspace for a request to fall back to.
   */
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  const listInput: WorkItemListInput = useMemo(
    () => ({ workspaceId, projectId, orderBy: 'sortOrder', limit: 200 }),
    [workspaceId, projectId],
  );

  const project = trpc.project.byId.useQuery({ workspaceId, id: projectId }, { enabled: ready });
  const workItems = trpc.workItem.list.useQuery(listInput, { enabled: ready });
  /**
   * Names for the table's assignee column — and only the table's.
   *
   * Gated on the layout rather than fetched eagerly. Not for the round trip,
   * which is cheap and cached: for the render. It resolves a beat after the
   * board has painted, and the re-render it causes lands squarely in the moment
   * someone has just picked a card up. A keyboard drag loses focus to it, and
   * the drop goes nowhere — which is exactly the flake this produced, in two of
   * six runs of the board spec.
   *
   * A layout should not re-render for data it does not draw.
   */
  const members = trpc.workspace.members.useQuery(
    { workspaceId, limit: 200 },
    { enabled: ready && layout === 'table' },
  );

  /**
   * Live updates for this board.
   *
   * The client drops the echo of anything this tab did (see `fence.ts`), so
   * every event that reaches here is someone else's change — which makes
   * invalidating the right response rather than an over-eager one. Refetching
   * beats patching the cache from the payload: the payload says a card moved,
   * and the query is the thing that knows what the column looks like
   * afterwards, including a rebalance the mover never saw.
   */
  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  useTopic(workspaceId ? topics.project(workspaceId, projectId) : undefined, () => {
    void utils.workItem.list.invalidate(listInput);
  });

  const present = usePresence(
    workspaceId,
    useMemo(() => ({ surface: 'project', id: projectId }), [projectId]),
  );

  const items: WorkItemView[] = workItems.data?.items ?? [];
  const memberList: MemberSummary[] = members.data?.members ?? [];

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex h-11 shrink-0 flex-wrap items-center justify-between gap-3 border-border-subtle border-b px-4">
        <div className="flex min-w-0 items-center gap-2">
          {project.data ? (
            <>
              <h1 className="truncate font-medium text-primary text-sm">{project.data.name}</h1>
              <span className="shrink-0 rounded bg-subtle px-1.5 py-0.5 font-mono text-2xs text-tertiary">
                {project.data.key}
              </span>
            </>
          ) : (
            <Skeleton className="h-4 w-40" />
          )}
        </div>

        <div className="flex items-center gap-3">
          <PresenceBar users={present} />
          <LayoutSwitcher value={layout} onChange={setLayout} />
        </div>
      </div>

      {workspace.isPending || project.isPending || workItems.isPending ? <BoardSkeleton /> : null}

      {workspace.isError ? (
        <LoadFailure
          title="This workspace could not be loaded"
          detail={workspace.error.message}
          onRetry={() => void workspace.refetch()}
        />
      ) : null}

      {!workspace.isError && project.isError ? (
        <LoadFailure
          title="This project could not be loaded"
          detail={project.error.message}
          onRetry={() => void project.refetch()}
        />
      ) : null}

      {!workspace.isError && !project.isError && workItems.isError ? (
        <LoadFailure
          title="The work items could not be loaded"
          detail={workItems.error.message}
          onRetry={() => void workItems.refetch()}
        />
      ) : null}

      {project.data && workItems.data ? (
        <>
          {layout === 'board' ? (
            /*
              The surface cursors are measured against, and the box they are
              drawn inside. `relative` is load-bearing: the overlay is absolutely
              positioned, and without a positioned ancestor it would size itself
              against the page and put everyone's pointer somewhere else.
            */
            <div ref={boardRef} className="relative">
              <BoardLayout
                project={project.data}
                items={items}
                listInput={listInput}
                facets={{
                  assignees: workItems.data?.assignees ?? [],
                  itemLabels: workItems.data?.itemLabels ?? [],
                  commentCounts: workItems.data?.commentCounts ?? [],
                  subItemCounts: workItems.data?.subItemCounts ?? [],
                }}
              />
              <LiveCursors
                topic={workspaceId ? topics.project(workspaceId, projectId) : undefined}
                surfaceRef={boardRef}
              />
            </div>
          ) : null}
          {layout === 'list' ? <ListLayout project={project.data} items={items} /> : null}
          {layout === 'table' ? (
            <TableLayout project={project.data} items={items} members={memberList} />
          ) : null}
          {layout === 'calendar' ? <CalendarLayout project={project.data} items={items} /> : null}
          {layout === 'timeline' ? <TimelineLayout project={project.data} items={items} /> : null}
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
