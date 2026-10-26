'use client';

import { Skeleton } from '@/components/ui/Skeleton';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import Link from 'next/link';
import { useEffect } from 'react';
import { Cycles } from './settings/Cycles';
import { Estimates } from './settings/Estimates';
import { Fields } from './settings/Fields';
import { General } from './settings/General';
import { Labels } from './settings/Labels';
import { Modules } from './settings/Modules';
import { Workflow } from './settings/Workflow';
import { Page } from './settings/shared';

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
