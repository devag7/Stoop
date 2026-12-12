'use client';

import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, PageSection } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { useSession } from '@/lib/auth-client';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { Users } from '@phosphor-icons/react';
import { type FormEvent, useState } from 'react';

/**
 * Who is in this workspace, and how more people get in.
 *
 * An invitation is a link. When the install sends email, the server mails it to
 * the invited address; either way it is shown here exactly once, right after it
 * is made, because the server keeps only a digest of the token and cannot show
 * it again. That is also why a lost link is fixed by revoking and inviting
 * again rather than by "resend".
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

  const members = trpc.workspace.members.useQuery({ workspaceId }, { enabled: ready });
  const pending = trpc.invitation.list.useQuery({ workspaceId }, { enabled: ready && canManage });
  const state = listState(workspace, members);

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [link, setLink] = useState<{ email: string; url: string; emailed: boolean } | null>(null);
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
        emailed: result.emailed,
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
  const sendsEmail = pending.data?.sendsEmail === true;

  return (
    <Page>
      <PageHeader icon={<Users size={20} />} subtitle={workspace.data?.name} title="People" />
      <PageBody variant="form">
        {canManage ? (
          <PageSection
            description={
              sendsEmail
                ? 'We email them a link. They open it, sign in or create an account, and they are in.'
                : 'This install doesn’t send email, so you get a link to pass on. They open it, sign in or create an account, and they are in.'
            }
            title="Invite someone"
          >
            <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
              <label className="flex min-w-48 flex-1 flex-col gap-1.5">
                <span className={FIELD_LABEL}>Email</span>
                <input
                  className={INPUT}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="ada@example.com"
                  type="email"
                  value={email}
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL}>Role</span>
                <select
                  className={INPUT}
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
                {sendsEmail ? 'Send invitation' : 'Create invite link'}
              </Button>
            </form>
            <p className="text-secondary text-sm">{ROLE_HINT[role]}</p>

            {invite.error ? <p className="text-danger text-sm">{invite.error.message}</p> : null}

            {link ? (
              <div className="flex flex-col gap-2 rounded-lg border border-border-accent bg-accent-subtle p-3">
                <output className="block text-accent-subtle-text text-sm">
                  {link.emailed ? (
                    <>
                      Invitation emailed to <span className="font-semibold">{link.email}</span>. The
                      link works once, for that address, for seven days. You can also send it
                      yourself; it won’t be shown again.
                    </>
                  ) : (
                    <>
                      {sendsEmail ? 'The email could not be sent. ' : null}
                      Send this link to <span className="font-semibold">{link.email}</span>. It
                      works once, for that address, for seven days, and it won’t be shown again.
                    </>
                  )}
                </output>
                <div className="flex items-center gap-2">
                  <input
                    aria-label="Invite link"
                    className="h-8 min-w-0 flex-1 rounded-md border border-border-default bg-surface px-2 font-mono text-primary text-xs"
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
          </PageSection>
        ) : null}

        {canManage && pending.isError ? (
          <p className="flex items-center gap-2 text-secondary text-sm" role="alert">
            Couldn’t load the invitations waiting to be accepted.
            <Button onClick={() => void pending.refetch()} size="sm" variant="ghost">
              Try again
            </Button>
          </p>
        ) : null}

        {canManage && invitations.length > 0 ? (
          <PageSection title="Waiting to join">
            <ul>
              {invitations.map((entry) => (
                <li className={LIST_ROW} key={entry.id}>
                  <span className="min-w-0 flex-1 truncate text-base text-primary">
                    {entry.email}
                  </span>
                  <span className="text-secondary text-xs capitalize">{entry.role}</span>
                  <span className="text-tertiary text-xs">
                    until {new Date(entry.expiresAt).toLocaleDateString()}
                  </span>
                  <Button
                    className="hover:text-danger"
                    onClick={() => workspaceId && revoke.mutate({ workspaceId, id: entry.id })}
                    size="sm"
                    variant="ghost"
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          </PageSection>
        ) : null}

        <PageSection
          description={canManage ? undefined : 'Ask an admin to invite somebody new.'}
          title={`Members · ${list.length}`}
        >
          {state.status === 'loading' ? (
            <ListSkeleton flush label="Loading members" lead="avatar" rows={4} trailing />
          ) : state.status === 'error' ? (
            <LoadFailed error={state.error} onRetry={state.retry} size="sm" what="the members" />
          ) : list.length === 0 ? (
            // Only you can see this page, so there is always one member: an
            // empty list means the answer came back wrong, not that nobody is here.
            <EmptyState
              size="sm"
              title="Nobody to show"
              description="Reload the page; if it stays empty, the workspace's members could not be read."
            />
          ) : (
            <ul>
              {list.map((member) => {
                const isMe = member.userId === session?.user?.id;
                return (
                  <li className={LIST_ROW} key={member.userId}>
                    <Avatar id={member.userId} image={member.image} name={member.name} size="md" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-semibold text-base text-primary">
                        {member.name}
                        {isMe ? (
                          <span className="ml-1.5 font-normal text-tertiary text-xs">you</span>
                        ) : null}
                      </span>
                      <span className="truncate text-secondary text-xs">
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
                          className="h-8 rounded-md border border-border-default bg-surface px-1.5 text-primary text-sm outline-none focus:border-border-accent"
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
                            <Button
                              disabled={removeMember.isPending}
                              onClick={() =>
                                workspaceId &&
                                removeMember.mutate({ workspaceId, userId: member.userId })
                              }
                              size="sm"
                              variant="danger"
                            >
                              Remove
                            </Button>
                            <Button onClick={() => setRemoving(null)} size="sm" variant="ghost">
                              Keep
                            </Button>
                          </span>
                        ) : (
                          <Button
                            className="hover:text-danger"
                            onClick={() => setRemoving(member.userId)}
                            size="sm"
                            variant="ghost"
                          >
                            Remove…
                          </Button>
                        )}
                      </>
                    ) : (
                      <span className="text-secondary text-xs capitalize">{member.role}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {changeRole.error ? (
            <p className="text-danger text-sm">{changeRole.error.message}</p>
          ) : null}
          {removeMember.error ? (
            <p className="text-danger text-sm">{removeMember.error.message}</p>
          ) : null}
        </PageSection>
      </PageBody>
    </Page>
  );
}

const FIELD_LABEL = 'font-medium text-primary text-sm';

const INPUT =
  'h-9 rounded-md border border-border-default bg-surface px-2.5 text-base text-primary outline-none placeholder:text-tertiary focus:border-border-accent';

/** A row in a list inside a settings column: no side padding, a hairline under it. */
const LIST_ROW = 'flex items-center gap-3 border-border-subtle border-b py-2.5 last:border-b-0';
