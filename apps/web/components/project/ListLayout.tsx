'use client';

import { AvatarStack } from '@/components/ui/AvatarStack';
import { EmptyState } from '@/components/ui/EmptyState';
import { ItemLink } from '@/components/work-item/ItemLink';
import { PriorityBadge } from '@/components/work-item/PriorityBadge';
import { StateDot } from '@/components/work-item/StateDot';
import { type BoardFacets, type CardFacets, NO_FACETS, indexFacets } from '@/lib/card-facets';
import { trpc } from '@/lib/trpc';
import {
  type ProjectDetail,
  type StateGroup,
  type WorkItemView,
  formatDate,
  groupByState,
  identifierFor,
  isOverdue,
} from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { useMemo } from 'react';

export interface ListLayoutProps {
  workspaceId: string | undefined;
  project: ProjectDetail;
  items: WorkItemView[];
  facets?: BoardFacets;
}

/**
 * The checklist view. One row per task, grouped by status.
 *
 * Each row carries a circle that finishes the task in place — the one change
 * people make most, and the one the board makes them drag for. Everything else
 * a row shows is what decides what to pick up next: how urgent, whose, when.
 */
export function ListLayout({ workspaceId, project, items, facets }: ListLayoutProps) {
  const grouped = groupByState(items, project.states);
  const facetsById = useMemo(() => indexFacets(facets), [facets]);
  const utils = trpc.useUtils();

  // Where a ticked task goes, and where an unticked one comes back to.
  const doneState = project.states.find((state) => state.group === 'completed');
  const openState =
    project.states.find((state) => state.group === 'unstarted') ??
    project.states.find((state) => state.group === 'started') ??
    project.states.find((state) => state.group === 'backlog');

  const update = trpc.workItem.update.useMutation({
    async onSettled() {
      await utils.workItem.list.invalidate();
    },
  });

  const sections = project.states.map((state) => ({
    key: state.id,
    name: state.name,
    group: state.group,
    items: grouped.byState.get(state.id) ?? [],
  }));

  if (grouped.stateless.length > 0) {
    sections.push({
      key: 'none',
      name: 'No status',
      group: 'backlog' as StateGroup,
      items: grouped.stateless,
    });
  }

  if (sections.length === 0) {
    return (
      <div className="px-5 pb-10">
        <EmptyState
          title="This project has no workflow states"
          description="Add states such as Backlog, In progress and Done in project settings, then tasks will group under them here."
        />
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-6 px-5 pb-10">
      {sections.map((section) => (
        <section key={section.key}>
          <header className="flex items-center gap-2 px-1 pb-2">
            <StateDot group={section.group} />
            <h2 className="font-black text-[14px] text-primary">{section.name}</h2>
            <span className="rounded-full bg-hover px-2 py-0.5 font-bold text-secondary text-xs tabular-nums">
              {section.items.length}
            </span>
          </header>

          {section.items.length === 0 ? (
            <p className="rounded-xl border border-border-subtle border-dashed px-4 py-3 text-tertiary text-xs">
              Nothing in {section.name}.
            </p>
          ) : (
            <ul className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
              {section.items.map((item) => (
                <ListRow
                  facets={facetsById.get(item.id) ?? NO_FACETS}
                  group={section.group}
                  identifier={identifierFor(project.key, item.sequence)}
                  item={item}
                  key={item.id}
                  pending={update.isPending && update.variables?.id === item.id}
                  {...(doneState && openState && workspaceId
                    ? {
                        onToggle: () =>
                          update.mutate({
                            workspaceId,
                            id: item.id,
                            stateId: section.group === 'completed' ? openState.id : doneState.id,
                          }),
                      }
                    : {})}
                />
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

interface ListRowProps {
  item: WorkItemView;
  group: StateGroup;
  identifier: string;
  facets: CardFacets;
  pending: boolean;
  onToggle?: () => void;
}

function ListRow({ item, group, identifier, facets, pending, onToggle }: ListRowProps) {
  const target = formatDate(item.targetDate);
  const overdue = isOverdue(item.targetDate, group);
  const done = group === 'completed';

  return (
    <li className="flex min-h-11 items-center gap-3 border-border-subtle border-b px-4 py-2 transition-colors duration-fast ease-out last:border-b-0 hover:bg-hover">
      {onToggle ? (
        <button
          aria-label={done ? `Reopen ${item.title}` : `Mark ${item.title} done`}
          className={cn(
            'flex size-[18px] shrink-0 items-center justify-center rounded-full border-2',
            'transition-colors duration-fast ease-out disabled:opacity-50',
            done
              ? 'border-state-completed bg-state-completed text-white'
              : 'border-border-default text-transparent hover:border-state-completed hover:text-state-completed',
          )}
          disabled={pending}
          onClick={onToggle}
          title={done ? 'Reopen' : 'Mark done'}
          type="button"
        >
          <svg aria-hidden="true" className="size-2.5" fill="none" viewBox="0 0 12 12">
            <path
              d="M2.5 6.2 5 8.5l4.5-5"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.8"
            />
          </svg>
        </button>
      ) : (
        <StateDot group={group} />
      )}

      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <ItemLink
          className={cn(
            'min-w-0 truncate font-bold text-[14px] hover:underline',
            done ? 'text-tertiary line-through' : 'text-primary',
          )}
          id={item.id}
        >
          {item.title}
        </ItemLink>
        <span className="shrink-0 font-mono text-[11px] text-tertiary">{identifier}</span>
      </div>

      <span className="hidden w-40 shrink-0 items-center gap-1 overflow-hidden lg:flex">
        {facets.labels.slice(0, 2).map((label) => (
          <span
            className="flex min-w-0 items-center gap-1 rounded bg-hover px-1.5 py-0.5 font-bold text-[11px] text-secondary"
            key={label.labelId}
          >
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-tertiary"
              style={label.color ? { backgroundColor: label.color } : undefined}
            />
            <span className="truncate">{label.name}</span>
          </span>
        ))}
      </span>

      <span className="hidden w-20 shrink-0 md:block">
        <PriorityBadge priority={item.priority} />
      </span>

      <span className="flex w-16 shrink-0">
        <AvatarStack people={facets.assignees} />
      </span>

      <span
        className={cn(
          'w-16 shrink-0 whitespace-nowrap text-right font-bold text-xs',
          overdue ? 'text-danger' : 'text-tertiary',
        )}
      >
        {target ? (
          <>
            {overdue ? <span className="sr-only">Overdue, due </span> : null}
            {target}
          </>
        ) : null}
      </span>
    </li>
  );
}
