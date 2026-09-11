'use client';

import { Skeleton } from '@/components/Skeleton';
import { StateDot } from '@/components/StateDot';
import { Button } from '@/components/ui/Button';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import type { StateGroup } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';

/**
 * Everything about a project that is set up once and then lived with: what it
 * is called, the columns work moves through, and the labels it is sorted by.
 *
 * Every procedure behind this page existed, with tests, and none of it was
 * reachable — a project's workflow was whatever the template gave it, forever,
 * and a label could only be added by writing SQL. Each row here saves on its
 * own, like the task panel, so two people tidying the same project do not
 * overwrite each other with a stale form.
 */

const GROUPS: Array<{ value: StateGroup; label: string }> = [
  { value: 'backlog', label: 'Backlog' },
  { value: 'unstarted', label: 'Not started' },
  { value: 'started', label: 'In progress' },
  { value: 'completed', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' },
];

export function ProjectSettings({
  workspaceSlug,
  projectId,
}: {
  workspaceSlug: string;
  projectId: string;
}) {
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const project = trpc.project.byId.useQuery({ workspaceId, id: projectId }, { enabled: ready });

  // `project:manage_settings` is admin and above; the workflow section is shown
  // to everyone but only editable by them. The API is still what decides.
  const role = workspace.data?.role;
  const canManage = role === 'admin' || role === 'owner';
  // `cycle:manage` is a member permission — planning the next sprint is part of
  // doing the work, not administering the workspace.
  const canCycle = canManage || role === 'member';

  if (workspace.isPending || project.isPending) {
    return (
      <Page>
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-40 w-full" />
      </Page>
    );
  }

  if (!project.data) {
    return (
      <Page>
        <p className="text-secondary text-sm">This project could not be found.</p>
      </Page>
    );
  }

  return (
    <Page>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="label-caps">
            {project.data.key} · {workspace.data?.name}
          </p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
            Project settings
          </h1>
        </div>
        <Link
          className="text-link text-sm hover:underline"
          href={`/w/${workspaceSlug}/p/${projectId}`}
        >
          Back to the board
        </Link>
      </header>

      <General
        description={project.data.description ?? null}
        name={project.data.name}
        projectId={projectId}
        startDate={project.data.startDate ?? null}
        targetDate={project.data.targetDate ?? null}
        workspaceId={workspaceId}
        workspaceSlug={workspaceSlug}
        archived={Boolean(project.data.archivedAt)}
        canDelete={canManage}
      />

      <Workflow
        canManage={canManage}
        projectId={projectId}
        states={project.data.states}
        workspaceId={workspaceId}
      />

      <Cycles canManage={canCycle} projectId={projectId} workspaceId={workspaceId} />

      <Modules canManage={canCycle} projectId={projectId} workspaceId={workspaceId} />

      <Estimates canManage={canManage} projectId={projectId} workspaceId={workspaceId} />

      <Fields canManage={canManage} projectId={projectId} workspaceId={workspaceId} />

      <Labels workspaceId={workspaceId} />
    </Page>
  );
}

/* -------------------------------------------------------------------------- */

function General(props: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  projectId: string;
  name: string;
  description: string | null;
  startDate: string | null;
  targetDate: string | null;
  archived: boolean;
  canDelete: boolean;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState(props.name);
  const [description, setDescription] = useState(props.description ?? '');

  const refresh = async () => {
    await Promise.all([
      utils.project.byId.invalidate({ workspaceId: props.workspaceId, id: props.projectId }),
      utils.project.list.invalidate(),
    ]);
  };

  const update = trpc.project.update.useMutation({ onSuccess: refresh });
  const archive = trpc.project.archive.useMutation({ onSuccess: refresh });

  const save = (fields: Omit<Parameters<typeof update.mutate>[0], 'id' | 'workspaceId'>) => {
    if (!props.workspaceId) return;
    update.mutate({ ...fields, workspaceId: props.workspaceId, id: props.projectId });
  };

  return (
    <Section title="General">
      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label="Name">
          <input
            className={inputClass}
            onBlur={() => name.trim() && name.trim() !== props.name && save({ name: name.trim() })}
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        </Labelled>
        <div className="grid grid-cols-2 gap-2">
          <Labelled label="Starts">
            <input
              className={inputClass}
              onChange={(event) => save({ startDate: event.target.value || null })}
              type="date"
              value={props.startDate ?? ''}
            />
          </Labelled>
          <Labelled label="Due">
            <input
              className={inputClass}
              onChange={(event) => save({ targetDate: event.target.value || null })}
              type="date"
              value={props.targetDate ?? ''}
            />
          </Labelled>
        </div>
      </div>
      <Labelled label="Description">
        <textarea
          className={cn(inputClass, 'min-h-20 resize-y')}
          onBlur={() =>
            description !== (props.description ?? '') &&
            save({ description: description.trim() || null })
          }
          onChange={(event) => setDescription(event.target.value)}
          placeholder="What this project is for, in a sentence or two."
          value={description}
        />
      </Labelled>

      {update.error ? <p className="text-danger text-xs">{update.error.message}</p> : null}

      <div className="flex items-center justify-between gap-3 border-border-subtle border-t pt-3">
        <p className="text-tertiary text-xs">
          Archiving takes the project off the sidebar and keeps every task, comment and link.
        </p>
        <Button
          loading={archive.isPending}
          onClick={() =>
            props.workspaceId &&
            archive.mutate({
              workspaceId: props.workspaceId,
              id: props.projectId,
              archived: !props.archived,
            })
          }
          size="sm"
          type="button"
          variant="ghost"
        >
          {props.archived ? 'Restore project' : 'Archive project'}
        </Button>
      </div>
      {archive.error ? <p className="text-danger text-xs">{archive.error.message}</p> : null}

      {props.canDelete ? (
        <DeleteProject
          name={props.name}
          projectId={props.projectId}
          workspaceId={props.workspaceId}
          workspaceSlug={props.workspaceSlug}
        />
      ) : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */

interface State {
  id: string;
  name: string;
  group: StateGroup;
  color: string | null;
  isDefault: boolean;
}

function Workflow({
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
function Cycles({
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
function Modules({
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

const SCALES = [
  { value: 'fibonacci' as const, label: 'Fibonacci — 1, 2, 3, 5, 8, 13' },
  { value: 'linear' as const, label: 'Linear — 1 to 5' },
  { value: 'tshirt' as const, label: 'T-shirt — XS to XL' },
  { value: 'hours' as const, label: 'Hours' },
];
type Scale = (typeof SCALES)[number]['value'];

/**
 * How work is sized. One scale is active at a time, and that is the one the
 * task panel offers; switching keeps every size already given, because a scale
 * nobody uses any more is still what last quarter's numbers were measured in.
 */
function Estimates({
  workspaceId,
  projectId,
  canManage,
}: {
  workspaceId: string | undefined;
  projectId: string;
  canManage: boolean;
}) {
  const utils = trpc.useUtils();
  const [scale, setScale] = useState<Scale>('fibonacci');

  const estimates = trpc.estimate.list.useQuery(
    { workspaceId, projectId },
    { enabled: Boolean(workspaceId) },
  );
  const refresh = () => utils.estimate.list.invalidate();

  const create = trpc.estimate.create.useMutation({ onSuccess: refresh });
  const activate = trpc.estimate.activate.useMutation({ onSuccess: refresh });
  const renameScale = trpc.estimate.update.useMutation({ onSuccess: refresh });
  const removeScale = trpc.estimate.delete.useMutation({ onSuccess: refresh });
  // Editing a point in place rather than delete-then-add: every task already
  // sized with it keeps its estimate, and the API refuses to delete a point
  // that is still in use rather than silently clearing those sizes.
  const createPoint = trpc.estimate.createPoint.useMutation({ onSuccess: refresh });
  const updatePoint = trpc.estimate.updatePoint.useMutation({ onSuccess: refresh });
  const deletePoint = trpc.estimate.deletePoint.useMutation({ onSuccess: refresh });
  const reorderPoint = trpc.estimate.reorderPoint.useMutation({ onSuccess: refresh });
  const [newPoint, setNewPoint] = useState<Record<string, string>>({});
  const error =
    create.error ??
    activate.error ??
    renameScale.error ??
    removeScale.error ??
    reorderPoint.error ??
    createPoint.error ??
    updatePoint.error ??
    deletePoint.error;

  function addPoint(estimateId: string) {
    const value = (newPoint[estimateId] ?? '').trim();
    if (!workspaceId || !value) return;
    createPoint.mutate(
      { workspaceId, estimateId, value },
      { onSuccess: () => setNewPoint((drafts) => ({ ...drafts, [estimateId]: '' })) },
    );
  }
  const list = estimates.data?.estimates ?? [];

  return (
    <Section title="Estimates" description="How work in this project is sized.">
      {estimates.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : list.length === 0 ? (
        <p className="text-tertiary text-xs">No estimate scale yet — tasks cannot be sized.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((estimate) => (
            <li
              className={cn(
                'flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2',
                estimate.isActive
                  ? 'border-border-accent bg-accent-subtle'
                  : 'border-border-subtle',
              )}
              key={estimate.id}
            >
              {canManage ? (
                <input
                  aria-label={`Name of ${estimate.name}`}
                  className="w-32 rounded bg-transparent px-1 font-medium text-primary text-sm outline-none focus:bg-surface"
                  defaultValue={estimate.name}
                  maxLength={120}
                  onBlur={(event) => {
                    const next = event.target.value.trim();
                    if (workspaceId && next && next !== estimate.name) {
                      renameScale.mutate({ workspaceId, id: estimate.id, name: next });
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                  }}
                />
              ) : (
                <span className="font-medium text-primary text-sm">{estimate.name}</span>
              )}
              <span className="flex flex-wrap items-center gap-1">
                {estimate.points.map((point, at) =>
                  canManage ? (
                    <span
                      className="group/point flex items-center rounded bg-subtle"
                      key={point.id}
                    >
                      {/*
                        Hidden until the chip is hovered or focused: a scale is
                        read far more often than it is rearranged, and arrows on
                        every chip would double its width.
                      */}
                      <button
                        aria-label={`Move ${point.value} earlier in ${estimate.name}`}
                        className="pl-1 text-2xs text-tertiary opacity-0 transition-opacity duration-fast ease-out hover:text-primary focus:opacity-100 disabled:hidden group-hover/point:opacity-100"
                        disabled={at === 0 || reorderPoint.isPending}
                        onClick={() =>
                          workspaceId &&
                          reorderPoint.mutate({ workspaceId, id: point.id, index: at - 1 })
                        }
                        type="button"
                      >
                        ‹
                      </button>
                      <input
                        aria-label={`Point ${point.value} in ${estimate.name}`}
                        className="w-12 bg-transparent py-0.5 pl-1.5 font-mono text-2xs text-secondary outline-none focus:text-primary"
                        defaultValue={point.value}
                        maxLength={60}
                        onBlur={(event) => {
                          const next = event.target.value.trim();
                          if (workspaceId && next && next !== point.value) {
                            updatePoint.mutate({ workspaceId, id: point.id, value: next });
                          }
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                        }}
                      />
                      <button
                        aria-label={`Move ${point.value} later in ${estimate.name}`}
                        className="text-2xs text-tertiary opacity-0 transition-opacity duration-fast ease-out hover:text-primary focus:opacity-100 disabled:hidden group-hover/point:opacity-100"
                        disabled={at === estimate.points.length - 1 || reorderPoint.isPending}
                        onClick={() =>
                          workspaceId &&
                          reorderPoint.mutate({ workspaceId, id: point.id, index: at + 1 })
                        }
                        type="button"
                      >
                        ›
                      </button>
                      <button
                        aria-label={`Remove ${point.value} from ${estimate.name}`}
                        className="px-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-danger disabled:opacity-40"
                        disabled={deletePoint.isPending}
                        onClick={() =>
                          workspaceId && deletePoint.mutate({ workspaceId, id: point.id })
                        }
                        type="button"
                      >
                        ×
                      </button>
                    </span>
                  ) : (
                    <span
                      className="rounded bg-subtle px-1.5 py-0.5 font-mono text-2xs text-secondary"
                      key={point.id}
                    >
                      {point.value}
                    </span>
                  ),
                )}
                {canManage ? (
                  <input
                    aria-label={`Add a point to ${estimate.name}`}
                    className="w-14 rounded border border-border-subtle border-dashed bg-transparent px-1.5 py-0.5 font-mono text-2xs text-secondary outline-none placeholder:text-disabled focus:border-border-accent"
                    disabled={createPoint.isPending}
                    maxLength={60}
                    onChange={(event) =>
                      setNewPoint((drafts) => ({ ...drafts, [estimate.id]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addPoint(estimate.id);
                      }
                    }}
                    placeholder="+ add"
                    value={newPoint[estimate.id] ?? ''}
                  />
                ) : null}
              </span>
              <span className="ml-auto">
                {estimate.isActive ? (
                  <span className="font-medium text-[10px] text-accent-subtle-text uppercase tracking-caps">
                    Active
                  </span>
                ) : canManage ? (
                  <button
                    className={textButton}
                    disabled={activate.isPending || !workspaceId}
                    onClick={() =>
                      workspaceId && activate.mutate({ workspaceId, id: estimate.id, active: true })
                    }
                    type="button"
                  >
                    Use this scale
                  </button>
                ) : null}
              </span>
              {canManage ? (
                <DeleteButton
                  confirmLabel="Delete scale"
                  label={`Delete ${estimate.name}`}
                  onConfirm={() =>
                    workspaceId && removeScale.mutate({ workspaceId, id: estimate.id })
                  }
                  pending={removeScale.isPending}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        <div className="flex flex-wrap items-end gap-2">
          <Labelled label="Add a scale">
            <select
              className={inputClass}
              onChange={(event) => setScale(event.target.value as Scale)}
              value={scale}
            >
              {SCALES.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
          </Labelled>
          <Button
            loading={create.isPending}
            onClick={() =>
              workspaceId &&
              create.mutate({
                workspaceId,
                projectId,
                name: SCALES.find((entry) => entry.value === scale)?.label.split(' —')[0] ?? scale,
                scale,
                isActive: list.length === 0,
              })
            }
            size="sm"
            type="button"
          >
            Add scale
          </Button>
        </div>
      ) : (
        <p className="text-tertiary text-xs">Changing how work is sized needs an admin.</p>
      )}

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */

const FIELD_KINDS = [
  { value: 'text', label: 'Text' },
  { value: 'long_text', label: 'Long text' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Yes or no' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date and time' },
  { value: 'select', label: 'One from a list' },
  { value: 'multi_select', label: 'Several from a list' },
  { value: 'user', label: 'Person' },
  { value: 'url', label: 'Link' },
  { value: 'email', label: 'Email' },
] as const;

type FieldKind = (typeof FIELD_KINDS)[number]['value'];

/**
 * The machine key, derived from the name.
 *
 * Importers, the REST facade and the assistant address a field by key, so it
 * has to be stable and boring. Asking a person to invent `customer_tier` next to
 * "Customer tier" is asking them to type the same thing twice, differently.
 */
function keyFor(name: string): string {
  const key = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  if (!key) return '';
  return /^[a-z]/.test(key) ? key : `f_${key}`;
}

function Fields({
  canManage,
  projectId,
  workspaceId,
}: {
  canManage: boolean;
  projectId: string;
  workspaceId: string | undefined;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  const [options, setOptions] = useState('');
  const [everywhere, setEverywhere] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);

  const fields = trpc.customField.list.useQuery(
    { workspaceId, projectId },
    { enabled: Boolean(workspaceId) },
  );

  const refresh = async () => {
    await utils.customField.list.invalidate();
  };

  const create = trpc.customField.create.useMutation({
    onSuccess: async () => {
      setName('');
      setOptions('');
      await refresh();
    },
  });
  const update = trpc.customField.update.useMutation({ onSuccess: refresh });
  const remove = trpc.customField.delete.useMutation({
    onSuccess: async () => {
      setConfirming(null);
      await refresh();
    },
  });
  const reorder = trpc.customField.reorder.useMutation({ onSuccess: refresh });
  const error = create.error ?? update.error ?? remove.error ?? reorder.error;

  const listed = kind === 'select' || kind === 'multi_select';
  const optionLabels = options
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const key = keyFor(name);
  const ready = Boolean(workspaceId && name.trim() && key && (!listed || optionLabels.length > 0));

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !ready) return;
    create.mutate({
      workspaceId,
      // Scoped to this project unless asked otherwise. A field one team needs
      // should not appear on every other team's tasks.
      ...(everywhere ? {} : { projectId }),
      key,
      name: name.trim(),
      kind,
      options: listed ? optionLabels.map((label) => ({ label })) : [],
    });
  }

  const definitions = fields.data?.definitions ?? [];
  // Order is kept per scope — this project's own fields, and the ones shared by
  // every project — so a move is one step within its own group, and the index
  // sent is a slot among those peers.
  const placeOf = (field: (typeof definitions)[number]) => {
    const peers = definitions.filter((entry) => entry.projectId === field.projectId);
    return { at: peers.findIndex((entry) => entry.id === field.id), count: peers.length };
  };

  const kindLabel = (value: string) =>
    FIELD_KINDS.find((entry) => entry.value === value)?.label ?? value;

  return (
    <Section
      title="Fields"
      description="Extra details a task can carry — a severity, a customer, a link to the design."
    >
      {fields.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : (fields.data?.definitions ?? []).length === 0 ? (
        <p className="text-tertiary text-xs">No fields yet. Tasks have the built-in ones only.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {(fields.data?.definitions ?? []).map((field) => (
            <li className="flex flex-col gap-1" key={field.id}>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={`Name of ${field.name}`}
                  className={cn(inputClass, 'min-w-40 flex-1')}
                  defaultValue={field.name}
                  disabled={!canManage}
                  onBlur={(event) => {
                    const next = event.target.value.trim();
                    if (workspaceId && next && next !== field.name) {
                      update.mutate({ workspaceId, id: field.id, name: next });
                    }
                  }}
                />
                <span className="text-2xs text-tertiary">{kindLabel(field.kind)}</span>
                <span className="text-2xs text-tertiary">
                  {field.projectId ? 'This project' : 'Every project'}
                </span>
                {canManage
                  ? (() => {
                      const { at, count } = placeOf(field);
                      return (
                        <span className="flex items-center">
                          <button
                            aria-label={`Move ${field.name} up`}
                            className={textButton}
                            disabled={at <= 0 || reorder.isPending}
                            onClick={() =>
                              workspaceId &&
                              reorder.mutate({ workspaceId, id: field.id, index: at - 1 })
                            }
                            type="button"
                          >
                            ↑
                          </button>
                          <button
                            aria-label={`Move ${field.name} down`}
                            className={textButton}
                            disabled={at === -1 || at >= count - 1 || reorder.isPending}
                            onClick={() =>
                              workspaceId &&
                              reorder.mutate({ workspaceId, id: field.id, index: at + 1 })
                            }
                            type="button"
                          >
                            ↓
                          </button>
                        </span>
                      );
                    })()
                  : null}
                <label className="flex items-center gap-1 text-2xs text-secondary">
                  <input
                    checked={field.isRequired}
                    disabled={!canManage || update.isPending}
                    onChange={(event) =>
                      workspaceId &&
                      update.mutate({
                        workspaceId,
                        id: field.id,
                        isRequired: event.target.checked,
                      })
                    }
                    type="checkbox"
                  />
                  Required
                </label>
                {/*
                  Two steps. Deleting a field destroys every answer stored under
                  it, and an answer means nothing once the field that typed it is
                  gone — there is no restoring it afterwards.
                */}
                {confirming === field.id ? (
                  <>
                    <button
                      className="rounded-md bg-danger px-2 py-1 font-medium text-2xs text-on-accent disabled:opacity-50"
                      disabled={remove.isPending}
                      onClick={() =>
                        workspaceId && remove.mutate({ workspaceId, id: field.id, confirm: true })
                      }
                      type="button"
                    >
                      Delete with its values
                    </button>
                    <button
                      className={textButton}
                      onClick={() => setConfirming(null)}
                      type="button"
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    className={cn(textButton, 'hover:text-danger')}
                    disabled={!canManage}
                    onClick={() => setConfirming(field.id)}
                    type="button"
                  >
                    Delete…
                  </button>
                )}
              </div>
              {field.options.length > 0 ? (
                <div className="flex flex-wrap gap-1 pl-1">
                  {field.options.map((option) => (
                    <span
                      className="rounded-full border border-border-subtle px-2 py-px text-2xs text-secondary"
                      key={option.id}
                    >
                      {option.label}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        <form className="flex flex-col gap-2" onSubmit={submit}>
          <div className="flex flex-wrap items-end gap-2">
            <Labelled label="New field">
              <input
                className={inputClass}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
                placeholder="Severity"
                value={name}
              />
            </Labelled>
            <Labelled label="Kind">
              <select
                className={inputClass}
                onChange={(event) => setKind(event.target.value as FieldKind)}
                value={kind}
              >
                {FIELD_KINDS.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </Labelled>
            <label className="flex items-center gap-1.5 py-1.5 text-secondary text-xs">
              <input
                checked={everywhere}
                onChange={(event) => setEverywhere(event.target.checked)}
                type="checkbox"
              />
              Every project
            </label>
            <Button disabled={!ready} loading={create.isPending} size="sm" type="submit">
              Add field
            </Button>
          </div>
          {listed ? (
            <Labelled label="Choices, one per line">
              <textarea
                className={cn(inputClass, 'min-h-20')}
                onChange={(event) => setOptions(event.target.value)}
                placeholder={'Low\nMedium\nHigh'}
                value={options}
              />
            </Labelled>
          ) : null}
        </form>
      ) : null}

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </Section>
  );
}

function Labels({ workspaceId }: { workspaceId: string | undefined }) {
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [color, setColor] = useState('#36c5f0');

  const labels = trpc.label.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });

  const refresh = async () => {
    await Promise.all([utils.label.list.invalidate(), utils.workItem.list.invalidate()]);
  };

  const create = trpc.label.create.useMutation({
    onSuccess: async () => {
      setName('');
      await refresh();
    },
  });
  const update = trpc.label.update.useMutation({ onSuccess: refresh });
  const remove = trpc.label.delete.useMutation({ onSuccess: refresh });
  const error = create.error ?? update.error ?? remove.error;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim()) return;
    // Workspace-wide rather than per project, so a "bug" label means the same
    // thing on every board and a filter by it works across all of them.
    create.mutate({ workspaceId, name: name.trim(), color });
  }

  return (
    <Section
      title="Labels"
      description="Shared across the workspace, so a label means the same thing on every board."
    >
      {labels.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <ul className="flex flex-col gap-1.5">
          {(labels.data?.labels ?? []).map((label) => (
            <li className="flex items-center gap-2" key={label.id}>
              <input
                aria-label={`Colour of ${label.name}`}
                className="h-7 w-8 cursor-pointer rounded border border-border-subtle bg-surface p-0.5"
                defaultValue={label.color ?? '#6b7280'}
                onBlur={(event) =>
                  workspaceId &&
                  event.target.value !== label.color &&
                  update.mutate({ workspaceId, id: label.id, color: event.target.value })
                }
                type="color"
              />
              <input
                aria-label={`Name of ${label.name}`}
                className={cn(inputClass, 'flex-1')}
                defaultValue={label.name}
                onBlur={(event) => {
                  const next = event.target.value.trim();
                  if (workspaceId && next && next !== label.name) {
                    update.mutate({ workspaceId, id: label.id, name: next });
                  }
                }}
              />
              <button
                className={cn(textButton, 'hover:text-danger')}
                disabled={remove.isPending}
                onClick={() => workspaceId && remove.mutate({ workspaceId, id: label.id })}
                type="button"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <input
          aria-label="New label colour"
          className="h-8 w-9 cursor-pointer rounded border border-border-subtle bg-surface p-0.5"
          onChange={(event) => setColor(event.target.value)}
          type="color"
          value={color}
        />
        <Labelled label="New label">
          <input
            className={inputClass}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            placeholder="customer-reported"
            value={name}
          />
        </Labelled>
        <Button disabled={!name.trim()} loading={create.isPending} size="sm" type="submit">
          Add label
        </Button>
      </form>

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */

const inputClass =
  'rounded-md border border-border-subtle bg-surface px-2.5 py-1.5 text-primary text-sm outline-none placeholder:text-disabled focus:border-border-accent disabled:opacity-60';

const textButton =
  'rounded px-1.5 py-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary disabled:opacity-40';

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">{children}</div>;
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="font-semibold text-primary text-sm">{title}</h2>
        {description ? <p className="text-tertiary text-xs">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Delete, then a second click on the same spot to mean it.
 *
 * The confirmation says what survives, because the question people have at
 * that moment is "do I lose the tasks", and the answer for a cycle or a module
 * is no.
 */
function DeleteButton({
  label,
  confirmLabel,
  pending,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  pending: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);

  return armed ? (
    <span className="flex items-center gap-1">
      <button
        className="rounded-md bg-danger px-2 py-1 font-medium text-2xs text-on-accent disabled:opacity-50"
        disabled={pending}
        onClick={onConfirm}
        type="button"
      >
        {confirmLabel}
      </button>
      <button className={textButton} onClick={() => setArmed(false)} type="button">
        Keep
      </button>
    </span>
  ) : (
    <button
      aria-label={label}
      className={cn(textButton, 'hover:text-danger')}
      onClick={() => setArmed(true)}
      type="button"
    >
      Delete
    </button>
  );
}

/**
 * Deleting a project, behind its name.
 *
 * Typed rather than a second click: archive sits right above it and is almost
 * always what was meant, and this takes every task in the project off every
 * board at once.
 */
function DeleteProject({
  workspaceId,
  workspaceSlug,
  projectId,
  name,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  projectId: string;
  name: string;
}) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');

  const remove = trpc.project.delete.useMutation({
    onSuccess: async () => {
      await utils.project.list.invalidate();
      router.push(`/w/${workspaceSlug}`);
    },
  });

  if (!open) {
    return (
      <div className="flex items-center justify-between gap-3 border-border-subtle border-t pt-3">
        <p className="text-tertiary text-xs">
          Deleting removes the project and its tasks from every board.
        </p>
        <button
          className={cn(textButton, 'hover:text-danger')}
          onClick={() => setOpen(true)}
          type="button"
        >
          Delete project…
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 border-border-subtle border-t pt-3">
      <p className="text-secondary text-xs">
        Type <span className="font-mono text-primary">{name}</span> to delete this project. To keep
        everything and just hide it, archive it instead.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Project name, to confirm deleting it"
          className={cn(inputClass, 'min-w-48 flex-1')}
          onChange={(event) => setTyped(event.target.value)}
          value={typed}
        />
        <button
          className="rounded-md bg-danger px-2.5 py-1.5 font-medium text-on-accent text-xs disabled:opacity-50"
          disabled={!workspaceId || typed.trim() !== name || remove.isPending}
          onClick={() => workspaceId && remove.mutate({ workspaceId, id: projectId })}
          type="button"
        >
          Delete project
        </button>
        <button
          className={textButton}
          onClick={() => {
            setOpen(false);
            setTyped('');
          }}
          type="button"
        >
          Cancel
        </button>
      </div>
      {remove.error ? <p className="text-danger text-xs">{remove.error.message}</p> : null}
    </div>
  );
}

function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: every caller passes the control as a child, which is what associates it with this label; the rule cannot see through `children`.
    <label className="flex flex-col gap-1">
      <span className="text-2xs text-tertiary">{label}</span>
      {children}
    </label>
  );
}
