'use client';

import { AvatarStack } from '@/components/ui/AvatarStack';
import { EmptyState } from '@/components/ui/EmptyState';
import { ItemLink } from '@/components/work-item/ItemLink';
import { PriorityIcon } from '@/components/work-item/PriorityIcon';
import { StateDot } from '@/components/work-item/StateDot';
import { type BoardFacets, NO_FACETS, indexFacets } from '@/lib/card-facets';
import {
  PRIORITY_LABEL,
  type ProjectDetail,
  type WorkItemView,
  formatDate,
  identifierFor,
  isOverdue,
} from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { type ReactNode, useMemo } from 'react';

export interface TableLayoutProps {
  project: ProjectDetail;
  items: WorkItemView[];
  facets?: BoardFacets;
}

/**
 * The scannable view.
 *
 * The table is wide by nature, so it scrolls inside its own container
 * (`.scroll-x` from the design system) and the page body never scrolls
 * sideways. `min-w` on the table is what forces that scroll rather than letting
 * columns squeeze into unreadable slivers.
 *
 * Assignees and labels come from the same facets the board reads, which
 * `workItem.list` returns alongside the items — so the columns are filled on
 * the first paint, not "not loaded" until someone opens each task.
 */
export function TableLayout({ project, items, facets }: TableLayoutProps) {
  const stateById = new Map(project.states.map((state) => [state.id, state]));
  const facetsById = useMemo(() => indexFacets(facets), [facets]);

  if (items.length === 0) {
    return (
      <div className="px-5 pb-10">
        <EmptyState
          title="No tasks yet"
          description={`Create the first task in ${project.name} and it will appear here with its status, priority, people and due date.`}
        />
      </div>
    );
  }

  return (
    <div className="px-5 pb-10">
      <div className="scroll-x rounded-xl border border-border-subtle bg-surface">
        <table className="w-full min-w-[60rem] border-collapse text-left">
          <caption className="sr-only">
            Tasks in {project.name}, with status, priority, assignees, labels and due date.
          </caption>
          <thead className="bg-subtle">
            <tr className="border-border-subtle border-b">
              <Th className="w-[36%]">Task</Th>
              <Th className="w-[14%]">Status</Th>
              <Th className="w-[12%]">Priority</Th>
              <Th className="w-[14%]">Assignees</Th>
              <Th className="w-[14%]">Labels</Th>
              <Th className="w-[10%]">Due</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {items.map((item) => {
              const state = item.stateId ? stateById.get(item.stateId) : undefined;
              const target = formatDate(item.targetDate);
              const overdue = isOverdue(item.targetDate, state?.group);
              const facet = facetsById.get(item.id) ?? NO_FACETS;

              return (
                <tr
                  key={item.id}
                  className="transition-colors duration-fast ease-out hover:bg-hover"
                >
                  <Td>
                    <div className="flex items-baseline gap-2">
                      <ItemLink
                        className={cn(
                          'min-w-0 truncate font-bold text-[14px] hover:underline',
                          state?.group === 'completed' ? 'text-secondary' : 'text-primary',
                        )}
                        id={item.id}
                      >
                        {item.title}
                      </ItemLink>
                      <span className="shrink-0 font-mono text-[11px] text-tertiary">
                        {identifierFor(project.key, item.sequence)}
                      </span>
                    </div>
                  </Td>

                  <Td>
                    {state ? (
                      <span className="flex items-center gap-1.5 text-secondary text-sm">
                        <StateDot group={state.group} />
                        <span className="truncate">{state.name}</span>
                      </span>
                    ) : (
                      <span className="text-sm text-tertiary">No status</span>
                    )}
                  </Td>

                  <Td>
                    <span
                      className={cn(
                        'flex items-center gap-1.5 text-sm',
                        item.priority === 'none' ? 'text-tertiary' : 'text-secondary',
                      )}
                    >
                      <PriorityIcon priority={item.priority} decorative />
                      {PRIORITY_LABEL[item.priority]}
                    </span>
                  </Td>

                  <Td>
                    {facet.assignees.length > 0 ? (
                      <span className="flex min-w-0 items-center gap-2">
                        <AvatarStack people={facet.assignees} />
                        <span aria-hidden="true" className="truncate text-secondary text-sm">
                          {facet.assignees.length === 1
                            ? facet.assignees[0]?.name
                            : `${facet.assignees.length} people`}
                        </span>
                      </span>
                    ) : (
                      <span className="text-sm text-tertiary">Unassigned</span>
                    )}
                  </Td>

                  <Td>
                    {facet.labels.length > 0 ? (
                      <span className="flex min-w-0 items-center gap-1">
                        {facet.labels.slice(0, 2).map((label) => (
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
                        {facet.labels.length > 2 ? (
                          <span className="font-bold text-[11px] text-tertiary">
                            +{facet.labels.length - 2}
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      <span className="text-sm text-tertiary">—</span>
                    )}
                  </Td>

                  <Td>
                    <span
                      className={cn(
                        'whitespace-nowrap text-sm',
                        overdue ? 'font-bold text-danger' : 'text-secondary',
                      )}
                    >
                      {target ?? <span className="text-tertiary">—</span>}
                    </span>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Th({ children, className }: { children: ReactNode; className?: string }) {
  return <th className={cn('label-caps px-4 py-2.5', className)}>{children}</th>;
}

function Td({ children }: { children: ReactNode }) {
  return <td className="max-w-0 px-4 py-2.5 align-middle">{children}</td>;
}
