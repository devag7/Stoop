'use client';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useEffect, useState } from 'react';

/**
 * Goals, and the targets that measure them.
 *
 * The number on a goal is never typed in. It is the mean of its targets, and
 * each target's progress is measured from where it started rather than from
 * zero — a target that goes from 4,000 to 5,000 is 0% done at 4,000, not 80%.
 * That single decision is why the figure here is worth reading at all; a
 * progress bar somebody drags is a progress bar nobody believes.
 *
 * A goal with no targets shows 0% and says why. It is the honest answer —
 * nothing is being measured — and it is the prompt to add the first one.
 */

const STATUSES = [
  { value: 'draft' as const, label: 'Draft', tone: 'text-tertiary' },
  { value: 'on_track' as const, label: 'On track', tone: 'text-success' },
  { value: 'at_risk' as const, label: 'At risk', tone: 'text-warning' },
  { value: 'off_track' as const, label: 'Off track', tone: 'text-danger' },
  { value: 'completed' as const, label: 'Completed', tone: 'text-success' },
  { value: 'cancelled' as const, label: 'Cancelled', tone: 'text-tertiary' },
];

export function Goals({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const goals = trpc.goal.list.useQuery({ workspaceId }, { enabled: ready });

  const refresh = () => {
    void utils.goal.list.invalidate();
  };

  const create = trpc.goal.create.useMutation({
    onSuccess: (goal) => {
      setName('');
      setCreating(false);
      setOpen(goal.id);
      refresh();
    },
  });
  const update = trpc.goal.update.useMutation({ onSuccess: refresh });
  const remove = trpc.goal.remove.useMutation({ onSuccess: refresh });

  const items = goals.data?.goals ?? [];

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim()) return;
    create.mutate({ workspaceId, name: name.trim() });
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-10">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="label-caps">{workspace.data?.name ?? 'Workspace'}</p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">Goals</h1>
          <p className="max-w-prose text-secondary text-sm">
            What a quarter is for, and how far along it is. Progress is measured from the targets
            underneath — there is no percentage to type in, deliberately.
          </p>
        </div>
        {items.length > 0 ? (
          <Button size="sm" onClick={() => setCreating((value) => !value)}>
            {creating ? 'Cancel' : 'New goal'}
          </Button>
        ) : null}
      </header>

      {creating ? (
        <form
          className="flex items-center gap-2 rounded-lg border border-border-subtle bg-subtle p-2"
          onSubmit={submit}
        >
          <input
            aria-label="Goal name"
            className="min-w-0 flex-1 bg-transparent px-1.5 text-primary text-sm outline-none placeholder:text-disabled"
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
            placeholder="Cut time-to-first-response in half"
            ref={(element) => element?.focus()}
            value={name}
          />
          <Button type="submit" size="sm" loading={create.isPending} disabled={!name.trim()}>
            Create
          </Button>
        </form>
      ) : null}

      {create.error ? (
        <p className="text-danger text-xs" role="alert">
          {create.error.message}
        </p>
      ) : null}

      {goals.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : items.length === 0 ? (
        <EmptyState
          title="No goals yet"
          description="A goal is a sentence about an outcome, with one or two numbers under it that say whether it happened. Two or three per quarter is plenty."
          action={<Button onClick={() => setCreating(true)}>New goal</Button>}
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((goal) => {
            const percent = Math.round(goal.progress * 100);
            const status = STATUSES.find((entry) => entry.value === goal.status);

            return (
              <li
                className="overflow-hidden rounded-lg border border-border-subtle bg-surface"
                key={goal.id}
              >
                <div className="flex flex-col gap-2 px-3.5 py-3">
                  <div className="flex items-start gap-3">
                    <button
                      className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
                      onClick={() => setOpen((current) => (current === goal.id ? null : goal.id))}
                      type="button"
                    >
                      <span className="truncate font-semibold text-[13.5px] text-primary">
                        {goal.name}
                      </span>
                      <span className="text-2xs text-tertiary">
                        {goal.targets.length === 0
                          ? 'Nothing measured yet'
                          : `${goal.targets.length} ${goal.targets.length === 1 ? 'target' : 'targets'}`}
                        {goal.endDate ? ` · by ${goal.endDate}` : ''}
                      </span>
                    </button>

                    <select
                      aria-label={`Status of ${goal.name}`}
                      className={cn(
                        'shrink-0 rounded-md border border-border-subtle bg-surface px-1.5 py-1',
                        'font-medium text-2xs outline-none',
                        status?.tone ?? 'text-secondary',
                      )}
                      onChange={(event) =>
                        workspaceId &&
                        update.mutate({
                          workspaceId,
                          id: goal.id,
                          status: event.target.value as (typeof STATUSES)[number]['value'],
                        })
                      }
                      value={goal.status}
                    >
                      {STATUSES.map((entry) => (
                        <option key={entry.value} value={entry.value}>
                          {entry.label}
                        </option>
                      ))}
                    </select>

                    <span className="w-9 shrink-0 text-right font-mono font-semibold text-primary text-sm tabular-nums">
                      {percent}%
                    </span>
                  </div>

                  {/*
                    A bar rather than only a number, and it is never animated
                    from zero on load: a goal at 4% that sweeps up to 4% every
                    time the page opens reads as movement that did not happen.
                  */}
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        'h-full rounded-full',
                        goal.status === 'off_track'
                          ? 'bg-danger'
                          : goal.status === 'at_risk'
                            ? 'bg-warning'
                            : 'bg-success',
                      )}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>

                {open === goal.id ? (
                  <Targets
                    goalId={goal.id}
                    targets={goal.targets}
                    workspaceId={workspaceId}
                    onChanged={refresh}
                    onDeleteGoal={() => workspaceId && remove.mutate({ workspaceId, id: goal.id })}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

interface Target {
  id: string;
  name: string;
  kind: string;
  unit: string | null;
  startValue: number;
  targetValue: number;
  currentValue: number;
}

function Targets({
  workspaceId,
  goalId,
  targets,
  onChanged,
  onDeleteGoal,
}: {
  workspaceId: string | undefined;
  goalId: string;
  targets: Target[];
  onChanged: () => void;
  onDeleteGoal: () => void;
}) {
  const [name, setName] = useState('');
  const [start, setStart] = useState('0');
  const [target, setTarget] = useState('100');

  const add = trpc.goal.addTarget.useMutation({
    onSuccess: () => {
      setName('');
      onChanged();
    },
  });
  const setValue = trpc.goal.setTargetValue.useMutation({ onSuccess: onChanged });
  const removeTarget = trpc.goal.removeTarget.useMutation({ onSuccess: onChanged });

  return (
    <div className="flex flex-col gap-2.5 border-border-subtle border-t bg-subtle px-3.5 py-3">
      {targets.length === 0 ? (
        <p className="text-tertiary text-xs">
          Nothing is being measured yet, which is why this goal reads 0%.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {targets.map((entry) => (
            <li className="flex items-center gap-2" key={entry.id}>
              <span className="min-w-0 flex-1 truncate text-secondary text-xs">{entry.name}</span>
              <input
                aria-label={`Current value for ${entry.name}`}
                className="w-20 rounded-md border border-border-subtle bg-surface px-1.5 py-0.5 text-right font-mono text-primary text-xs tabular-nums outline-none"
                defaultValue={entry.currentValue}
                // Committed on blur rather than on every keystroke: a target is
                // a number people retype, and a write per character is a write
                // per character.
                onBlur={(event) => {
                  const next = Number(event.target.value);
                  if (!workspaceId || Number.isNaN(next) || next === entry.currentValue) return;
                  setValue.mutate({ workspaceId, targetId: entry.id, currentValue: next });
                }}
                type="number"
              />
              <span className="w-24 shrink-0 font-mono text-2xs text-tertiary tabular-nums">
                of {entry.targetValue}
                {entry.unit ? ` ${entry.unit}` : ''}
              </span>
              <button
                aria-label={`Remove the ${entry.name} target`}
                className="shrink-0 rounded px-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-danger"
                onClick={() =>
                  workspaceId && removeTarget.mutate({ workspaceId, targetId: entry.id })
                }
                type="button"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="flex flex-wrap items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!workspaceId || !name.trim()) return;
          add.mutate({
            workspaceId,
            goalId,
            name: name.trim(),
            startValue: Number(start) || 0,
            targetValue: Number(target) || 0,
          });
        }}
      >
        <input
          aria-label="What to measure"
          className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-xs outline-none placeholder:text-disabled"
          maxLength={200}
          onChange={(event) => setName(event.target.value)}
          placeholder="Median first response, minutes"
          value={name}
        />
        <input
          aria-label="Starting value"
          className="w-16 rounded-md border border-border-subtle bg-surface px-1.5 py-1 text-right font-mono text-primary text-xs outline-none"
          onChange={(event) => setStart(event.target.value)}
          type="number"
          value={start}
        />
        <span className="text-2xs text-tertiary">→</span>
        <input
          aria-label="Target value"
          className="w-16 rounded-md border border-border-subtle bg-surface px-1.5 py-1 text-right font-mono text-primary text-xs outline-none"
          onChange={(event) => setTarget(event.target.value)}
          type="number"
          value={target}
        />
        <Button type="submit" size="sm" loading={add.isPending} disabled={!name.trim()}>
          Add
        </Button>
      </form>

      {add.error ? <p className="text-danger text-2xs">{add.error.message}</p> : null}

      <div className="flex justify-end">
        <button
          className="rounded px-1.5 py-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-danger"
          onClick={onDeleteGoal}
          type="button"
        >
          Delete this goal
        </button>
      </div>
    </div>
  );
}
