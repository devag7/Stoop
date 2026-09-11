'use client';

import { Avatar } from '@/components/Avatar';
import { relativeTime } from '@/lib/dates';
import { trpc } from '@/lib/trpc';
import { useMemo, useState } from 'react';

/**
 * What happened to this task, and who did it.
 *
 * Every write already records a row in `activity_log` — one per field, so
 * "moved to In progress" and "assigned to Ada" read as two things — and nothing
 * displayed them. Without this the only way to answer "who changed the due date"
 * was to ask in chat.
 *
 * Collapsed to the latest few by default. The conversation is what people come
 * to this page to read; the history is what they check when something looks
 * wrong, and it should not push the thread off the screen to be available.
 */

const SHOWN_BY_DEFAULT = 5;

export function Activity({
  workspaceId,
  workItemId,
}: {
  workspaceId: string | undefined;
  workItemId: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const enabled = Boolean(workspaceId);

  const activity = trpc.inbox.activity.useQuery(
    { workspaceId, entityType: 'work_item', entityId: workItemId, limit: 100 },
    { enabled },
  );
  const people = trpc.workspace.members.useQuery({ workspaceId }, { enabled });

  const names = useMemo(
    () => new Map((people.data?.members ?? []).map((member) => [member.userId, member])),
    [people.data],
  );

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
                {sentence(row.action, row.field, row.oldValue, row.newValue)}
                <span className="text-tertiary"> · {relativeTime(new Date(row.createdAt))}</span>
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** "changed priority from low to high", "created this", "archived this". */
function sentence(action: string, field: string | null, from: unknown, to: unknown): string {
  if (!field) return `${humanise(action)} this`;

  const before = display(from);
  const after = display(to);
  const what = humanise(field);

  if (before && after) return `changed ${what} from ${before} to ${after}`;
  if (after) return `set ${what} to ${after}`;
  if (before) return `cleared ${what} (was ${before})`;
  return `changed ${what}`;
}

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
