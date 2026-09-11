'use client';

import { Avatar } from '@/components/Avatar';
import { useTopic } from '@/components/RealtimeProvider';
import { relativeTime } from '@/lib/dates';
import { trpc } from '@/lib/trpc';
import { topics } from '@sprintwire/realtime';
import { useMemo, useState } from 'react';

/**
 * What happened to this task, and who did it.
 *
 * Every write to a task records a row in `activity_log` — one per field, so
 * "moved to In progress" and "assigned to Ada" read as two things. Without this the only way to answer "who changed the due date"
 * was to ask in chat.
 *
 * Collapsed to the latest few by default. The conversation is what people come
 * to this page to read; the history is what they check when something looks
 * wrong, and it should not push the thread off the screen to be available.
 */

const SHOWN_BY_DEFAULT = 5;

export function Activity({
  workspaceId,
  projectId,
  workItemId,
}: {
  workspaceId: string | undefined;
  projectId: string | undefined;
  workItemId: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const enabled = Boolean(workspaceId);
  const utils = trpc.useUtils();

  // Every write to a task is announced on its project, including the ones made
  // from this page. Without listening, the row a change just wrote only appeared
  // after a reload — the feed looked broken right after you used it.
  useTopic(
    workspaceId && projectId ? topics.project(workspaceId, projectId) : undefined,
    (event) => {
      const id = (event.payload as { id?: unknown } | undefined)?.id;
      if (id !== undefined && id !== workItemId) return;
      void utils.inbox.activity
        .cancel({ entityType: 'work_item', entityId: workItemId })
        .then(() =>
          utils.inbox.activity.invalidate({ entityType: 'work_item', entityId: workItemId }),
        );
    },
  );

  const activity = trpc.inbox.activity.useQuery(
    { workspaceId, entityType: 'work_item', entityId: workItemId, limit: 100 },
    { enabled },
  );
  const people = trpc.workspace.members.useQuery({ workspaceId }, { enabled });
  const labelList = trpc.label.list.useQuery({ workspaceId }, { enabled });
  const project = trpc.project.byId.useQuery(
    { workspaceId, id: projectId ?? '' },
    { enabled: enabled && Boolean(projectId) },
  );
  const scales = trpc.estimate.list.useQuery(
    { workspaceId, projectId: projectId ?? '' },
    { enabled: enabled && Boolean(projectId) },
  );

  const names = useMemo(
    () => new Map((people.data?.members ?? []).map((member) => [member.userId, member])),
    [people.data],
  );
  const labelNames = useMemo(
    () => new Map((labelList.data?.labels ?? []).map((label) => [label.id, label.name])),
    [labelList.data],
  );
  // Statuses and estimates are stored by id. "Changed status from 3f2a… to
  // 9b1c…" records that something happened and tells nobody what.
  const valueNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const state of project.data?.states ?? []) map.set(state.id, state.name);
    for (const scale of scales.data?.estimates ?? []) {
      for (const point of scale.points) map.set(point.id, point.value);
    }
    return map;
  }, [project.data, scales.data]);

  const rows = activity.data?.activity ?? [];
  if (activity.isPending || rows.length === 0) return null;

  const visible = expanded ? rows : rows.slice(0, SHOWN_BY_DEFAULT);

  return (
    <section className="border-border-subtle border-b px-4 py-3">
      <div className="flex items-center justify-between">
        <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">Activity</h2>
        {rows.length > SHOWN_BY_DEFAULT ? (
          <button
            className="text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-secondary"
            onClick={() => setExpanded((value) => !value)}
            type="button"
          >
            {expanded ? 'Show less' : `Show all ${rows.length}`}
          </button>
        ) : null}
      </div>

      <ol className="mt-2 flex flex-col gap-1.5">
        {visible.map((row) => {
          const actor = row.actorId ? names.get(row.actorId) : undefined;
          // A person is named from the member list; anything else acted on its
          // own behalf and is described rather than given a stranger's avatar.
          const who =
            row.actorType && row.actorType !== 'user'
              ? describeActor(row.actorType)
              : (actor?.name ?? 'Someone');

          return (
            <li className="flex items-start gap-2 text-xs" key={row.id}>
              <Avatar
                className="mt-px rounded-full"
                id={row.actorId ?? row.id}
                image={actor?.image ?? null}
                name={who}
                size="xs"
              />
              <p className="min-w-0 flex-1 text-secondary leading-snug">
                <span className="font-medium text-primary">{who}</span>{' '}
                {sentence(row.action, row.field, row.oldValue, row.newValue, (id, field) => {
                  if (field === 'assignees') return names.get(id)?.name ?? 'someone';
                  if (field === 'labels') return labelNames.get(id) ?? 'a removed label';
                  return valueNames.get(id) ?? null;
                })}
                <span className="text-tertiary"> · {relativeTime(new Date(row.createdAt))}</span>
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * "changed priority from low to high", "created this", "assigned Ada, Grace".
 *
 * Assignees and labels are stored as id lists, which read as "2 items" if shown
 * raw. They are resolved to names instead and described as what was added and
 * removed — the part of a set change anybody actually wants to know.
 */
function sentence(
  action: string,
  field: string | null,
  from: unknown,
  to: unknown,
  nameOf: (id: string, field: string) => string | null,
): string {
  if (!field) return `${verb(action)} this`;

  if (field === 'assignees' || field === 'labels') {
    const before = new Set(ids(from));
    const after = new Set(ids(to));
    const added = [...after]
      .filter((id) => !before.has(id))
      .map((id) => nameOf(id, field) ?? 'someone');
    const removed = [...before]
      .filter((id) => !after.has(id))
      .map((id) => nameOf(id, field) ?? 'someone');
    const [gave, took] =
      field === 'assignees' ? ['assigned', 'unassigned'] : ['labelled it', 'removed'];

    const parts = [
      added.length ? `${gave} ${added.join(', ')}` : '',
      removed.length ? `${took} ${removed.join(', ')}` : '',
    ].filter(Boolean);
    return parts.length ? parts.join(' and ') : `changed ${field}`;
  }

  // Modules are recorded one at a time, by name, so each row is one join or
  // one leave rather than a before-and-after set.
  if (field === 'modules') {
    if (typeof to === 'string') return `added it to ${to}`;
    if (typeof from === 'string') return `removed it from ${from}`;
    return 'changed modules';
  }

  const what = FIELD_NAMES[field] ?? humanise(field.replace(/Id$/, ''));

  // An id this page cannot name — a cycle, a parent — is left out rather than
  // printed. "Changed cycle" says less than a name and much more than a uuid.
  if ((isId(from) && !nameOf(from, field)) || (isId(to) && !nameOf(to, field))) {
    return `changed ${what}`;
  }

  const before = isId(from) ? nameOf(from, field) : display(from);
  const after = isId(to) ? nameOf(to, field) : display(to);

  if (before && after) return `changed ${what} from ${before} to ${after}`;
  if (after) return `set ${what} to ${after}`;
  if (before) return `cleared ${what} (was ${before})`;
  return `changed ${what}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** What the task panel calls each field, so the history and the controls agree. */
const FIELD_NAMES: Record<string, string> = {
  stateId: 'status',
  estimatePointId: 'estimate',
  startDate: 'start date',
  targetDate: 'due date',
  cycleId: 'cycle',
  parentId: 'parent',
};

/**
 * A stored value, readable.
 *
 * `old_value` and `new_value` are JSON so any field can be recorded without a
 * column per type. Most are a plain string or number; anything larger is
 * summarised rather than dumped, because an id list rendered raw is noise.
 */
function display(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value.length > 60 ? `${value.slice(0, 57)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.length === 0 ? 'nothing' : `${value.length} items`;
  return 'a new value';
}

/** `work_item.archived` → "archived". The entity prefix is implied by the page. */
function verb(action: string): string {
  return humanise(action.split('.').pop() ?? action);
}

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function humanise(value: string): string {
  return value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase();
}

/**
 * Who acted, when it was not a person.
 *
 * `actor_type` distinguishes the assistant, an integration and the system
 * itself — which covers automations — so a change made on somebody's behalf is
 * never attributed to them as though they typed it.
 */
function describeActor(actorType: string): string {
  if (actorType === 'agent') return 'The assistant';
  if (actorType === 'integration') return 'An integration';
  return 'The system';
}
