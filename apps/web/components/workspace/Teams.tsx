'use client';

import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader } from '@/components/ui/Page';
import { ListSkeleton, Skeleton } from '@/components/ui/Skeleton';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { CaretRight, UsersThree, X } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { type FormEvent, useState } from 'react';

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

  const teams = trpc.team.list.useQuery({ workspaceId }, { enabled: ready });
  const state = listState(workspace, teams);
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
    <Page>
      <PageHeader
        actions={
          canManage && items.length > 0 ? (
            <Button size="sm" onClick={() => setCreating((value) => !value)}>
              {creating ? 'Cancel' : 'New team'}
            </Button>
          ) : null
        }
        icon={<UsersThree size={20} />}
        subtitle={workspace.data?.name}
        title="Teams"
      />
      <PageBody>
        <p className="border-border-subtle border-b px-5 py-3 text-secondary text-sm">
          A name for a set of people. Use one to reach everyone in it with{' '}
          <span className="font-mono text-primary text-xs">@</span> in a message. A team grants no
          access to anything — channels decide that themselves.
        </p>

        {creating ? (
          <form
            className="flex items-center gap-2 border-border-subtle border-b bg-sunken px-5 py-2.5"
            onSubmit={submit}
          >
            <input
              aria-label="Team name"
              className="min-w-0 flex-1 bg-transparent text-base text-primary outline-none placeholder:text-disabled"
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
          <p className="px-5 pt-3 text-danger text-sm" role="alert">
            {(create.error ?? update.error)?.message}
          </p>
        ) : null}

        {state.status === 'loading' ? (
          <ListSkeleton label="Loading teams" lead="icon" trailing />
        ) : state.status === 'error' ? (
          <LoadFailed error={state.error} onRetry={state.retry} what="teams" />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<UsersThree size={24} />}
            title="No teams yet"
            description="Most workspaces need one per discipline — design, platform, support — or none at all. They are worth making once two people keep being mentioned together."
            action={
              canManage ? <Button onClick={() => setCreating(true)}>New team</Button> : undefined
            }
          />
        ) : (
          <ul>
            {items.map((team) => (
              <li className="border-border-subtle border-b" key={team.id}>
                <div className="flex items-center gap-3 px-5 py-2.5 transition-colors duration-fast ease-out hover:bg-hover">
                  <button
                    aria-expanded={open === team.id}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    onClick={() => setOpen((current) => (current === team.id ? null : team.id))}
                    type="button"
                  >
                    <Chevron open={open === team.id} />
                    <span className="truncate font-bold text-message text-primary">
                      {team.name}
                    </span>
                    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-secondary text-xs tabular-nums">
                      {team.memberCount}
                    </span>
                  </button>

                  {canManage ? (
                    <Button
                      className="hover:text-danger"
                      onClick={() => workspaceId && remove.mutate({ workspaceId, id: team.id })}
                      size="sm"
                      variant="ghost"
                    >
                      Delete
                    </Button>
                  ) : null}
                </div>

                {/*
                  Renamed in place, in the panel that is already open. "Platform"
                  becoming "Infrastructure" should not cost a delete and a new
                  team — every @-mention points at the old one.
                */}
                {open === team.id && canManage ? (
                  <div className="flex items-center gap-2 border-border-subtle border-t bg-sunken px-5 py-2">
                    <span className="w-12 shrink-0 font-semibold text-secondary text-xs">Name</span>
                    <input
                      aria-label={`Rename ${team.name}`}
                      className="h-8 min-w-0 flex-1 rounded-md border border-border-default bg-surface px-2 text-primary text-sm outline-none focus:border-border-accent"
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
      </PageBody>
    </Page>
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
    <div className="border-border-subtle border-t bg-sunken px-5 py-3">
      {members.isPending ? (
        <Skeleton className="h-6 w-2/3 rounded-full" />
      ) : members.isError ? (
        <p className="flex items-center gap-2 text-secondary text-sm" role="alert">
          Couldn’t load this team’s members.
          <Button onClick={() => void members.refetch()} size="sm" variant="ghost">
            Try again
          </Button>
        </p>
      ) : (members.data?.members.length ?? 0) === 0 ? (
        <p className="text-secondary text-sm">Nobody in this team yet.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {(members.data?.members ?? []).map((member) => (
            <li
              className="flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface py-0.5 pr-1.5 pl-0.5 text-sm"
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
                  className="flex size-4 items-center justify-center rounded text-tertiary transition-colors duration-fast ease-out hover:text-danger"
                  onClick={() =>
                    workspaceId && remove.mutate({ workspaceId, teamId, userId: member.userId })
                  }
                  type="button"
                >
                  <X aria-hidden="true" size={12} weight="bold" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage && rest.length > 0 ? (
        <label className="mt-2.5 flex items-center gap-2">
          <span className="w-12 shrink-0 font-semibold text-secondary text-xs">Add</span>
          <select
            className={cn(
              'h-8 min-w-0 flex-1 rounded-md border border-border-default bg-surface px-2',
              'text-primary text-sm outline-none focus:border-border-accent',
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

      {add.error ? <p className="mt-1.5 text-danger text-xs">{add.error.message}</p> : null}
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <CaretRight
      aria-hidden="true"
      className={cn(
        'shrink-0 text-tertiary transition-transform duration-fast ease-out',
        open && 'rotate-90',
      )}
      size={12}
      weight="bold"
    />
  );
}
