'use client';

import { EmptyState } from '@/components/EmptyState';
import { StateColumn } from '@/components/StateColumn';
import { type CardFacets, WorkItemCard } from '@/components/WorkItemCard';
import { QuickCreate } from '@/components/work-item/QuickCreate';
import { trpc } from '@/lib/trpc';
import {
  type ProjectDetail,
  type StateGroup,
  type WorkItemListInput,
  type WorkItemView,
  applyMove,
  groupByState,
  identifierFor,
} from '@/lib/work-items';
import {
  type Announcements,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from '@sprintwire/ui';
import { useMemo, useRef, useState } from 'react';

const COLUMN_PREFIX = 'column:';

/** The flat facet lists `workItem.list` returns alongside the items. */
export interface BoardFacets {
  assignees: { workItemId: string; userId: string; name: string; image: string | null }[];
  itemLabels: { workItemId: string; labelId: string; name: string; color: string | null }[];
  commentCounts: { workItemId: string; count: number }[];
  subItemCounts: { workItemId: string; count: number }[];
}

export interface BoardLayoutProps {
  project: ProjectDetail;
  items: WorkItemView[];
  facets?: BoardFacets;
  /**
   * The exact input the item query was issued with. The optimistic update
   * writes back to that cache entry, so it has to match key-for-key.
   */
  listInput: WorkItemListInput;
}

export function BoardLayout({ project, items, facets, listInput }: BoardLayoutProps) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const utils = trpc.useUtils();

  /**
   * Which cards are new since the last render.
   *
   * Only these animate. Animating every card on every data change would replay
   * the whole board each time anybody typed, and animating none is what makes a
   * colleague's change look like a page refresh.
   *
   * A ref rather than state: this is read during render to decide a class name
   * and must not itself cause one.
   */
  const seen = useRef<Set<string> | null>(null);
  const arrived = useMemo(() => {
    const ids = new Set(items.map((item) => item.id));
    // The first render is not an arrival. Everything is new on a fresh page,
    // and a board that fades every card in on load is the "orchestrated page
    // load" that a tool opened forty times a day should never have.
    if (seen.current === null) {
      seen.current = ids;
      return new Set<string>();
    }

    const fresh = new Set<string>();
    for (const id of ids) if (!seen.current.has(id)) fresh.add(id);
    seen.current = ids;
    return fresh;
  }, [items]);

  const grouped = useMemo(() => groupByState(items, project.states), [items, project.states]);

  /**
   * Card facets, as lookup maps.
   *
   * Built once here rather than filtered per card: a column of thirty items
   * filtering four flat arrays each is a hundred and twenty passes on every
   * realtime event, and the board re-renders on all of them.
   */
  const facetsById = useMemo(() => {
    const map = new Map<string, CardFacets>();
    const ensure = (id: string) => {
      const existing = map.get(id);
      if (existing) return existing;
      const created: CardFacets = {
        assignees: [],
        labels: [],
        commentCount: 0,
        subItemCount: 0,
      };
      map.set(id, created);
      return created;
    };

    for (const row of facets?.assignees ?? []) ensure(row.workItemId).assignees.push(row);
    for (const row of facets?.itemLabels ?? []) ensure(row.workItemId).labels.push(row);
    for (const row of facets?.commentCounts ?? []) {
      ensure(row.workItemId).commentCount = row.count;
    }
    for (const row of facets?.subItemCounts ?? []) {
      ensure(row.workItemId).subItemCount = row.count;
    }

    return map;
  }, [facets]);
  const stateById = useMemo(
    () => new Map(project.states.map((state) => [state.id, state])),
    [project.states],
  );

  const move = trpc.workItem.move.useMutation({
    async onMutate(variables) {
      setError(null);

      // A refetch landing mid-drag would overwrite the prediction with the
      // pre-move server state and the card would visibly jump back.
      await utils.workItem.list.cancel(listInput);
      const previous = utils.workItem.list.getData(listInput);

      if (previous) {
        utils.workItem.list.setData(listInput, {
          ...previous,
          items: applyMove(previous.items, variables.id, variables.stateId, variables.index),
        });
      }

      return { previous };
    },
    onError(_error, _variables, context) {
      if (context?.previous) utils.workItem.list.setData(listInput, context.previous);
      setError('That move could not be saved, so the board has been put back where it was.');
    },
    onSettled() {
      // The server may have rebalanced the whole column. Take its answer.
      void utils.workItem.list.invalidate(listInput);
    },
  });

  const sensors = useSensors(
    // A few pixels of slop, so a click on a card is a click and not a
    // zero-distance drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const activeItem = activeId ? (items.find((item) => item.id === activeId) ?? null) : null;

  function describe(id: string | number | undefined): string {
    if (id === undefined) return 'nothing';
    const raw = String(id);
    if (raw.startsWith(COLUMN_PREFIX)) {
      return stateById.get(raw.slice(COLUMN_PREFIX.length))?.name ?? 'a column';
    }
    return items.find((item) => item.id === raw)?.title ?? 'a work item';
  }

  const announcements: Announcements = {
    onDragStart({ active }) {
      return `Picked up ${describe(active.id)}. Use the arrow keys to move it, space to drop, escape to cancel.`;
    },
    onDragOver({ active, over }) {
      if (!over) return `${describe(active.id)} is not over a column.`;
      return `${describe(active.id)} is over ${describe(over.id)}.`;
    },
    onDragEnd({ active, over }) {
      if (!over) return `${describe(active.id)} was dropped outside the board and did not move.`;
      return `${describe(active.id)} was dropped on ${describe(over.id)}.`;
    },
    onDragCancel({ active }) {
      return `Moving ${describe(active.id)} was cancelled.`;
    },
  };

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    const { active, over } = event;
    if (!over) return;

    const activeItemId = String(active.id);
    const dragged = items.find((item) => item.id === activeItemId);
    if (!dragged) return;

    const overId = String(over.id);
    let stateId: string;
    let index: number;

    if (overId.startsWith(COLUMN_PREFIX)) {
      stateId = overId.slice(COLUMN_PREFIX.length);
      if (!stateById.has(stateId)) return;
      // Dropped on the column body rather than on a card: append.
      index = (grouped.byState.get(stateId) ?? []).filter(
        (item) => item.id !== activeItemId,
      ).length;
    } else {
      const overItem = items.find((item) => item.id === overId);
      if (!overItem?.stateId) return;
      stateId = overItem.stateId;

      // Within one column this array still contains the dragged card, which is
      // what makes `index` the same slot dnd-kit previewed. Across columns it
      // does not, which is the slot the server expects. Both are correct
      // because `workItem.move` indexes into the column minus the moved item.
      index = (grouped.byState.get(stateId) ?? []).findIndex((item) => item.id === overId);
      if (index < 0) return;
    }

    const sourceIndex = dragged.stateId
      ? (grouped.byState.get(dragged.stateId) ?? []).findIndex((item) => item.id === activeItemId)
      : -1;
    if (dragged.stateId === stateId && sourceIndex === index) return;

    // The workspace comes from the same input the item query was issued with:
    // `workItem.move` is workspace-scoped, and the scope is only ever taken
    // from the call that names it.
    move.mutate({ workspaceId: listInput.workspaceId, id: activeItemId, stateId, index });
  }

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }

  if (project.states.length === 0) {
    return (
      <EmptyState
        className="mx-4"
        title="This project has no workflow states"
        description="A board needs columns. Add states such as Backlog, In progress and Done in project settings, then work items will have somewhere to live."
      />
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      accessibility={{ announcements }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveId(null)}
    >
      {error ? (
        <p
          role="alert"
          className="mx-4 mb-3 rounded-lg border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger"
        >
          {error}
        </p>
      ) : null}

      <div className="scroll-x flex items-start gap-5 px-5 pt-1 pb-8">
        {project.states.map((state) => {
          const columnItems = grouped.byState.get(state.id) ?? [];
          return (
            <StateColumn
              key={state.id}
              droppableId={`${COLUMN_PREFIX}${state.id}`}
              name={state.name}
              group={state.group}
              count={columnItems.length}
            >
              <QuickCreate
                projectId={project.id}
                stateId={state.id}
                workspaceId={listInput.workspaceId}
              />
              <SortableContext
                items={columnItems.map((item) => item.id)}
                strategy={verticalListSortingStrategy}
              >
                {columnItems.length === 0 ? (
                  <p className="flex min-h-16 items-center justify-center rounded-lg border border-border-subtle border-dashed px-3 text-center text-2xs text-tertiary">
                    Drop a card here
                  </p>
                ) : (
                  columnItems.map((item) => (
                    <SortableCard
                      key={item.id}
                      item={item}
                      stateGroup={state.group}
                      identifier={identifierFor(project.key, item.sequence)}
                      {...(facetsById.get(item.id)
                        ? { facets: facetsById.get(item.id) as CardFacets }
                        : {})}
                      arrived={arrived.has(item.id)}
                    />
                  ))
                )}
              </SortableContext>
            </StateColumn>
          );
        })}

        {grouped.stateless.length > 0 ? (
          <StateColumn
            droppableId="column:none"
            name="No state"
            group="backlog"
            count={grouped.stateless.length}
            inert
            note="These items are not in the workflow yet. Open one and give it a state to put it on the board."
          >
            {grouped.stateless.map((item) => (
              <WorkItemCard
                key={item.id}
                item={item}
                identifier={identifierFor(project.key, item.sequence)}
              />
            ))}
          </StateColumn>
        ) : null}
      </div>

      <DragOverlay dropAnimation={null}>
        {activeItem ? (
          <WorkItemCard
            item={activeItem}
            stateGroup={activeItem.stateId ? stateById.get(activeItem.stateId)?.group : undefined}
            identifier={identifierFor(project.key, activeItem.sequence)}
            className="shadow-lg"
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

interface SortableCardProps {
  item: WorkItemView;
  identifier: string;
  stateGroup: StateGroup;
  facets?: CardFacets;
  /** True only for a card that appeared because somebody else moved it. */
  arrived?: boolean;
}

function SortableCard({ item, identifier, stateGroup, facets, arrived }: SortableCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  return (
    <WorkItemCard
      ref={setNodeRef}
      item={item}
      identifier={identifier}
      stateGroup={stateGroup}
      {...(facets ? { facets } : {})}
      className={arrived ? 'animate-arrive' : undefined}
      dragging={isDragging}
      style={{ transform: CSS.Transform.toString(transform), transition: transition ?? undefined }}
      handle={
        <button
          type="button"
          ref={setActivatorNodeRef}
          aria-label={`Reorder ${item.title}`}
          className={cn(
            'flex h-6 w-6 cursor-grab items-center justify-center rounded-md text-tertiary',
            'hover:bg-hover hover:text-secondary active:cursor-grabbing',
          )}
          {...attributes}
          {...listeners}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
            <circle cx="4" cy="2.5" r="1.1" />
            <circle cx="8" cy="2.5" r="1.1" />
            <circle cx="4" cy="6" r="1.1" />
            <circle cx="8" cy="6" r="1.1" />
            <circle cx="4" cy="9.5" r="1.1" />
            <circle cx="8" cy="9.5" r="1.1" />
          </svg>
        </button>
      }
    />
  );
}
