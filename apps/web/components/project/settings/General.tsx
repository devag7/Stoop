'use client';

import { Button } from '@/components/ui/Button';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { useState } from 'react';
import { DeleteProject } from './DeleteProject';
import { Labelled, Section, inputClass } from './shared';

export function General(props: {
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
