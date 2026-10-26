'use client';

import { Avatar } from '@/components/ui/Avatar';
import { CustomFields } from '@/components/work-item/CustomFields';
import { PriorityIcon } from '@/components/work-item/PriorityIcon';
import { StateDot } from '@/components/work-item/StateDot';
import { trpc } from '@/lib/trpc';
import { PRIORITY_LABEL, type Priority, type StateGroup } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

/**
 * Everything about a task that a person changes, in one column beside it.
 *
 * Every control saves on its own, immediately — there is no Save button. A
 * task edited in several places at once by several people is the normal case
 * for a tracker, and a form that holds edits until submit is a form that
 * silently overwrites whatever a colleague changed in the meantime.
 *
 * Text fields commit on blur rather than per keystroke, for the same reason the
 * goal targets do: a write per character is a write per character, and each
 * one would announce itself to every open board.
 */

const PRIORITIES: Priority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export interface WorkItemDetailsProps {
  workspaceId: string | undefined;
  workspaceSlug: string;
  workItemId: string;
  projectId: string;
  priority: Priority;
  estimatePointId: string | null;
  cycleId: string | null;
  moduleIds: string[];
  stateId: string | null;
  assigneeIds: string[];
  labelIds: string[];
  startDate: string | null;
  targetDate: string | null;
  archived: boolean;
}

export function WorkItemDetails(props: WorkItemDetailsProps) {
  const { workspaceId, workItemId, projectId } = props;
  const router = useRouter();
  const utils = trpc.useUtils();
  const enabled = Boolean(workspaceId);

  const project = trpc.project.byId.useQuery({ workspaceId, id: projectId }, { enabled });
  const people = trpc.workspace.members.useQuery({ workspaceId }, { enabled });
  const labels = trpc.label.list.useQuery({ workspaceId }, { enabled });
  const cycles = trpc.cycle.list.useQuery({ workspaceId, projectId }, { enabled });
  const modules = trpc.module.list.useQuery({ workspaceId, projectId }, { enabled });
  // The active scale only. Sizing against a scale the project stopped using
  // would give velocity two units that cannot be added up.
  const estimates = trpc.estimate.list.useQuery(
    { workspaceId, projectId, activeOnly: true },
    { enabled },
  );

  const refresh = useRefresh(workspaceId, workItemId);

  const update = trpc.workItem.update.useMutation({ onSuccess: refresh });
  const setAssignees = trpc.workItem.setAssignees.useMutation({ onSuccess: refresh });
  const setLabels = trpc.workItem.setLabels.useMutation({ onSuccess: refresh });
  const archive = trpc.workItem.archive.useMutation({ onSuccess: refresh });
  // Through the cycle and module procedures rather than a field patch: they
  // check the cycle or module belongs to this task's project, which a raw
  // `cycleId` write does not.
  const joinCycle = trpc.cycle.addWorkItems.useMutation({ onSuccess: refresh });
  const leaveCycle = trpc.cycle.removeWorkItems.useMutation({ onSuccess: refresh });
  const joinModule = trpc.module.addWorkItems.useMutation({ onSuccess: refresh });
  const leaveModule = trpc.module.removeWorkItems.useMutation({ onSuccess: refresh });
  const remove = trpc.workItem.delete.useMutation({
    onSuccess: async () => {
      await utils.workItem.list.invalidate();
      router.push(`/w/${props.workspaceSlug}/p/${projectId}`);
    },
  });

  const [confirmDelete, setConfirmDelete] = useState(false);
  const error =
    joinCycle.error ??
    leaveCycle.error ??
    joinModule.error ??
    leaveModule.error ??
    update.error ??
    setAssignees.error ??
    setLabels.error ??
    archive.error ??
    remove.error;

  const patch = (fields: Omit<Parameters<typeof update.mutate>[0], 'id' | 'workspaceId'>) => {
    if (!workspaceId) return;
    update.mutate({ ...fields, workspaceId, id: workItemId });
  };

  const states = project.data?.states ?? [];
  const members = people.data?.members ?? [];
  const labelList = labels.data?.labels ?? [];
  // Finished and cancelled cycles are not somewhere new work goes — but the one
  // this task is already in stays listed, or the select would show it blank.
  const cycleOptions = (cycles.data?.cycles ?? []).filter(
    (cycle) =>
      (cycle.status !== 'completed' && cycle.status !== 'cancelled') || cycle.id === props.cycleId,
  );
  const moduleList = modules.data?.modules ?? [];
  const scale = estimates.data?.estimates[0];

  return (
    <aside className="flex w-full flex-col gap-2.5 border-border-subtle border-b p-5 lg:w-80 lg:shrink-0 lg:border-b-0 lg:border-l">
      <h2 className="label-caps pb-1">Details</h2>

      <Field label="Status">
        <div className="flex items-center gap-2">
          {(() => {
            const current = states.find((state) => state.id === props.stateId);
            return current ? <StateDot group={current.group as StateGroup} /> : null;
          })()}
          <select
            aria-label="Status"
            className={selectClass}
            onChange={(event) => patch({ stateId: event.target.value || null })}
            value={props.stateId ?? ''}
          >
            <option value="">No status</option>
            {states.map((state) => (
              <option key={state.id} value={state.id}>
                {state.name}
              </option>
            ))}
          </select>
        </div>
      </Field>

      <Field label="Priority">
        <div className="flex items-center gap-2">
          <PriorityIcon priority={props.priority} />
          <select
            aria-label="Priority"
            className={selectClass}
            onChange={(event) => patch({ priority: event.target.value as Priority })}
            value={props.priority}
          >
            {PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {PRIORITY_LABEL[priority]}
              </option>
            ))}
          </select>
        </div>
      </Field>

      {scale ? (
        <Field label="Estimate">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="w-3.5 shrink-0" />
            <select
              aria-label="Estimate"
              className={selectClass}
              onChange={(event) => patch({ estimatePointId: event.target.value || null })}
              value={props.estimatePointId ?? ''}
            >
              <option value="">Not sized</option>
              {scale.points.map((point) => (
                <option key={point.id} value={point.id}>
                  {point.value}
                </option>
              ))}
            </select>
          </div>
        </Field>
      ) : null}

      <Field label="Cycle">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="w-3.5 shrink-0" />
          <select
            aria-label="Cycle"
            className={selectClass}
            disabled={!workspaceId || joinCycle.isPending || leaveCycle.isPending}
            onChange={(event) => {
              if (!workspaceId) return;
              const next = event.target.value;
              if (next) {
                joinCycle.mutate({ workspaceId, id: next, workItemIds: [workItemId] });
              } else if (props.cycleId) {
                leaveCycle.mutate({ workspaceId, id: props.cycleId, workItemIds: [workItemId] });
              }
            }}
            value={props.cycleId ?? ''}
          >
            <option value="">No cycle</option>
            {cycleOptions.map((cycle) => (
              <option key={cycle.id} value={cycle.id}>
                {cycle.status === 'active' ? `${cycle.name} · active` : cycle.name}
              </option>
            ))}
          </select>
        </div>
      </Field>

      <Field label="Modules" stacked>
        <div className="flex flex-wrap gap-1">
          {moduleList.length === 0 ? (
            <span className="text-tertiary text-xs">No modules in this project.</span>
          ) : (
            moduleList.map((entry) => {
              const inside = props.moduleIds.includes(entry.id);
              return (
                <button
                  aria-pressed={inside}
                  className={cn(
                    'rounded-full border px-2 py-0.5 text-2xs',
                    'transition-colors duration-fast ease-out',
                    inside
                      ? 'border-border-accent bg-accent-subtle text-accent-subtle-text'
                      : 'border-border-subtle text-secondary hover:text-primary',
                  )}
                  disabled={!workspaceId || joinModule.isPending || leaveModule.isPending}
                  key={entry.id}
                  onClick={() => {
                    if (!workspaceId) return;
                    const input = { workspaceId, id: entry.id, workItemIds: [workItemId] };
                    if (inside) leaveModule.mutate(input);
                    else joinModule.mutate(input);
                  }}
                  type="button"
                >
                  {entry.name}
                </button>
              );
            })
          )}
        </div>
      </Field>

      <Field label="Assignees" stacked>
        <ul className="-mx-1.5 flex max-h-48 flex-col gap-0.5 overflow-y-auto">
          {members.map((member) => {
            const assigned = props.assigneeIds.includes(member.userId);
            return (
              <li key={member.userId}>
                <button
                  aria-pressed={assigned}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs',
                    'transition-colors duration-fast ease-out hover:bg-hover',
                    assigned ? 'text-primary' : 'text-secondary',
                  )}
                  disabled={!workspaceId || setAssignees.isPending}
                  onClick={() =>
                    workspaceId &&
                    setAssignees.mutate({
                      workspaceId,
                      id: workItemId,
                      userIds: assigned
                        ? props.assigneeIds.filter((id) => id !== member.userId)
                        : [...props.assigneeIds, member.userId],
                    })
                  }
                  type="button"
                >
                  <Avatar id={member.userId} image={member.image} name={member.name} size="xs" />
                  <span className="min-w-0 flex-1 truncate">{member.name}</span>
                  {assigned ? <span className="text-accent">✓</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      </Field>

      <Field label="Labels" stacked>
        <div className="flex flex-wrap gap-1">
          {labelList.length === 0 ? (
            <span className="text-tertiary text-xs">No labels in this workspace yet.</span>
          ) : (
            labelList.map((label) => {
              const applied = props.labelIds.includes(label.id);
              return (
                <button
                  aria-pressed={applied}
                  className={cn(
                    'flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs',
                    'transition-colors duration-fast ease-out',
                    applied
                      ? 'border-border-accent bg-accent-subtle text-accent-subtle-text'
                      : 'border-border-subtle text-secondary hover:text-primary',
                  )}
                  disabled={!workspaceId || setLabels.isPending}
                  key={label.id}
                  onClick={() =>
                    workspaceId &&
                    setLabels.mutate({
                      workspaceId,
                      id: workItemId,
                      labelIds: applied
                        ? props.labelIds.filter((id) => id !== label.id)
                        : [...props.labelIds, label.id],
                    })
                  }
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: label.color ?? 'currentColor' }}
                  />
                  {label.name}
                </button>
              );
            })
          )}
        </div>
      </Field>

      <Field label="Start">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="w-3.5 shrink-0" />
          <input
            aria-label="Start date"
            className={selectClass}
            onChange={(event) => patch({ startDate: event.target.value || null })}
            type="date"
            value={props.startDate ?? ''}
          />
        </div>
      </Field>
      <Field label="Due">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="w-3.5 shrink-0" />
          <input
            aria-label="Due date"
            className={selectClass}
            onChange={(event) => patch({ targetDate: event.target.value || null })}
            type="date"
            value={props.targetDate ?? ''}
          />
        </div>
      </Field>

      <CustomFields projectId={projectId} workItemId={workItemId} workspaceId={workspaceId} />

      {error ? <p className="text-danger text-xs">{error.message}</p> : null}

      <div className="flex flex-col gap-1.5 border-border-subtle border-t pt-3">
        <button
          className="rounded-md border border-border-subtle px-2.5 py-1.5 text-left text-secondary text-xs transition-colors duration-fast ease-out hover:text-primary disabled:opacity-50"
          disabled={!workspaceId || archive.isPending}
          onClick={() =>
            workspaceId &&
            archive.mutate({ workspaceId, id: workItemId, archived: !props.archived })
          }
          type="button"
        >
          {props.archived ? 'Restore from archive' : 'Archive — keeps history, leaves the board'}
        </button>

        {/*
          Two steps, on the control itself. Delete is the one action here that
          cannot be taken back, and archive right above it is almost always what
          was meant — so the second click is where that gets reconsidered.
        */}
        {confirmDelete ? (
          <div className="flex items-center gap-1.5">
            <button
              className="flex-1 rounded-md bg-danger px-2.5 py-1.5 font-medium text-on-accent text-xs disabled:opacity-50"
              disabled={!workspaceId || remove.isPending}
              onClick={() => workspaceId && remove.mutate({ workspaceId, id: workItemId })}
              type="button"
            >
              Delete for good
            </button>
            <button
              className="rounded-md px-2 py-1.5 text-tertiary text-xs hover:text-secondary"
              onClick={() => setConfirmDelete(false)}
              type="button"
            >
              Keep
            </button>
          </div>
        ) : (
          <button
            className="rounded-md px-2.5 py-1.5 text-left text-tertiary text-xs transition-colors duration-fast ease-out hover:text-danger"
            onClick={() => setConfirmDelete(true)}
            type="button"
          >
            Delete…
          </button>
        )}
      </div>
    </aside>
  );
}

export interface TaskSummaryProps {
  workspaceId: string | undefined;
  workItemId: string;
  title: string;
  description: string | null;
}

/**
 * What the task is, at the head of its page.
 *
 * Title and description lived at the top of the side panel, in a 13px field
 * beside a mono label — so the most-read thing about a task was the smallest
 * thing on its page. Here they lead, and still save the moment you leave them.
 */
export function TaskSummary({ workspaceId, workItemId, title, description }: TaskSummaryProps) {
  const refresh = useRefresh(workspaceId, workItemId);
  const update = trpc.workItem.update.useMutation({ onSuccess: refresh });

  const patch = (fields: { title?: string; description?: string | null }) => {
    if (!workspaceId) return;
    update.mutate({ ...fields, workspaceId, id: workItemId });
  };

  return (
    <div className="flex flex-col gap-1 border-border-subtle border-b px-2 pt-5 pb-4">
      <CommitOnBlur
        ariaLabel="Title"
        multiline={false}
        onCommit={(next) => next.trim() && patch({ title: next.trim() })}
        value={title}
      />
      <CommitOnBlur
        ariaLabel="Description"
        multiline
        onCommit={(next) => patch({ description: next.trim() || null })}
        placeholder="Add a description — what done looks like, links, context."
        value={description ?? ''}
      />
      {update.error ? <p className="px-2 text-danger text-xs">{update.error.message}</p> : null}
    </div>
  );
}

/** Everything a change to a task can show up in, brought up to date. */
function useRefresh(workspaceId: string | undefined, workItemId: string) {
  const utils = trpc.useUtils();
  return async () => {
    // The history's first load can still be in flight when a change lands on a
    // freshly opened task; invalidating then joins that stale request and the
    // new row never shows. Cancel it first.
    await utils.inbox.activity.cancel({ entityType: 'work_item', entityId: workItemId });
    await Promise.all([
      utils.workItem.byId.invalidate({ workspaceId, id: workItemId }),
      utils.workItem.list.invalidate(),
      // Cycle and module changes are not announced on the project topic the
      // history listens to, so the row they write would otherwise wait for a
      // reload.
      utils.inbox.activity.invalidate({ entityType: 'work_item', entityId: workItemId }),
    ]);
  };
}

// Reads as a value until it is pointed at, then as the control it is — the
// panel is mostly read, and a column of bordered boxes made it a form.
const selectClass =
  'h-8 w-full min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-primary text-sm outline-none transition-colors duration-fast ease-out hover:border-border-subtle hover:bg-hover focus:border-border-accent focus:bg-surface';

function Field({
  label,
  children,
  stacked = false,
}: {
  label: string;
  children: React.ReactNode;
  /** Lists — people, labels, modules — take the full width under their label. */
  stacked?: boolean;
}) {
  return (
    <div
      className={cn(
        'grid gap-x-3',
        stacked
          ? 'grid-cols-1 gap-y-1.5 pt-1.5'
          : 'min-h-8 grid-cols-[84px_minmax(0,1fr)] items-center',
      )}
    >
      <span className="font-bold text-secondary text-xs">{label}</span>
      {children}
    </div>
  );
}

/**
 * A text field that writes when you leave it.
 *
 * Follows the server when the value changes underneath it — a colleague renaming
 * the task — but never while it has focus, which would yank text out from under
 * somebody mid-sentence.
 */
function CommitOnBlur({
  value,
  onCommit,
  multiline,
  ariaLabel,
  placeholder,
}: {
  value: string;
  onCommit: (next: string) => void;
  multiline: boolean;
  ariaLabel: string;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  const common = {
    'aria-label': ariaLabel,
    className: cn(
      'w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-primary outline-none',
      'transition-colors duration-fast ease-out hover:border-border-subtle focus:border-border-accent',
      'placeholder:text-disabled',
      multiline
        ? 'min-h-20 resize-y text-[15px] leading-body'
        : 'font-black text-[22px] leading-tight',
    ),
    onBlur: () => {
      focused.current = false;
      if (draft !== value) onCommit(draft);
    },
    onFocus: () => {
      focused.current = true;
    },
    placeholder,
    value: draft,
  };

  return multiline ? (
    <textarea {...common} onChange={(event) => setDraft(event.target.value)} />
  ) : (
    <input
      {...common}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
      }}
    />
  );
}
