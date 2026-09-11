'use client';

import { Avatar } from '@/components/Avatar';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import { Button } from '@/components/ui/Button';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useEffect, useState } from 'react';

/**
 * Teams — the workspace's user groups.
 *
 * A team grants nothing. It is a name for a set of people, used to assign work
 * to a group and to reach one with `@`, and saying so on the page is the point:
 * the first thing anybody assumes about a "team" in a product like this is that
 * it is a permission boundary, and acting on that assumption is how a private
 * channel ends up with the wrong people in it.
 *
 * The list and the editor are one screen rather than a list that navigates to a
 * detail page. A team is a name and a handful of people; a route of its own
 * would be a page that is empty the moment it loads.
 */
export function Teams({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const teams = trpc.team.list.useQuery({ workspaceId }, { enabled: ready });
  const people = trpc.workspace.members.useQuery({ workspaceId }, { enabled: ready });

  const refresh = () => {
    void utils.team.list.invalidate();
    void utils.team.members.invalidate();
  };

  const create = trpc.team.create.useMutation({
    onSuccess: (team) => {
      setName('');
      setCreating(false);
      setOpen(team.id);
      refresh();
    },
  });
  const remove = trpc.team.remove.useMutation({ onSuccess: refresh });
  const update = trpc.team.update.useMutation({ onSuccess: refresh });

  // `workspace:manage_members` mirrored for the interface only — the API is
  // still what decides, and this only avoids offering a refusal.
  const canManage = workspace.data?.role === 'admin' || workspace.data?.role === 'owner';

  const items = teams.data?.teams ?? [];

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !name.trim()) return;
    create.mutate({ workspaceId, name: name.trim() });
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-10">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="label-caps">{workspace.data?.name ?? 'Workspace'}</p>
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">Teams</h1>
          <p className="max-w-prose text-secondary text-sm">
            A name for a set of people. Use one to assign work to a group, or to reach everyone in
            it with <span className="font-mono text-primary text-xs">@</span> in a message. A team
            grants no access to anything — channels and projects decide that themselves.
          </p>
        </div>
        {canManage && items.length > 0 ? (
          <Button size="sm" onClick={() => setCreating((value) => !value)}>
            {creating ? 'Cancel' : 'New team'}
          </Button>
        ) : null}
      </header>

      {creating ? (
        <form
          className="flex items-center gap-2 rounded-lg border border-border-subtle bg-subtle p-2"
          onSubmit={submit}
        >
          <input
            aria-label="Team name"
            className="min-w-0 flex-1 bg-transparent px-1.5 text-primary text-sm outline-none placeholder:text-disabled"
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            placeholder="Design"
            ref={(element) => element?.focus()}
            value={name}
          />
          <Button type="submit" size="sm" loading={create.isPending} disabled={!name.trim()}>
            Create
          </Button>
        </form>
      ) : null}

      {(create.error ?? update.error) ? (
        <p className="text-danger text-xs" role="alert">
          {(create.error ?? update.error)?.message}
        </p>
      ) : null}

      {teams.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : items.length === 0 ? (
        <EmptyState
          title="No teams yet"
          description="Most workspaces need one per discipline — design, platform, support — or none at all. They are worth making once two people keep being mentioned together."
          action={
            canManage ? <Button onClick={() => setCreating(true)}>New team</Button> : undefined
          }
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((team) => (
            <li
              className="overflow-hidden rounded-lg border border-border-subtle bg-surface"
              key={team.id}
            >
              <div className="flex items-center gap-3 px-3.5 py-2.5">
                <button
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => setOpen((current) => (current === team.id ? null : team.id))}
                  type="button"
                >
                  <Chevron open={open === team.id} />
                  <span className="truncate font-semibold text-[13.5px] text-primary">
                    {team.name}
                  </span>
                  <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-2xs text-secondary tabular-nums">
                    {team.memberCount}
                  </span>
                </button>

                {canManage ? (
                  <button
                    className="shrink-0 rounded px-1.5 py-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-danger"
                    onClick={() => workspaceId && remove.mutate({ workspaceId, id: team.id })}
                    type="button"
                  >
                    Delete
                  </button>
                ) : null}
              </div>

              {/*
                Renamed in place, in the panel that is already open. "Platform"
                becoming "Infrastructure" should not cost a delete and a new
                team — every @-mention and assignment points at the old one.
              */}
              {open === team.id && canManage ? (
                <div className="flex items-center gap-2 border-border-subtle border-t px-3.5 py-2">
                  <span className="font-mono text-2xs text-tertiary uppercase tracking-caps">
                    Name
                  </span>
                  <input
                    aria-label={`Rename ${team.name}`}
                    className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-xs outline-none focus:border-border-accent"
                    defaultValue={team.name}
                    key={team.name}
                    maxLength={120}
                    onBlur={(event) => {
                      const next = event.target.value.trim();
                      if (workspaceId && next && next !== team.name) {
                        update.mutate({ workspaceId, id: team.id, name: next });
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                    }}
                  />
                </div>
              ) : null}

              {open === team.id ? (
                <TeamMembers
                  canManage={canManage}
                  everyone={people.data?.members ?? []}
                  teamId={team.id}
                  workspaceId={workspaceId}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TeamMembers({
  workspaceId,
  teamId,
  everyone,
  canManage,
}: {
  workspaceId: string | undefined;
  teamId: string;
  everyone: Array<{ userId: string; name: string; email: string; image: string | null }>;
  canManage: boolean;
}) {
  const utils = trpc.useUtils();
  const members = trpc.team.members.useQuery(
    { workspaceId, teamId },
    { enabled: Boolean(workspaceId) },
  );

  const refresh = () => {
    void utils.team.members.invalidate({ workspaceId, teamId });
    void utils.team.list.invalidate();
  };

  const add = trpc.team.addMember.useMutation({ onSuccess: refresh });
  const remove = trpc.team.removeMember.useMutation({ onSuccess: refresh });

  const inTeam = new Set((members.data?.members ?? []).map((member) => member.userId));
  const rest = everyone.filter((person) => !inTeam.has(person.userId));

  return (
    <div className="border-border-subtle border-t bg-subtle px-3.5 py-3">
      {members.isPending ? (
        <Skeleton className="h-8 w-full" />
      ) : (members.data?.members.length ?? 0) === 0 ? (
        <p className="text-tertiary text-xs">Nobody in this team yet.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {(members.data?.members ?? []).map((member) => (
            <li
              className="flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface py-0.5 pr-1.5 pl-0.5 text-xs"
              key={member.userId}
            >
              <Avatar
                className="rounded-full"
                id={member.userId}
                image={member.image}
                name={member.name}
                size="xs"
              />
              <span className="max-w-32 truncate text-secondary">{member.name}</span>
              {canManage ? (
                <button
                  aria-label={`Remove ${member.name} from this team`}
                  className="rounded text-tertiary transition-colors duration-fast ease-out hover:text-danger"
                  onClick={() =>
                    workspaceId && remove.mutate({ workspaceId, teamId, userId: member.userId })
                  }
                  type="button"
                >
                  ×
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage && rest.length > 0 ? (
        <label className="mt-2.5 flex items-center gap-2">
          <span className="font-mono text-2xs text-tertiary uppercase tracking-caps">Add</span>
          <select
            className={cn(
              'min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1',
              'text-primary text-xs outline-none',
            )}
            onChange={(event) => {
              const userId = event.target.value;
              // Reset first: the select is a command, not a value, and leaving
              // the last person's name in it reads as "this is who is
              // selected" when they have already been added.
              event.target.value = '';
              if (workspaceId && userId) add.mutate({ workspaceId, teamId, userId });
            }}
            value=""
          >
            <option value="">Somebody in the workspace…</option>
            {rest.map((person) => (
              <option key={person.userId} value={person.userId}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {add.error ? <p className="mt-1.5 text-danger text-2xs">{add.error.message}</p> : null}
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        'shrink-0 text-tertiary transition-transform duration-fast ease-out',
        open && 'rotate-90',
      )}
      fill="none"
      height="12"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.6"
      viewBox="0 0 16 16"
      width="12"
    >
      <path d="m6 3.5 4.5 4.5L6 12.5" />
    </svg>
  );
}
