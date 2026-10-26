'use client';

import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useSession } from '@/lib/auth-client';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useEffect, useState } from 'react';

/**
 * Who is in this workspace, and how more people get in.
 *
 * There is no mail server on a stock install, so an invitation is a link. It is
 * shown exactly once, right after it is made, because the server keeps only a
 * digest of the token and cannot show it again — which is also why a lost link
 * is fixed by revoking and inviting again rather than by "resend".
 *
 * Everyone can see the member list; only admins and owners see the controls.
 * The API refuses them for anybody else regardless — hiding them only avoids
 * offering a refusal.
 */

const ROLES = ['guest', 'member', 'admin', 'owner'] as const;
type Role = (typeof ROLES)[number];

const ROLE_HINT: Record<Role, string> = {
  guest: 'Can read and post in the channels they are in. Cannot create channels or documents.',
  member: 'Everyday use: channels, direct messages, documents and the assistant.',
  admin: 'Everything a member does, plus people, settings and integrations.',
  owner: 'Everything, including deleting the workspace.',
};

export function People({ workspaceSlug }: { workspaceSlug: string }) {
  const { data: session } = useSession();
  const utils = trpc.useUtils();

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);
  const myRole = workspace.data?.role as Role | undefined;
  const canManage = myRole === 'admin' || myRole === 'owner';

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const members = trpc.workspace.members.useQuery({ workspaceId }, { enabled: ready });
  const pending = trpc.invitation.list.useQuery({ workspaceId }, { enabled: ready && canManage });

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const refresh = () => {
    void utils.workspace.members.invalidate();
    void utils.invitation.list.invalidate();
  };

  const invite = trpc.invitation.create.useMutation({
    onSuccess: (result) => {
      setLink({
        email: result.invitation.email,
        url: `${window.location.origin}/invite/${workspaceId}/${result.token}`,
      });
      setCopied(false);
      setEmail('');
      refresh();
    },
  });
  const revoke = trpc.invitation.revoke.useMutation({ onSuccess: refresh });
  const changeRole = trpc.workspace.updateMemberRole.useMutation({ onSuccess: refresh });
  const removeMember = trpc.workspace.removeMember.useMutation({
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !email.trim()) return;
    invite.mutate({ workspaceId, email: email.trim(), role });
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      // Clipboard access can be refused. The link is selectable on screen, so
      // this is an inconvenience rather than a dead end.
      setCopied(false);
    }
  }

  const list = members.data?.members ?? [];
  const invitations = pending.data?.invitations ?? [];

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
      <header className="flex flex-col gap-1">
        <p className="label-caps">{workspace.data?.name ?? 'Workspace'}</p>
        <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">People</h1>
        <p className="max-w-prose text-secondary text-sm">
          Everyone in this workspace. {canManage ? 'Invite someone with a link — ' : ''}
          {canManage
            ? 'they open it, sign in or create an account, and they are in.'
            : 'Ask an admin to invite somebody new.'}
        </p>
      </header>

      {canManage ? (
        <section className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-4">
          <h2 className="font-semibold text-primary text-sm">Invite someone</h2>
          <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
            <label className="flex min-w-48 flex-1 flex-col gap-1">
              <span className="text-2xs text-tertiary">Email</span>
              <input
                className="rounded-md border border-border-subtle bg-surface px-2.5 py-1.5 text-primary text-sm outline-none placeholder:text-disabled focus:border-border-accent"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="ada@example.com"
                type="email"
                value={email}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-2xs text-tertiary">Role</span>
              <select
                className="rounded-md border border-border-subtle bg-surface px-2 py-1.5 text-primary text-sm outline-none"
                onChange={(event) => setRole(event.target.value as Role)}
                value={role}
              >
                {ROLES.filter((entry) => entry !== 'owner' || myRole === 'owner').map((entry) => (
                  <option key={entry} value={entry}>
                    {entry[0]?.toUpperCase()}
                    {entry.slice(1)}
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit" loading={invite.isPending} disabled={!email.trim()}>
              Create invite link
            </Button>
          </form>
          <p className="text-2xs text-tertiary">{ROLE_HINT[role]}</p>

          {invite.error ? <p className="text-danger text-xs">{invite.error.message}</p> : null}

          {link ? (
            <div className="flex flex-col gap-2 rounded-md border border-border-accent bg-accent-subtle p-3">
              <p className="text-accent-subtle-text text-xs">
                Send this link to <span className="font-semibold">{link.email}</span>. It works
                once, for that address, for seven days — and it will not be shown again.
              </p>
              <div className="flex items-center gap-2">
                <input
                  aria-label="Invite link"
                  className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1.5 font-mono text-primary text-xs"
                  onFocus={(event) => event.target.select()}
                  readOnly
                  value={link.url}
                />
                <Button onClick={() => void copy()} size="sm" type="button">
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {canManage && invitations.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="label-caps">Waiting to join</h2>
          <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
            {invitations.map((entry) => (
              <li className="flex items-center gap-3 bg-surface px-3.5 py-2.5" key={entry.id}>
                <span className="min-w-0 flex-1 truncate text-primary text-sm">{entry.email}</span>
                <span className="font-mono text-2xs text-tertiary uppercase">{entry.role}</span>
                <span className="text-2xs text-tertiary">
                  until {new Date(entry.expiresAt).toLocaleDateString()}
                </span>
                <button
                  className="rounded px-1.5 py-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-danger"
                  onClick={() => workspaceId && revoke.mutate({ workspaceId, id: entry.id })}
                  type="button"
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="label-caps">Members · {list.length}</h2>
        {members.isPending ? (
          <Skeleton className="h-32 w-full" />
        ) : list.length === 0 ? (
          <EmptyState size="sm" title="Nobody here" description="This should not happen." />
        ) : (
          <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle">
            {list.map((member) => {
              const isMe = member.userId === session?.user?.id;
              return (
                <li
                  className="flex items-center gap-3 bg-surface px-3.5 py-2.5"
                  key={member.userId}
                >
                  <Avatar id={member.userId} image={member.image} name={member.name} size="md" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium text-primary text-sm">
                      {member.name}
                      {isMe ? <span className="ml-1.5 text-2xs text-tertiary">you</span> : null}
                    </span>
                    <span className="truncate text-2xs text-tertiary">
                      {member.email}
                      {member.statusText
                        ? ` · ${member.statusEmoji ?? ''} ${member.statusText}`
                        : ''}
                    </span>
                  </span>

                  {canManage && !isMe ? (
                    <>
                      <select
                        aria-label={`Role for ${member.name}`}
                        className={cn(
                          'rounded-md border border-border-subtle bg-surface px-1.5 py-1 text-xs outline-none',
                        )}
                        disabled={
                          changeRole.isPending || (member.role === 'owner' && myRole !== 'owner')
                        }
                        onChange={(event) =>
                          workspaceId &&
                          changeRole.mutate({
                            workspaceId,
                            userId: member.userId,
                            role: event.target.value as Role,
                          })
                        }
                        value={member.role}
                      >
                        {ROLES.filter((entry) => entry !== 'owner' || myRole === 'owner').map(
                          (entry) => (
                            <option key={entry} value={entry}>
                              {entry}
                            </option>
                          ),
                        )}
                      </select>

                      {removing === member.userId ? (
                        <span className="flex items-center gap-1">
                          <button
                            className="rounded-md bg-danger px-2 py-1 font-medium text-2xs text-on-accent"
                            disabled={removeMember.isPending}
                            onClick={() =>
                              workspaceId &&
                              removeMember.mutate({ workspaceId, userId: member.userId })
                            }
                            type="button"
                          >
                            Remove
                          </button>
                          <button
                            className="px-1 text-2xs text-tertiary"
                            onClick={() => setRemoving(null)}
                            type="button"
                          >
                            Keep
                          </button>
                        </span>
                      ) : (
                        <button
                          className="rounded px-1.5 py-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-danger"
                          onClick={() => setRemoving(member.userId)}
                          type="button"
                        >
                          Remove…
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="font-mono text-2xs text-tertiary uppercase">
                      {member.role}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {changeRole.error ? (
          <p className="text-danger text-xs">{changeRole.error.message}</p>
        ) : null}
        {removeMember.error ? (
          <p className="text-danger text-xs">{removeMember.error.message}</p>
        ) : null}
      </section>
    </div>
  );
}
