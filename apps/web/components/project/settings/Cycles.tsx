'use client';

import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useState } from 'react';
import { DeleteButton, Labelled, Section, inputClass } from './shared';

const CYCLE_STATUSES = [
  { value: 'draft' as const, label: 'Draft' },
  { value: 'upcoming' as const, label: 'Upcoming' },
  { value: 'active' as const, label: 'Active' },
  { value: 'completed' as const, label: 'Completed' },
  { value: 'cancelled' as const, label: 'Cancelled' },
];

type CycleStatus = (typeof CYCLE_STATUSES)[number]['value'];

/**
 * Sprints, by another name.
 *
 * Only the lifecycle lives here — name, dates, status. Which tasks are *in* a
 * cycle is decided from the task itself, where the decision is actually made,
 * rather than from a picker on this page listing the whole backlog.
 */
export function Cycles({
  workspaceId,
  projectId,
  canManage,
}: {
  workspaceId: string | undefined;
  projectId: string;
  canManage: boolean;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const cycles = trpc.cycle.list.useQuery(
    { workspaceId, projectId },
    { enabled: Boolean(workspaceId) },
  );

  const refresh = () => utils.cycle.list.invalidate();

  const create = trpc.cycle.create.useMutation({
    onSuccess: async () => {
      setName('');
      setStartDate('');
      setEndDate('');
      await refresh();
    },
  });
  const update = trpc.cycle.update.useMutation({ onSuccess: refresh });
  // Tasks in a deleted cycle are released back to no cycle, not deleted, so
  // the board has to be told as well as the list.
  const remove = trpc.cycle.delete.useMutation({
    onSuccess: async () => {
      await Promise.all([refresh(), utils.workItem.list.invalidate()]);
    },
  });
  const error = create.error ?? update.error ?? remove.error;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim()) return;
    create.mutate({
      workspaceId,
      projectId,
      name: name.trim(),
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
    });
  }

  const list = cycles.data?.cycles ?? [];

  return (
    <Section
      title="Cycles"
      description="Time-boxed stretches of work. A task joins a cycle from its own page."
    >
      {cycles.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : list.length === 0 ? (
        <p className="text-tertiary text-xs">No cycles yet.</p>
      ) : (
        <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
          {list.map((cycle) => (
            <li className="flex flex-wrap items-center gap-2 bg-surface px-3 py-2" key={cycle.id}>
              <input
                aria-label={`Name of ${cycle.name}`}
                className={cn(inputClass, 'min-w-32 flex-1')}
                defaultValue={cycle.name}
                disabled={!canManage}
                onBlur={(event) => {
                  const next = event.target.value.trim();
                  if (workspaceId && next && next !== cycle.name) {
                    update.mutate({ workspaceId, id: cycle.id, name: next });
                  }
                }}
              />
              <input
                aria-label={`Start of ${cycle.name}`}
                className={cn(inputClass, 'w-36')}
                disabled={!canManage}
                onChange={(event) =>
                  workspaceId &&
                  update.mutate({
                    workspaceId,
                    id: cycle.id,
                    startDate: event.target.value || null,
                  })
                }
                type="date"
                value={cycle.startDate ?? ''}
              />
              <input
                aria-label={`End of ${cycle.name}`}
                className={cn(inputClass, 'w-36')}
                disabled={!canManage}
                onChange={(event) =>
                  workspaceId &&
                  update.mutate({ workspaceId, id: cycle.id, endDate: event.target.value || null })
                }
                type="date"
                value={cycle.endDate ?? ''}
              />
              <select
                aria-label={`Status of ${cycle.name}`}
                className={cn(inputClass, 'w-32')}
                disabled={!canManage}
                onChange={(event) =>
                  workspaceId &&
                  update.mutate({
                    workspaceId,
                    id: cycle.id,
                    status: event.target.value as CycleStatus,
                  })
                }
                value={cycle.status}
              >
                {CYCLE_STATUSES.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </select>
              {canManage ? (
                <DeleteButton
                  confirmLabel="Delete — its tasks stay"
                  label={`Delete ${cycle.name}`}
                  onConfirm={() => workspaceId && remove.mutate({ workspaceId, id: cycle.id })}
                  pending={remove.isPending}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
          <Labelled label="New cycle">
            <input
              className={inputClass}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
              placeholder="Sprint 14"
              value={name}
            />
          </Labelled>
          <Labelled label="Starts">
            <input
              className={inputClass}
              onChange={(event) => setStartDate(event.target.value)}
              type="date"
              value={startDate}
            />
          </Labelled>
          <Labelled label="Ends">
            <input
              className={inputClass}
              onChange={(event) => setEndDate(event.target.value)}
              type="date"
              value={endDate}
            />
          </Labelled>
          <Button disabled={!name.trim()} loading={create.isPending} size="sm" type="submit">
            Add cycle
          </Button>
        </form>
      ) : null}

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */
