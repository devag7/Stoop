'use client';

import { EmptyState } from '@/components/EmptyState';
import { PriorityIcon } from '@/components/PriorityIcon';
import { StateDot } from '@/components/StateDot';
import { ItemLink } from '@/components/work-item/ItemLink';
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

export interface ListLayoutProps {
  project: ProjectDetail;
  items: WorkItemView[];
}

/**
 * The dense view. One row per item, grouped by state.
 *
 * Rows are 32px because the product default is 14px type on a 4px grid — the
 * point of this layout is fitting a sprint on one screen, and a 16px base would
 * cost a third of every row to leading nobody reads.
 */
export function ListLayout({ project, items }: ListLayoutProps) {
  const grouped = groupByState(items, project.states);

  const sections = project.states.map((state) => ({
    key: state.id,
    name: state.name,
    group: state.group,
    items: grouped.byState.get(state.id) ?? [],
  }));

  if (grouped.stateless.length > 0) {
    sections.push({
      key: 'none',
      name: 'No state',
      group: 'backlog' as StateGroup,
      items: grouped.stateless,
    });
  }

  if (sections.length === 0) {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 pb-10">
        <EmptyState
          title="This project has no workflow states"
          description="Add states such as Backlog, In progress and Done in project settings, then work items will group under them here."
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-10">
      {sections.map((section) => (
        <section key={section.key} className="mb-6">
          <header className="sticky top-12 z-10 flex items-center gap-2 border-b border-border-subtle bg-canvas py-2">
            <StateDot group={section.group} />
            <h2 className="font-sans text-sm font-semibold tracking-tight text-primary">
              {section.name}
            </h2>
            <span className="rounded-full bg-muted px-1.5 text-2xs font-medium text-secondary">
              {section.items.length}
            </span>
          </header>

          {section.items.length === 0 ? (
            <EmptyState
              size="sm"
              className="mt-2"
              title={`Nothing in ${section.name}`}
              description="Move a work item into this state, or create one here."
            />
          ) : (
            <ul className="divide-y divide-border-subtle">
              {section.items.map((item) => (
                <ListRow
                  key={item.id}
                  item={item}
                  group={section.group}
                  identifier={identifierFor(project.key, item.sequence)}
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
}

function ListRow({ item, group, identifier }: ListRowProps) {
  const target = formatDate(item.targetDate);
  const overdue = isOverdue(item.targetDate, group);

  return (
    <li className="flex h-8 items-center gap-3 px-1 transition-colors duration-150 ease-out hover:bg-hover">
      <PriorityIcon priority={item.priority} />
      <span className="w-20 shrink-0 font-mono text-2xs tracking-wide text-tertiary">
        {identifier}
      </span>
      <ItemLink
        className="min-w-0 flex-1 truncate text-sm text-primary hover:underline"
        id={item.id}
      >
        {item.title}
      </ItemLink>
      {target ? (
        <span className={cn('shrink-0 text-xs', overdue ? 'text-danger' : 'text-tertiary')}>
          {target}
        </span>
      ) : null}
    </li>
  );
}
