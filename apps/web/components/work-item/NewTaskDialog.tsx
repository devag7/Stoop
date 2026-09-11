'use client';

import { trpc } from '@/lib/trpc';
import {
  type MemberSummary,
  PRIORITY_LABEL,
  type Priority,
  type ProjectDetail,
} from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';

const PRIORITIES: Priority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export interface NewTaskDialogProps {
  workspaceId: string | undefined;
  project: ProjectDetail;
  members: MemberSummary[];
  /** The column it was opened from, when it was. */
  stateId?: string;
  onClose: () => void;
}

/**
 * A task with its essentials, in one go.
 *
 * The column's inline field is for jotting a title down; this is for work that
 * already has an owner and a date, which otherwise meant creating it, opening
 * it, and setting four things one at a time.
 */
export function NewTaskDialog({
  workspaceId,
  project,
  members,
  stateId,
  onClose,
}: NewTaskDialogProps) {
  const utils = trpc.useUtils();
  const titleRef = useRef<HTMLInputElement>(null);
  const uid = useId();

  // Opened from the header, a task starts where new work goes: the first
  // not-yet-started state, else the first column.
  const initialState =
    stateId ??
    project.states.find((state) => state.group === 'unstarted')?.id ??
    project.states[0]?.id ??
    '';

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [state, setState] = useState(initialState);
  const [priority, setPriority] = useState<Priority>('none');
  const [assignee, setAssignee] = useState('');
  const [due, setDue] = useState('');

  const create = trpc.workItem.create.useMutation({
    async onSuccess() {
      await utils.workItem.list.invalidate();
      onClose();
    },
  });

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!workspaceId || !trimmed) return;
    create.mutate({
      workspaceId,
      projectId: project.id,
      title: trimmed,
      priority,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(state ? { stateId: state } : {}),
      ...(assignee ? { assigneeIds: [assignee] } : {}),
      ...(due ? { targetDate: due } : {}),
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-overlay p-4 pt-[12vh]">
      <button
        aria-label="Close"
        className="absolute inset-0 cursor-default"
        onClick={onClose}
        tabIndex={-1}
        type="button"
      />
      <dialog
        aria-label="New task"
        aria-modal="true"
        className="relative m-0 w-full max-w-lg rounded-xl border border-border-subtle bg-surface p-0 text-primary shadow-xl"
        open
      >
        <form className="flex flex-col gap-4 p-5" onSubmit={submit}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-black text-lg">New task</h2>
            <span className="truncate text-tertiary text-xs">in {project.name}</span>
          </div>

          <input
            aria-label="Task title"
            className={cn(fieldClass, 'h-11 text-[15px]')}
            maxLength={500}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="What needs doing?"
            ref={titleRef}
            value={title}
          />

          <textarea
            aria-label="Task description"
            className={cn(fieldClass, 'min-h-20 resize-y py-2 text-sm leading-body')}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Add detail — optional"
            value={description}
          />

          <div className="grid grid-cols-2 gap-3">
            <Labelled htmlFor={`${uid}-status`} label="Status">
              <select
                id={`${uid}-status`}
                className={cn(fieldClass, 'h-9 text-sm')}
                onChange={(event) => setState(event.target.value)}
                value={state}
              >
                {project.states.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </Labelled>

            <Labelled htmlFor={`${uid}-priority`} label="Priority">
              <select
                id={`${uid}-priority`}
                className={cn(fieldClass, 'h-9 text-sm')}
                onChange={(event) => setPriority(event.target.value as Priority)}
                value={priority}
              >
                {PRIORITIES.map((entry) => (
                  <option key={entry} value={entry}>
                    {PRIORITY_LABEL[entry]}
                  </option>
                ))}
              </select>
            </Labelled>

            <Labelled htmlFor={`${uid}-assignee`} label="Assignee">
              <select
                id={`${uid}-assignee`}
                className={cn(fieldClass, 'h-9 text-sm')}
                onChange={(event) => setAssignee(event.target.value)}
                value={assignee}
              >
                <option value="">Nobody yet</option>
                {members.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.name}
                  </option>
                ))}
              </select>
            </Labelled>

            <Labelled htmlFor={`${uid}-due`} label="Due date">
              <input
                id={`${uid}-due`}
                className={cn(fieldClass, 'h-9 text-sm')}
                onChange={(event) => setDue(event.target.value)}
                type="date"
                value={due}
              />
            </Labelled>
          </div>

          {create.error ? <p className="text-danger text-xs">{create.error.message}</p> : null}

          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-tertiary text-xs">Esc to close</span>
            <button
              className="h-9 rounded-lg px-4 font-bold text-secondary text-sm transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
              onClick={onClose}
              type="button"
            >
              Cancel
            </button>
            <button
              className="h-9 rounded-lg bg-accent px-4 font-bold text-on-accent text-sm transition-colors duration-fast ease-out hover:bg-accent-hover disabled:opacity-40"
              disabled={!title.trim() || !workspaceId || create.isPending}
              type="submit"
            >
              {create.isPending ? 'Creating…' : 'Create task'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}

const fieldClass =
  'w-full rounded-lg border border-border-subtle bg-canvas px-3 text-primary outline-none transition-colors duration-fast ease-out placeholder:text-disabled focus:border-border-accent';

function Labelled({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label className="font-bold text-secondary text-xs" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
    </div>
  );
}
