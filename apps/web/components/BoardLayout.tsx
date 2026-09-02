'use client';

import { EmptyState } from '@/components/EmptyState';
import { StateColumn } from '@/components/StateColumn';
import { WorkItemCard } from '@/components/WorkItemCard';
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
import { useMemo, useState } from 'react';

const COLUMN_PREFIX = 'column:';

export interface BoardLayoutProps {
  project: ProjectDetail;
  items: WorkItemView[];
  /**
   * The exact input the item query was issued with. The optimistic update
   * writes back to that cache entry, so it has to match key-for-key.
   */
  listInput: WorkItemListInput;
}

export function BoardLayout({ project, items, listInput }: BoardLayoutProps) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const utils = trpc.useUtils();
  const grouped = useMemo(() => groupByState(items, project.states), [items, project.states]);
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

      <div className="scroll-x flex items-start gap-4 px-4 pb-6">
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
              <SortableContext
                items={columnItems.map((item) => item.id)}
                strategy={verticalListSortingStrategy}
              >
                {columnItems.length === 0 ? (
                  <EmptyState
                    size="sm"
                    title={`Nothing in ${state.name}`}
                    description="Drag a card here, or create a work item and set this state."
                  />
                ) : (
                  columnItems.map((item) => (
                    <SortableCard
                      key={item.id}
                      item={item}
                      stateGroup={state.group}
                      identifier={identifierFor(project.key, item.sequence)}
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
}

function SortableCard({ item, identifier, stateGroup }: SortableCardProps) {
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
