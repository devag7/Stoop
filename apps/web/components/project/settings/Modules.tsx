'use client';

import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useState } from 'react';
import { DeleteButton, Labelled, Section, inputClass } from './shared';

const MODULE_STATUSES = [
  { value: 'backlog' as const, label: 'Backlog' },
  { value: 'planned' as const, label: 'Planned' },
  { value: 'in_progress' as const, label: 'In progress' },
  { value: 'paused' as const, label: 'Paused' },
  { value: 'completed' as const, label: 'Completed' },
  { value: 'cancelled' as const, label: 'Cancelled' },
];

type ModuleStatus = (typeof MODULE_STATUSES)[number]['value'];

/**
 * Larger pieces of a project — "billing", "onboarding revamp" — that outlive
 * any one cycle. Tasks join one from their own page, for the same reason they
 * join a cycle there.
 */
export function Modules({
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

  const modules = trpc.module.list.useQuery(
    { workspaceId, projectId },
    { enabled: Boolean(workspaceId) },
  );
  const refresh = () => utils.module.list.invalidate();

  const create = trpc.module.create.useMutation({
    onSuccess: async () => {
      setName('');
      await refresh();
    },
  });
  const update = trpc.module.update.useMutation({ onSuccess: refresh });
  const remove = trpc.module.delete.useMutation({ onSuccess: refresh });
  const error = create.error ?? update.error ?? remove.error;
  const list = modules.data?.modules ?? [];

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim()) return;
    create.mutate({ workspaceId, projectId, name: name.trim() });
  }

  return (
    <Section title="Modules" description="Bigger pieces of the project that span several cycles.">
      {modules.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : list.length === 0 ? (
        <p className="text-tertiary text-xs">No modules yet.</p>
      ) : (
        <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
          {list.map((module) => (
            <li className="flex flex-wrap items-center gap-2 bg-surface px-3 py-2" key={module.id}>
              <input
                aria-label={`Name of ${module.name}`}
                className={cn(inputClass, 'min-w-32 flex-1')}
                defaultValue={module.name}
                disabled={!canManage}
                onBlur={(event) => {
                  const next = event.target.value.trim();
                  if (workspaceId && next && next !== module.name) {
                    update.mutate({ workspaceId, id: module.id, name: next });
                  }
                }}
              />
              <input
                aria-label={`Target date of ${module.name}`}
                className={cn(inputClass, 'w-36')}
                disabled={!canManage}
                onChange={(event) =>
                  workspaceId &&
                  update.mutate({
                    workspaceId,
                    id: module.id,
                    targetDate: event.target.value || null,
                  })
                }
                type="date"
                value={module.targetDate ?? ''}
              />
              <select
                aria-label={`Status of ${module.name}`}
                className={cn(inputClass, 'w-32')}
                disabled={!canManage}
                onChange={(event) =>
                  workspaceId &&
                  update.mutate({
                    workspaceId,
                    id: module.id,
                    status: event.target.value as ModuleStatus,
                  })
                }
                value={module.status}
              >
                {MODULE_STATUSES.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </select>
              {canManage ? (
                <DeleteButton
                  confirmLabel="Delete — its tasks stay"
                  label={`Delete ${module.name}`}
                  onConfirm={() => workspaceId && remove.mutate({ workspaceId, id: module.id })}
                  pending={remove.isPending}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
          <Labelled label="New module">
            <input
              className={inputClass}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
              placeholder="Billing"
              value={name}
            />
          </Labelled>
          <Button disabled={!name.trim()} loading={create.isPending} size="sm" type="submit">
            Add module
          </Button>
        </form>
      ) : null}

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */
