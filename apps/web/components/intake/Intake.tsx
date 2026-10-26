'use client';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { relativeTime } from '@/lib/dates';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useEffect, useState } from 'react';

/**
 * Triage — what has been *asked* of a team, before it is work.
 *
 * A backlog is what a team has agreed to do. Mixing requests into it makes the
 * backlog's size stop meaning anything, which is why this is a separate queue
 * with its own list and its own verbs: accept, decline, duplicate, snooze.
 *
 * Pending is oldest-first because a triage queue is a queue and the thing
 * waiting longest is the thing to look at. Everything else is newest-first,
 * because those are being reviewed rather than worked through — the API does
 * that ordering, and this page only has to not fight it.
 */

const TABS = [
  { value: 'pending' as const, label: 'Waiting' },
  { value: 'accepted' as const, label: 'Accepted' },
  { value: 'declined' as const, label: 'Declined' },
  { value: 'snoozed' as const, label: 'Snoozed' },
  { value: 'duplicate' as const, label: 'Duplicates' },
];

export function Intake({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('pending');
  const [filing, setFiling] = useState(false);
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState('');
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const projects = trpc.project.list.useQuery({ workspaceId }, { enabled: ready });
  const intake = trpc.intake.list.useQuery({ workspaceId, status: tab }, { enabled: ready });

  // The first project, unless somebody picks another. A request has to be
  // filed against something, and making people choose before they can type is
  // a form that stops being used.
  useEffect(() => {
    const first = projects.data?.projects[0]?.id;
    if (first && !projectId) setProjectId(first);
  }, [projects.data, projectId]);

  const refresh = () => {
    void utils.intake.list.invalidate();
  };

  const create = trpc.intake.create.useMutation({
    onSuccess: () => {
      setTitle('');
      setFiling(false);
      refresh();
    },
  });
  const accept = trpc.intake.accept.useMutation({ onSuccess: refresh });
  const triage = trpc.intake.triage.useMutation({
    onSuccess: () => {
      setDeclining(null);
      setReason('');
      refresh();
    },
  });

  const items = intake.data?.items ?? [];
  const hasProjects = (projects.data?.projects.length ?? 0) > 0;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !title.trim() || !projectId) return;
    create.mutate({ workspaceId, projectId, title: title.trim() });
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-10">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="label-caps">{workspace.data?.name ?? 'Workspace'}</p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
            Intake
          </h1>
          <p className="max-w-prose text-secondary text-sm">
            What has been asked of this team, before anyone has agreed to it. Accepting a request
            creates the work item and keeps the trail from one to the other.
          </p>
        </div>
        {hasProjects ? (
          <Button size="sm" onClick={() => setFiling((value) => !value)}>
            {filing ? 'Cancel' : 'File a request'}
          </Button>
        ) : null}
      </header>

      {filing ? (
        <form
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-subtle p-2"
          onSubmit={submit}
        >
          <input
            aria-label="What is being asked for"
            className="min-w-0 flex-1 bg-transparent px-1.5 text-primary text-sm outline-none placeholder:text-disabled"
            maxLength={500}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Export the report as CSV"
            ref={(element) => element?.focus()}
            value={title}
          />
          <select
            aria-label="Which project"
            className="rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-xs outline-none"
            onChange={(event) => setProjectId(event.target.value)}
            value={projectId}
          >
            {(projects.data?.projects ?? []).map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <Button type="submit" size="sm" loading={create.isPending} disabled={!title.trim()}>
            File
          </Button>
        </form>
      ) : null}

      {create.error ? (
        <p className="text-danger text-xs" role="alert">
          {create.error.message}
        </p>
      ) : null}

      <nav className="flex flex-wrap gap-1" aria-label="Triage status">
        {TABS.map((entry) => (
          <button
            aria-current={tab === entry.value ? 'page' : undefined}
            className={cn(
              'rounded-md px-2.5 py-1 font-medium text-2xs transition-colors duration-fast ease-out',
              tab === entry.value
                ? 'bg-accent text-on-accent'
                : 'text-secondary hover:bg-hover hover:text-primary',
            )}
            key={entry.value}
            onClick={() => setTab(entry.value)}
            type="button"
          >
            {entry.label}
          </button>
        ))}
      </nav>

      {intake.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : items.length === 0 ? (
        <EmptyState
          size="sm"
          title={tab === 'pending' ? 'Nothing waiting' : 'Nothing here'}
          description={
            tab === 'pending'
              ? 'Requests filed against a project land here first, so the backlog stays a list of what this team has actually agreed to.'
              : 'Requests move here once somebody has made a decision about them.'
          }
        />
      ) : (
        <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
          {items.map((item) => (
            <li className="flex flex-col gap-2 bg-surface px-3.5 py-3" key={item.id}>
              <div className="flex items-start gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-medium text-[13.5px] text-primary">
                    {item.title}
                  </span>
                  <span className="text-2xs text-tertiary">
                    {item.submitterName ?? item.source ?? 'Filed internally'} ·{' '}
                    {relativeTime(new Date(item.createdAt))}
                  </span>
                </div>

                {tab === 'pending' ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      className="rounded-md bg-accent px-2 py-1 font-medium text-2xs text-on-accent transition-opacity duration-fast ease-out hover:opacity-90 disabled:opacity-50"
                      disabled={!workspaceId || accept.isPending}
                      onClick={() => workspaceId && accept.mutate({ workspaceId, id: item.id })}
                      type="button"
                    >
                      Accept
                    </button>
                    <button
                      className="rounded-md border border-border-subtle px-2 py-1 font-medium text-2xs text-secondary transition-colors duration-fast ease-out hover:text-primary"
                      onClick={() => {
                        setDeclining((current) => (current === item.id ? null : item.id));
                        setReason('');
                      }}
                      type="button"
                    >
                      Decline
                    </button>
                    <button
                      className="rounded-md border border-border-subtle px-2 py-1 font-medium text-2xs text-secondary transition-colors duration-fast ease-out hover:text-primary"
                      onClick={() =>
                        workspaceId &&
                        triage.mutate({
                          workspaceId,
                          id: item.id,
                          status: 'snoozed',
                          // A week. Long enough to stop being in the way,
                          // short enough that it comes back while anyone still
                          // remembers what it was about.
                          snoozedUntil: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
                        })
                      }
                      type="button"
                    >
                      Snooze
                    </button>
                  </div>
                ) : item.workItemId ? (
                  <a
                    className="shrink-0 text-2xs text-link hover:underline"
                    href={`/w/${workspaceSlug}/i/${item.workItemId}`}
                  >
                    See the work item
                  </a>
                ) : null}
              </div>

              {item.declineReason ? (
                <p className="text-secondary text-xs">Declined — {item.declineReason}</p>
              ) : null}

              {declining === item.id ? (
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!workspaceId || !reason.trim()) return;
                    triage.mutate({
                      workspaceId,
                      id: item.id,
                      status: 'declined',
                      declineReason: reason.trim(),
                    });
                  }}
                >
                  <input
                    aria-label="Why this is being declined"
                    className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-xs outline-none placeholder:text-disabled"
                    maxLength={2000}
                    onChange={(event) => setReason(event.target.value)}
                    // The reason is what the requester is told, so it is
                    // required rather than optional. "Declined" with no
                    // sentence attached is the thing that makes people stop
                    // filing requests and start sending emails instead.
                    placeholder="What to tell them"
                    ref={(element) => element?.focus()}
                    value={reason}
                  />
                  <Button
                    type="submit"
                    size="sm"
                    loading={triage.isPending}
                    disabled={!reason.trim()}
                  >
                    Decline
                  </Button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {triage.error ? <p className="text-danger text-xs">{triage.error.message}</p> : null}
      {accept.error ? <p className="text-danger text-xs">{accept.error.message}</p> : null}
    </div>
  );
}
