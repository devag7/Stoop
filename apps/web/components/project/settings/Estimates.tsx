'use client';

import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { useState } from 'react';
import { DeleteButton, Labelled, Section, inputClass, textButton } from './shared';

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
export function Estimates({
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
