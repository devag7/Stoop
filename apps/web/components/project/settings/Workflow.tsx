'use client';

import { Button } from '@/components/ui/Button';
import { StateDot } from '@/components/work-item/StateDot';
import { trpc } from '@/lib/trpc';
import type { StateGroup } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useState } from 'react';
import { Labelled, Section, inputClass, textButton } from './shared';

const GROUPS: Array<{ value: StateGroup; label: string }> = [
  { value: 'backlog', label: 'Backlog' },
  { value: 'unstarted', label: 'Not started' },
  { value: 'started', label: 'In progress' },
  { value: 'completed', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' },
];

interface State {
  id: string;
  name: string;
  group: StateGroup;
  color: string | null;
  isDefault: boolean;
}

export function Workflow({
  workspaceId,
  projectId,
  states,
  canManage,
}: {
  workspaceId: string | undefined;
  projectId: string;
  states: State[];
  canManage: boolean;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [group, setGroup] = useState<StateGroup>('unstarted');

  const refresh = async () => {
    await Promise.all([
      utils.project.byId.invalidate({ workspaceId, id: projectId }),
      utils.workItem.list.invalidate(),
    ]);
  };

  const create = trpc.state.create.useMutation({
    onSuccess: async () => {
      setName('');
      await refresh();
    },
  });
  const update = trpc.state.update.useMutation({ onSuccess: refresh });
  const reorder = trpc.state.reorder.useMutation({ onSuccess: refresh });
  const remove = trpc.state.delete.useMutation({ onSuccess: refresh });

  const error = create.error ?? update.error ?? reorder.error ?? remove.error;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim()) return;
    create.mutate({ workspaceId, projectId, name: name.trim(), group });
  }

  return (
    <Section
      title="Workflow"
      description="The columns on the board, in order. Each belongs to a group, which is what reports and the home screen use to tell started work from done work."
    >
      <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
        {states.map((state, index) => (
          <li className="flex flex-wrap items-center gap-2 bg-surface px-3 py-2" key={state.id}>
            <StateDot group={state.group} />
            <input
              aria-label={`Name of ${state.name}`}
              className={cn(inputClass, 'min-w-32 flex-1')}
              defaultValue={state.name}
              disabled={!canManage}
              onBlur={(event) => {
                const next = event.target.value.trim();
                if (workspaceId && next && next !== state.name) {
                  update.mutate({ workspaceId, id: state.id, name: next });
                }
              }}
            />
            <input
              aria-label={`Colour of ${state.name}`}
              className="h-7 w-8 cursor-pointer rounded border border-border-subtle bg-surface p-0.5 disabled:cursor-not-allowed"
              defaultValue={state.color ?? '#6b7280'}
              disabled={!canManage}
              onBlur={(event) =>
                workspaceId &&
                event.target.value !== state.color &&
                update.mutate({ workspaceId, id: state.id, color: event.target.value })
              }
              type="color"
            />
            <select
              aria-label={`Group of ${state.name}`}
              className={cn(inputClass, 'w-32')}
              disabled={!canManage}
              onChange={(event) =>
                workspaceId &&
                update.mutate({
                  workspaceId,
                  id: state.id,
                  group: event.target.value as StateGroup,
                })
              }
              value={state.group}
            >
              {GROUPS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>

            {state.isDefault ? (
              <span className="rounded bg-accent-subtle px-1.5 py-0.5 font-medium text-[10px] text-accent-subtle-text uppercase tracking-caps">
                Default
              </span>
            ) : canManage ? (
              <button
                className={textButton}
                onClick={() =>
                  workspaceId && update.mutate({ workspaceId, id: state.id, isDefault: true })
                }
                title="New tasks start here"
                type="button"
              >
                Make default
              </button>
            ) : null}

            {canManage ? (
              <span className="ml-auto flex items-center gap-0.5">
                <button
                  aria-label={`Move ${state.name} up`}
                  className={textButton}
                  disabled={index === 0 || reorder.isPending}
                  onClick={() =>
                    workspaceId && reorder.mutate({ workspaceId, id: state.id, index: index - 1 })
                  }
                  type="button"
                >
                  ↑
                </button>
                <button
                  aria-label={`Move ${state.name} down`}
                  className={textButton}
                  disabled={index === states.length - 1 || reorder.isPending}
                  onClick={() =>
                    workspaceId && reorder.mutate({ workspaceId, id: state.id, index: index + 1 })
                  }
                  type="button"
                >
                  ↓
                </button>
                <button
                  className={cn(textButton, 'hover:text-danger')}
                  disabled={state.isDefault || remove.isPending}
                  onClick={() => workspaceId && remove.mutate({ workspaceId, id: state.id })}
                  title={
                    state.isDefault ? 'The default column cannot be deleted' : 'Delete this column'
                  }
                  type="button"
                >
                  Delete
                </button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>

      {canManage ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
          <Labelled label="New column">
            <input
              className={inputClass}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              placeholder="In review"
              value={name}
            />
          </Labelled>
          <Labelled label="Group">
            <select
              className={inputClass}
              onChange={(event) => setGroup(event.target.value as StateGroup)}
              value={group}
            >
              {GROUPS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Labelled>
          <Button disabled={!name.trim()} loading={create.isPending} size="sm" type="submit">
            Add column
          </Button>
        </form>
      ) : (
        <p className="text-tertiary text-xs">Changing the workflow needs an admin.</p>
      )}

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */
