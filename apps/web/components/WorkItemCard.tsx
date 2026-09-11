'use client';

import { PriorityIcon } from '@/components/PriorityIcon';
import { StateDot } from '@/components/StateDot';
import { ItemLink } from '@/components/work-item/ItemLink';
import { type StateGroup, type WorkItemView, formatDate, isOverdue } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import type { CSSProperties, ReactNode, Ref } from 'react';

export interface CardFacets {
  assignees: { userId: string; name: string; image: string | null }[];
  labels: { labelId: string; name: string; color: string | null }[];
  commentCount: number;
  subItemCount: number;
}

export interface WorkItemCardProps {
  item: WorkItemView;
  identifier: string;
  /**
   * Everything that makes a card scannable rather than merely correct.
   *
   * Optional because the drag overlay and the list layout render the same
   * component without them, and a card that demanded them would force every
   * caller to fetch four extra queries to show a title.
   */
  facets?: CardFacets;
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
  facets,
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
        'group/card relative rounded-lg border border-border-subtle bg-surface p-3',
        // The elevation language, and the only place it is defined for a card:
        // a resting shadow so the card sits above the column rather than being
        // drawn on it, a lift on hover, and a settle on press. A 1px translate
        // is enough — anything larger reads as a toy.
        'shadow-xs transition-[box-shadow,border-color,transform] duration-fast ease-out',
        'hover:-translate-y-px hover:border-border-default hover:shadow-sm',
        'active:translate-y-0 active:shadow-xs',
        // While dragging the card is a ghost in its old place; the overlay is
        // the thing under the cursor, so this one must not also lift.
        dragging && 'opacity-40 shadow-none hover:translate-y-0 hover:shadow-none',
        className,
      )}
    >
      {/*
        Above the card-wide link, so the drag handle in here still receives its
        own pointer events. Everything else on the card is inert text, which is
        why the rest of it can simply belong to the link.
      */}
      <div className="relative z-10 flex items-center gap-2">
        <span className="font-mono text-2xs tracking-wide text-tertiary">{identifier}</span>
        <PriorityIcon priority={item.priority} className="ml-auto" />
        {handle}
      </div>

      <h3 className="mt-1.5 font-sans text-[13.5px] font-semibold leading-[1.35] text-primary">
        <ItemLink id={item.id} stretched>
          {item.title}
        </ItemLink>
      </h3>

      {facets && facets.labels.length > 0 ? (
        <ul className="mt-2.5 flex flex-wrap gap-1">
          {facets.labels.slice(0, 3).map((label) => (
            <li
              key={label.labelId}
              className="flex items-center gap-1 rounded-full bg-subtle px-1.5 py-px text-2xs text-secondary"
            >
              {/*
                The dot carries the colour, not the text. A label's colour is
                picked by whoever made it and cannot be trusted to have contrast
                against the surface; a 6px dot has nothing to read.
              */}
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full"
                style={label.color ? { backgroundColor: label.color } : undefined}
              />
              <span className="max-w-24 truncate">{label.name}</span>
            </li>
          ))}
          {facets.labels.length > 3 ? (
            <li className="rounded-full bg-subtle px-1.5 py-px font-mono text-2xs text-tertiary">
              +{facets.labels.length - 3}
            </li>
          ) : null}
        </ul>
      ) : null}

      {stateName && stateGroup ? (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-secondary">
          <StateDot group={stateGroup} />
          {stateName}
        </p>
      ) : null}

      {target ? (
        <p
          className={cn(
            'mt-1.5 flex items-center gap-1.5 text-xs',
            overdue ? 'text-danger' : 'text-tertiary',
          )}
        >
          <CalendarIcon />
          <span>{overdue ? `Overdue — due ${target}` : `Due ${target}`}</span>
        </p>
      ) : null}

      {facets &&
      (facets.assignees.length > 0 || facets.commentCount > 0 || facets.subItemCount > 0) ? (
        <div className="mt-2.5 flex items-center gap-2">
          {facets.subItemCount > 0 ? (
            <span className="flex items-center gap-1 text-2xs text-tertiary">
              <SubItemIcon />
              {facets.subItemCount}
            </span>
          ) : null}

          {facets.commentCount > 0 ? (
            <span className="flex items-center gap-1 text-2xs text-tertiary">
              <CommentIcon />
              {facets.commentCount}
            </span>
          ) : null}

          {facets.assignees.length > 0 ? (
            <span className="ml-auto flex items-center">
              {facets.assignees.slice(0, 3).map((person) => (
                <Avatar key={person.userId} name={person.name} image={person.image} />
              ))}
              {facets.assignees.length > 3 ? (
                <span className="-ml-1.5 flex size-5 items-center justify-center rounded-full border-2 border-surface bg-subtle font-mono text-[9px] text-tertiary">
                  +{facets.assignees.length - 3}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

/**
 * One assignee.
 *
 * Overlapped by 6px with a ring in the card's own background colour, which is
 * what makes three of them read as a group rather than as three separate
 * things — the ring is doing the separating, not a gap.
 */
function Avatar({ name, image }: { name: string; image: string | null }) {
  const className =
    '-ml-1.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2 border-surface first:ml-0';

  if (image) {
    return <img src={image} alt={name} title={name} className={cn(className, 'object-cover')} />;
  }

  return (
    <span
      title={name}
      className={cn(className, 'bg-subtle font-mono text-[9px] text-secondary uppercase')}
    >
      {name.slice(0, 1)}
    </span>
  );
}

function SubItemIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M4 2v6.5a1.5 1.5 0 0 0 1.5 1.5H11M8.5 7.5 11 10l-2.5 2.5" />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M12 8.5a1.5 1.5 0 0 1-1.5 1.5H5l-3 2.5V3.5A1.5 1.5 0 0 1 3.5 2h7A1.5 1.5 0 0 1 12 3.5z" />
    </svg>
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
