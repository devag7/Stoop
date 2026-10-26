'use client';

import { AvatarStack } from '@/components/ui/AvatarStack';
import { ItemLink } from '@/components/work-item/ItemLink';
import { PriorityBadge } from '@/components/work-item/PriorityBadge';
import { StateDot } from '@/components/work-item/StateDot';
import type { CardFacets } from '@/lib/card-facets';
import { type StateGroup, type WorkItemView, formatDate, isOverdue } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import type { CSSProperties, ReactNode, Ref } from 'react';

export type { CardFacets } from '@/lib/card-facets';

export interface WorkItemCardProps {
  item: WorkItemView;
  identifier: string;
  /**
   * Everything that makes a card scannable rather than merely correct.
   *
   * Optional because the drag overlay renders the same component without them,
   * and a card that demanded them would force every caller to fetch four extra
   * queries to show a title.
   */
  facets?: CardFacets;
  stateName?: string;
  stateGroup?: StateGroup;
  /**
   * The drag affordance. Rendered by the board, omitted everywhere else — the
   * card itself knows nothing about drag-and-drop, which is what lets the drag
   * overlay reuse it unchanged.
   */
  handle?: ReactNode;
  dragging?: boolean;
  ref?: Ref<HTMLElement>;
  style?: CSSProperties;
  className?: string;
}

/**
 * One task on the board, laid out the way the Figma file reads: what it is
 * first, then a line of what it is about, then who, how urgent and when.
 *
 * The identifier moved to the corner. It is for referring to a task, not for
 * finding one, and leading with it made every card start with the same
 * grey code.
 */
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
  const summary = item.description ? plainText(item.description) : '';
  const labels = facets?.labels ?? [];
  const assignees = facets?.assignees ?? [];
  const comments = facets?.commentCount ?? 0;
  const subItems = facets?.subItemCount ?? 0;
  const hasFooter =
    assignees.length > 0 || item.priority !== 'none' || comments > 0 || subItems > 0 || target;

  return (
    <article
      ref={ref}
      style={style}
      className={cn(
        'group/card relative rounded-xl border border-border-subtle bg-surface p-3.5',
        // The elevation language, and the only place it is defined for a card:
        // a resting shadow so the card sits above the column rather than being
        // drawn on it, a lift on hover, and a settle on press.
        'shadow-xs transition-[box-shadow,border-color,transform] duration-fast ease-out',
        'hover:-translate-y-px hover:border-brand hover:shadow-sm',
        'active:translate-y-0 active:shadow-xs',
        // While dragging the card is a ghost in its old place; the overlay is
        // the thing under the cursor, so this one must not also lift.
        dragging && 'opacity-40 shadow-none hover:translate-y-0 hover:shadow-none',
        className,
      )}
    >
      {/*
        The title row is deliberately not positioned: the link's stretched
        overlay has to size itself against the card, so the whole card opens
        the task. Only the corner is lifted above it, so the drag handle still
        receives its own pointer events.
      */}
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 font-bold text-[14px] text-primary leading-snug">
          <ItemLink id={item.id} stretched>
            {item.title}
          </ItemLink>
        </h3>
        <div className="relative z-10 -mt-0.5 -mr-1 flex shrink-0 items-center gap-0.5">
          <span className="font-mono text-[10px] text-tertiary">{identifier}</span>
          {handle}
        </div>
      </div>

      {summary ? (
        <p className="mt-1 line-clamp-2 text-secondary text-xs leading-relaxed">{summary}</p>
      ) : null}

      {labels.length > 0 ? (
        <ul className="mt-2.5 flex flex-wrap gap-1">
          {labels.slice(0, 3).map((label) => (
            <li
              key={label.labelId}
              className="flex items-center gap-1 rounded bg-hover px-1.5 py-0.5 font-bold text-[11px] text-secondary"
            >
              {/*
                The dot carries the colour, not the text. A label's colour is
                picked by whoever made it and cannot be trusted to have contrast
                against the surface; a 6px dot has nothing to read.
              */}
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-tertiary"
                style={label.color ? { backgroundColor: label.color } : undefined}
              />
              <span className="max-w-24 truncate">{label.name}</span>
            </li>
          ))}
          {labels.length > 3 ? (
            <li className="rounded bg-hover px-1.5 py-0.5 font-bold text-[11px] text-tertiary">
              +{labels.length - 3}
            </li>
          ) : null}
        </ul>
      ) : null}

      {stateName && stateGroup ? (
        <p className="mt-2 flex items-center gap-1.5 text-secondary text-xs">
          <StateDot group={stateGroup} />
          {stateName}
        </p>
      ) : null}

      {hasFooter ? (
        <div className="mt-3 flex min-h-5 items-center gap-2.5">
          <AvatarStack people={assignees} />

          <span className="ml-auto flex items-center gap-2.5">
            <PriorityBadge priority={item.priority} />

            {subItems > 0 ? (
              <span
                className="flex items-center gap-1 text-[11px] text-tertiary"
                title={`${subItems} sub-task${subItems === 1 ? '' : 's'}`}
              >
                <SubItemIcon />
                {subItems}
                <span className="sr-only"> sub-tasks</span>
              </span>
            ) : null}

            {comments > 0 ? (
              <span
                className="flex items-center gap-1 text-[11px] text-tertiary"
                title={`${comments} comment${comments === 1 ? '' : 's'}`}
              >
                <CommentIcon />
                {comments}
                <span className="sr-only"> comments</span>
              </span>
            ) : null}

            {target ? (
              <span
                className={cn(
                  'flex items-center gap-1 whitespace-nowrap font-bold text-[11px]',
                  overdue ? 'text-danger' : 'text-tertiary',
                )}
                title={overdue ? `Overdue — due ${target}` : `Due ${target}`}
              >
                <CalendarIcon />
                <span className="sr-only">{overdue ? 'Overdue, due ' : 'Due '}</span>
                {target}
              </span>
            ) : null}
          </span>
        </div>
      ) : null}
    </article>
  );
}

/**
 * A description as one line of prose. Descriptions are written in markdown;
 * the card has two lines, which is no place for a heading's hashes or a
 * link's URL.
 */
function plainText(markdown: string): string {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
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
      width="11"
      height="11"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="1.75" y="2.75" width="10.5" height="9.5" rx="1.5" />
      <path d="M1.75 5.75h10.5M4.5 1.5v2M9.5 1.5v2" />
    </svg>
  );
}
