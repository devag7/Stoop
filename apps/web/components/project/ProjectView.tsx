'use client';

import { type BoardFilter, BoardFilters, EMPTY_FILTER } from '@/components/project/BoardFilters';
import { BoardLayout } from '@/components/project/BoardLayout';
import { LayoutSwitcher, useStoredLayout } from '@/components/project/LayoutSwitcher';
import { ListLayout } from '@/components/project/ListLayout';
import { SavedViews } from '@/components/project/SavedViews';
import { LiveCursors } from '@/components/realtime/LiveCursors';
import { PresenceBar } from '@/components/realtime/PresenceBar';
import { usePresence, useTopic } from '@/components/realtime/RealtimeProvider';
import { EmptyState } from '@/components/ui/EmptyState';
import { BoardSkeleton, Skeleton } from '@/components/ui/Skeleton';
import { NewTaskDialog } from '@/components/work-item/NewTaskDialog';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import type { MemberSummary, WorkItemListInput, WorkItemView } from '@/lib/work-items';
import { isOverdue } from '@/lib/work-items';
import { topics } from '@sprintwire/realtime';
import { cn } from '@sprintwire/ui';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';

// Board and list are the everyday layouts; table, calendar and timeline render only when
// picked, so they load only when picked.
const layoutFallback = () => <Skeleton className="h-64 w-full" />;
const TableLayout = dynamic(
  () => import('@/components/project/TableLayout').then((m) => m.TableLayout),
  { ssr: false, loading: layoutFallback },
);
const CalendarLayout = dynamic(
  () => import('@/components/project/CalendarLayout').then((m) => m.CalendarLayout),
  { ssr: false, loading: layoutFallback },
);
const TimelineLayout = dynamic(
  () => import('@/components/project/TimelineLayout').then((m) => m.TimelineLayout),
  { ssr: false, loading: layoutFallback },
);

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

  const [filter, setFilter] = useState<BoardFilter>(EMPTY_FILTER);
  const [creating, setCreating] = useState(false);

  /**
   * Filtering narrows the *query*, not the rendered list.
   *
   * The procedure already takes all three, so a narrowed board fetches less
   * rather than hiding what it already fetched — which is what makes the counts
   * on the columns true rather than "true of the first two hundred".
   */
  const listInput: WorkItemListInput = useMemo(
    () => ({
      workspaceId,
      projectId,
      orderBy: 'sortOrder',
      limit: 200,
      ...(filter.search.trim() ? { search: filter.search.trim() } : {}),
      ...(filter.assigneeIds.length > 0 ? { assigneeIds: filter.assigneeIds } : {}),
      ...(filter.priorities.length > 0 ? { priorities: filter.priorities } : {}),
    }),
    [workspaceId, projectId, filter],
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
    // The filter bar needs names too, so this is no longer gated on the table
    // alone. The note above still holds for the board's keyboard drag: the
    // query is warm by the time anyone picks a card up, because the bar renders
    // above the board and asks for it on the first paint rather than on a
    // layout switch halfway through an interaction.
    { enabled: ready },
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

  // The strip under the header, as in the Figma file: how much there is, how
  // much is moving, how much is done, and what is late. Counted over what the
  // board is showing, so a filter narrows the numbers with it.
  const groupOfState = new Map(
    (project.data?.states ?? []).map((state) => [state.id, state.group]),
  );
  const groupOf = (item: WorkItemView) =>
    item.stateId ? groupOfState.get(item.stateId) : undefined;
  const stats = {
    total: items.length,
    inProgress: items.filter((item) => groupOf(item) === 'started').length,
    completed: items.filter((item) => groupOf(item) === 'completed').length,
    overdue: items.filter((item) => isOverdue(item.targetDate, groupOf(item))).length,
  };
  const percent = stats.total ? Math.round((stats.completed / stats.total) * 100) : 0;
  const memberList: MemberSummary[] = members.data?.members ?? [];
  // Presence carries ids; without names every face was a coloured initial of a
  // uuid.
  const memberNames = new Map(memberList.map((member) => [member.userId, member.name]));
  // One object for every layout, so each can index it once per fetch rather
  // than once per render.
  const facets = useMemo(
    () => ({
      assignees: workItems.data?.assignees ?? [],
      itemLabels: workItems.data?.itemLabels ?? [],
      commentCounts: workItems.data?.commentCounts ?? [],
      subItemCounts: workItems.data?.subItemCounts ?? [],
    }),
    [workItems.data],
  );

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex min-h-[50px] shrink-0 flex-wrap items-center justify-between gap-3 border-border-subtle border-b px-5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {project.data ? (
            <>
              <h1 className="truncate font-black text-[15px] text-primary">{project.data.name}</h1>
              <span className="shrink-0 rounded bg-subtle px-1.5 py-0.5 font-mono text-2xs text-tertiary">
                {project.data.key}
              </span>
            </>
          ) : (
            <Skeleton className="h-4 w-40" />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <PresenceBar names={memberNames} users={present} />
          <LayoutSwitcher value={layout} onChange={setLayout} />
          <Link
            aria-label="Project settings"
            className="flex h-8 items-center gap-1.5 rounded-md border border-border-subtle px-2.5 font-bold text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
            href={`/w/${workspaceSlug}/p/${projectId}/settings`}
            title="Project settings — workflow, labels, cycles"
          >
            <svg aria-hidden="true" fill="none" height="14" viewBox="0 0 20 20" width="14">
              <path
                d="M10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm6.1-1.2.9.7-1.4 2.5-1.1-.4a6 6 0 0 1-1.6.9l-.2 1.2H9.3l-.2-1.2a6 6 0 0 1-1.6-.9l-1.1.4L5 12l.9-.7a6 6 0 0 1 0-1.8L5 8.8 6.4 6.3l1.1.4a6 6 0 0 1 1.6-.9l.2-1.2h2.8l.2 1.2a6 6 0 0 1 1.6.9l1.1-.4 1.4 2.5-.9.7a6 6 0 0 1 0 1.8Z"
                stroke="currentColor"
                strokeLinejoin="round"
                strokeWidth="1.3"
              />
            </svg>
            Settings
          </Link>
          <button
            className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 font-bold text-on-accent text-xs transition-colors duration-fast ease-out hover:bg-accent-hover disabled:opacity-50"
            disabled={!project.data || !workspaceId}
            onClick={() => setCreating(true)}
            type="button"
          >
            <svg aria-hidden="true" fill="currentColor" height="12" viewBox="0 0 16 16" width="12">
              <path d="M8 2a1 1 0 0 1 1 1v4h4a1 1 0 1 1 0 2H9v4a1 1 0 1 1-2 0V9H3a1 1 0 0 1 0-2h4V3a1 1 0 0 1 1-1Z" />
            </svg>
            New task
          </button>
        </div>
      </div>

      {project.data && workItems.data ? (
        <div className="flex shrink-0 flex-wrap items-center gap-6 border-border-subtle border-b bg-subtle px-5 py-3">
          {[
            { label: 'Total', value: stats.total, tone: 'text-primary' },
            { label: 'In progress', value: stats.inProgress, tone: 'text-link' },
            { label: 'Completed', value: stats.completed, tone: 'text-success' },
            {
              label: 'Overdue',
              value: stats.overdue,
              tone: stats.overdue > 0 ? 'text-danger' : 'text-primary',
            },
          ].map((stat) => (
            <div className="flex items-center gap-2" key={stat.label}>
              <span className={cn('font-black text-xl tabular-nums', stat.tone)}>{stat.value}</span>
              <span className="font-bold text-secondary text-xs">{stat.label}</span>
            </div>
          ))}
          <div className="ml-auto flex min-w-[160px] items-center gap-2">
            <div
              aria-label={`${percent}% complete`}
              className="h-2 flex-1 overflow-hidden rounded-full bg-muted"
              role="img"
            >
              <div className="h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
            </div>
            <span className="font-bold text-secondary text-xs tabular-nums">{percent}%</span>
          </div>
        </div>
      ) : null}

      <BoardFilters
        members={memberList}
        onChange={setFilter}
        right={
          <SavedViews
            filter={filter}
            layout={layout}
            onApply={(state) => {
              setFilter(state.filter);
              setLayout(state.layout);
            }}
            projectId={projectId}
            workspaceId={workspaceId}
          />
        }
        value={filter}
      />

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
                facets={facets}
              />
              <LiveCursors
                topic={workspaceId ? topics.project(workspaceId, projectId) : undefined}
                surfaceRef={boardRef}
              />
            </div>
          ) : null}
          {layout === 'list' ? (
            <ListLayout
              facets={facets}
              items={items}
              project={project.data}
              workspaceId={workspaceId}
            />
          ) : null}
          {layout === 'table' ? (
            <TableLayout facets={facets} items={items} project={project.data} />
          ) : null}
          {layout === 'calendar' ? <CalendarLayout project={project.data} items={items} /> : null}
          {layout === 'timeline' ? <TimelineLayout project={project.data} items={items} /> : null}
        </>
      ) : null}

      {creating && project.data ? (
        <NewTaskDialog
          members={memberList}
          onClose={() => setCreating(false)}
          project={project.data}
          workspaceId={workspaceId}
        />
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
