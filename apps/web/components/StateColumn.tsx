'use client';

import { StateDot } from '@/components/StateDot';
import type { StateGroup } from '@/lib/work-items';
import { useDroppable } from '@dnd-kit/core';
import { cn } from '@sprintwire/ui';
import type { ReactNode } from 'react';

export interface StateColumnProps {
  /** The dnd-kit droppable id. Namespaced so it can never collide with an item id. */
  droppableId: string;
  name: string;
  group: StateGroup;
  count: number;
  /**
   * A column that cannot receive a drop — used for the "No state" column, since
   * `workItem.move` requires a state id and there is no id to send.
   */
  inert?: boolean;
  /** Explains an inert column, so its behaviour is not just mysteriously absent. */
  note?: string;
  children: ReactNode;
}

export function StateColumn({
  droppableId,
  name,
  group,
  count,
  inert = false,
  note,
  children,
}: StateColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: droppableId, disabled: inert });

  return (
    <section
      aria-label={`${name}, ${count} ${count === 1 ? 'item' : 'items'}`}
      className="flex w-[300px] shrink-0 flex-col"
    >
      {/*
        The column header carries the weight the board needs to be scannable
        from across a desk. It was 13px semibold beside an 11px pill, which is
        the same size as a card title — so nothing announced where one column
        ended and the next began.
      */}
      <header className="flex items-center gap-2 px-1.5 pb-2.5">
        <StateDot group={group} />
        <h2 className="font-sans font-semibold text-[13px] text-primary uppercase tracking-caps">
          {name}
        </h2>
        <span className="rounded-full bg-muted px-2 py-0.5 font-mono font-medium text-2xs text-secondary tabular-nums">
          {count}
        </span>
      </header>

      <div
        ref={setNodeRef}
        className={cn(
          'flex min-h-24 flex-1 flex-col gap-2.5 rounded-xl border p-2.5 transition-colors duration-150 ease-out',
          isOver && !inert ? 'border-border-accent bg-selected' : 'border-transparent bg-sunken',
        )}
      >
        {note ? <p className="px-1 pb-1 text-xs text-tertiary">{note}</p> : null}
        {children}
      </div>
    </section>
  );
}
