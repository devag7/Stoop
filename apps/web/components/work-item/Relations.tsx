'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useState } from 'react';

/**
 * What this item is linked to.
 *
 * Grouped by relationship rather than listed flat, because "what is blocking
 * me" and "what am I blocking" are different questions and a single list makes
 * you read the label on every row to answer either one.
 *
 * Everything here is stated from *this* item's point of view — the API does the
 * inverting, so a link stored as "B blocks A" arrives as "blocked by B" when
 * you are looking at A.
 */

type RelationType = 'blocks' | 'blocked_by' | 'relates_to' | 'duplicates';

const GROUPS: Array<{ type: RelationType; heading: string }> = [
  // Blockers first: it is the only one of the four that changes what you do
  // next.
  { type: 'blocked_by', heading: 'Blocked by' },
  { type: 'blocks', heading: 'Blocking' },
  { type: 'duplicates', heading: 'Duplicates' },
  { type: 'relates_to', heading: 'Related' },
];

export function Relations({
  workspaceId,
  workspaceSlug,
  workItemId,
  canEdit,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  workItemId: string;
  canEdit: boolean;
}) {
  const utils = trpc.useUtils();
  const enabled = Boolean(workspaceId);

  const relations = trpc.relation.list.useQuery({ workspaceId, workItemId }, { enabled });
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [type, setType] = useState<RelationType>('blocked_by');

  // Only search once there is something to search for. An empty query would
  // list the backlog, and picking a blocker out of the backlog is not the
  // interaction.
  const candidates = trpc.workItem.list.useQuery(
    { workspaceId, search: query.trim(), limit: 8 },
    { enabled: enabled && query.trim().length >= 2 },
  );

  const refresh = () => {
    void utils.relation.list.invalidate({ workspaceId, workItemId });
  };

  const add = trpc.relation.add.useMutation({
    onSuccess: () => {
      setQuery('');
      setAdding(false);
      refresh();
    },
  });
  const remove = trpc.relation.remove.useMutation({ onSuccess: refresh });

  const all = relations.data?.relations ?? [];
  const grouped = GROUPS.map((group) => ({
    ...group,
    items: all.filter((relation) => relation.relationType === group.type),
  })).filter((group) => group.items.length > 0);

  if (!canEdit && grouped.length === 0) return null;

  return (
    <section className="border-border-subtle border-b px-4 py-3">
      <div className="flex items-center justify-between">
        <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">Links</h2>
        {canEdit ? (
          <button
            className="text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-secondary"
            onClick={() => setAdding((value) => !value)}
            type="button"
          >
            {adding ? 'Cancel' : 'Link an item'}
          </button>
        ) : null}
      </div>

      {grouped.length === 0 && !adding ? (
        <p className="mt-1.5 text-tertiary text-xs">Nothing linked yet.</p>
      ) : null}

      {grouped.map((group) => (
        <div className="mt-2" key={group.type}>
          <p
            className={cn(
              'text-2xs',
              // A blocker is the one that should catch the eye.
              group.type === 'blocked_by' ? 'font-medium text-danger' : 'text-tertiary',
            )}
          >
            {group.heading}
          </p>
          <ul className="mt-1 flex flex-col gap-1">
            {group.items.map((relation) => (
              <li className="flex items-center gap-2" key={relation.id}>
                <Link
                  className="flex min-w-0 flex-1 items-baseline gap-1.5 hover:underline"
                  href={`/w/${workspaceSlug}/i/${relation.relatedItemId}`}
                >
                  <span className="shrink-0 font-mono text-2xs text-tertiary">
                    {relation.relatedIdentifier}
                  </span>
                  <span className="truncate text-link text-xs">{relation.relatedTitle}</span>
                </Link>
                {canEdit ? (
                  <button
                    aria-label="Remove this link"
                    className="text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-danger"
                    onClick={() =>
                      workspaceId &&
                      remove.mutate({
                        workspaceId,
                        sourceId: workItemId,
                        targetId: relation.relatedItemId,
                        relationType: relation.relationType as RelationType,
                      })
                    }
                    type="button"
                  >
                    Unlink
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ))}

      {adding ? (
        <div className="mt-2 flex flex-col gap-2 rounded-md border border-border-subtle p-2">
          <div className="flex gap-2">
            <select
              aria-label="Relationship"
              className="rounded-md border border-border-subtle bg-surface p-1.5 text-primary text-xs"
              onChange={(event) => setType(event.target.value as RelationType)}
              value={type}
            >
              {GROUPS.map((group) => (
                <option key={group.type} value={group.type}>
                  {group.heading}
                </option>
              ))}
            </select>
            <input
              aria-label="Find an item"
              className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 text-primary text-xs placeholder:text-disabled"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by title…"
              value={query}
            />
          </div>

          {query.trim().length >= 2 ? (
            <ul className="flex flex-col gap-0.5">
              {(candidates.data?.items ?? [])
                // Never offer the item itself: the API refuses it and the
                // check constraint refuses it, so offering it is offering a
                // guaranteed error.
                .filter((candidate) => candidate.id !== workItemId)
                .map((candidate) => (
                  <li key={candidate.id}>
                    <button
                      className="w-full truncate rounded px-1.5 py-1 text-left text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                      onClick={() =>
                        workspaceId &&
                        add.mutate({
                          workspaceId,
                          sourceId: workItemId,
                          targetId: candidate.id,
                          relationType: type,
                        })
                      }
                      type="button"
                    >
                      {candidate.title}
                    </button>
                  </li>
                ))}
              {candidates.isFetched && (candidates.data?.items ?? []).length === 0 ? (
                <li className="px-1.5 py-1 text-tertiary text-xs">Nothing matches.</li>
              ) : null}
            </ul>
          ) : null}

          {add.error ? <p className="text-danger text-xs">{add.error.message}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
