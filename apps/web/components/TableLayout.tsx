'use client';

import { EmptyState } from '@/components/EmptyState';
import { PriorityIcon } from '@/components/PriorityIcon';
import { StateDot } from '@/components/StateDot';
import { ItemLink } from '@/components/work-item/ItemLink';
import {
  type MemberSummary,
  PRIORITY_LABEL,
  type ProjectDetail,
  type WorkItemView,
  formatDate,
  identifierFor,
  isOverdue,
} from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import type { ReactNode } from 'react';

export interface TableLayoutProps {
  project: ProjectDetail;
  items: WorkItemView[];
  members: MemberSummary[];
}

/**
 * The scannable view.
 *
 * The table is wide by nature, so it scrolls inside its own container
 * (`.scroll-x` from the design system) and the page body never scrolls
 * sideways. `min-w` on the table is what forces that scroll rather than letting
 * columns squeeze into unreadable slivers.
 */
export function TableLayout({ project, items, members }: TableLayoutProps) {
  const stateById = new Map(project.states.map((state) => [state.id, state]));
  const memberById = new Map(members.map((member) => [member.userId, member]));

  if (items.length === 0) {
    return (
      <div className="px-4 pb-10">
        <EmptyState
          title="No work items yet"
          description={`Create the first item in ${project.name} and it will appear here with its state, priority and target date.`}
        />
      </div>
    );
  }

  return (
    <div className="px-4 pb-10">
      <div className="scroll-x rounded-xl border border-border-subtle bg-surface">
        <table className="w-full min-w-[52rem] border-collapse text-left">
          <caption className="sr-only">
            Work items in {project.name}, with state, priority, assignees and target date.
          </caption>
          <thead>
            <tr className="border-b border-border-subtle">
              <Th className="w-[42%]">Title</Th>
              <Th className="w-[16%]">State</Th>
              <Th className="w-[14%]">Priority</Th>
              <Th className="w-[18%]">Assignees</Th>
              <Th className="w-[10%]">Target</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {items.map((item) => {
              const state = item.stateId ? stateById.get(item.stateId) : undefined;
              const target = formatDate(item.targetDate);
              const overdue = isOverdue(item.targetDate, state?.group);

              return (
                <tr
                  key={item.id}
                  className="transition-colors duration-150 ease-out hover:bg-hover"
                >
                  <Td>
                    <div className="flex items-center gap-2">
                      <span className="shrink-0 font-mono text-2xs tracking-wide text-tertiary">
                        {identifierFor(project.key, item.sequence)}
                      </span>
                      <ItemLink
                        className="min-w-0 truncate text-sm text-primary hover:underline"
                        id={item.id}
                      >
                        {item.title}
                      </ItemLink>
                    </div>
                  </Td>

                  <Td>
                    {state ? (
                      <span className="flex items-center gap-1.5 text-sm text-secondary">
                        <StateDot group={state.group} />
                        {state.name}
                      </span>
                    ) : (
                      <span className="text-sm text-tertiary">No state</span>
                    )}
                  </Td>

                  <Td>
                    <span className="flex items-center gap-1.5 text-sm text-secondary">
                      <PriorityIcon priority={item.priority} decorative />
                      {PRIORITY_LABEL[item.priority]}
                    </span>
                  </Td>

                  <Td>
                    <AssigneeCell ids={item.assigneeIds} memberById={memberById} />
                  </Td>

                  <Td>
                    <span
                      className={cn(
                        'text-sm whitespace-nowrap',
                        overdue ? 'text-danger' : 'text-secondary',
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
  return <th className={cn('label-caps px-3 py-2', className)}>{children}</th>;
}

function Td({ children }: { children: ReactNode }) {
  return <td className="max-w-0 px-3 py-2 align-middle">{children}</td>;
}

interface AssigneeCellProps {
  ids: string[] | undefined;
  memberById: Map<string, MemberSummary>;
}

/**
 * `workItem.list` does not join the assignee table, so `ids` is undefined here
 * today — see the note on `WorkItemView`. The cell says so plainly rather than
 * claiming the item is unassigned, which would be a lie the user could act on.
 */
function AssigneeCell({ ids, memberById }: AssigneeCellProps) {
  if (ids === undefined) {
    return (
      <span className="text-sm text-tertiary" title="Open the work item to see its assignees">
        Not loaded
      </span>
    );
  }

  if (ids.length === 0) {
    return <span className="text-sm text-tertiary">Unassigned</span>;
  }

  return (
    <ul className="flex items-center gap-1">
      {ids.slice(0, 4).map((id) => {
        const member = memberById.get(id);
        const name = member?.displayName ?? member?.name ?? 'Unknown member';
        return (
          <li key={id}>
            <span
              title={name}
              className="flex h-6 w-6 items-center justify-center rounded-full bg-muted font-mono text-2xs font-medium text-secondary"
            >
              {initials(name)}
              <span className="sr-only">{name}</span>
            </span>
          </li>
        );
      })}
      {ids.length > 4 ? <li className="text-xs text-tertiary">+{ids.length - 4}</li> : null}
    </ul>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '?';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}
