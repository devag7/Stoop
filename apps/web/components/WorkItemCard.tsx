'use client';

import { PriorityIcon } from '@/components/PriorityIcon';
import { StateDot } from '@/components/StateDot';
import { type StateGroup, type WorkItemView, formatDate, isOverdue } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import type { CSSProperties, ReactNode, Ref } from 'react';

export interface WorkItemCardProps {
  item: WorkItemView;
  identifier: string;
  stateName?: string;
  stateGroup?: StateGroup;
  /**
   * The drag affordance. Rendered by the board, omitted everywhere else — the
   * card itself knows nothing about drag-and-drop, which is what lets the list
   * layout and the drag overlay reuse it unchanged.
   */
  handle?: ReactNode;
  dragging?: boolean;
  ref?: Ref<HTMLElement>;
  style?: CSSProperties;
  className?: string;
}

export function WorkItemCard({
  item,
  identifier,
  stateName,
  stateGroup,
  handle,
  dragging = false,
  ref,
  style,
  className,
}: WorkItemCardProps) {
  const target = formatDate(item.targetDate);
  const overdue = isOverdue(item.targetDate, stateGroup);

  return (
    <article
      ref={ref}
      style={style}
      className={cn(
        'group/card rounded-lg border border-border-subtle bg-surface p-3 shadow-xs',
        'transition-colors duration-150 ease-out hover:border-border-default',
        dragging && 'opacity-40',
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <span className="font-mono text-2xs tracking-wide text-tertiary">{identifier}</span>
        <PriorityIcon priority={item.priority} className="ml-auto" />
        {handle}
      </div>

      <h3 className="mt-1.5 font-sans text-sm font-medium leading-snug text-primary">
        {item.title}
      </h3>

      {stateName && stateGroup ? (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-secondary">
          <StateDot group={stateGroup} />
          {stateName}
        </p>
      ) : null}

      {target ? (
        <p
          className={cn(
            'mt-2 flex items-center gap-1.5 text-xs',
            overdue ? 'text-danger' : 'text-tertiary',
          )}
        >
          <CalendarIcon />
          <span>{overdue ? `Overdue — due ${target}` : `Due ${target}`}</span>
        </p>
      ) : null}
    </article>
  );
}

function CalendarIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="1.75" y="2.75" width="10.5" height="9.5" rx="1.5" />
      <path d="M1.75 5.75h10.5M4.5 1.5v2M9.5 1.5v2" />
    </svg>
  );
}
