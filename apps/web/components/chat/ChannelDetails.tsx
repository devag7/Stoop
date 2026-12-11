'use client';

import { Avatar } from '@/components/ui/Avatar';
import { trpc } from '@/lib/trpc';
import { usePopover } from '@/lib/use-popover';
import { Users } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Who is in a conversation, what it has pinned, and the way out of it.
 *
 * Three procedures that existed with no caller. The member list is the answer to
 * "who will read this if I post it", which in a private channel is the question
 * that decides what gets said. Leaving had no control at all — joining a channel
 * was one click and there was no way back.
 *
 * Pinned messages carry an author id and no name, so names are joined from the
 * workspace member list rather than widening the message query for one panel.
 */
export function ChannelDetails({
  workspaceId,
  workspaceSlug,
  channelId,
  channelName,
  isDirect,
  isMember,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  channelId: string;
  channelName: string;
  isDirect: boolean;
  isMember: boolean;
}) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'members' | 'pinned'>('members');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const enabled = open && Boolean(workspaceId);

  // Always loaded, not only once the panel opens: the header shows the count
  // and the first faces, and a member button that reads blank until clicked
  // looks broken.
  const members = trpc.channel.members.useQuery(
    { workspaceId, id: channelId },
    { enabled: Boolean(workspaceId) },
  );
  const pinned = trpc.message.pinned.useQuery(
    { workspaceId, channelId },
    { enabled: enabled && tab === 'pinned' },
  );
  const people = trpc.workspace.members.useQuery(
    { workspaceId },
    { enabled: enabled && tab === 'pinned' },
  );

  const names = useMemo(
    () => new Map((people.data?.members ?? []).map((member) => [member.userId, member.name])),
    [people.data],
  );

  const leave = trpc.channel.leave.useMutation({
    onSuccess: async () => {
      setOpen(false);
      await utils.channel.list.invalidate();
      router.push(`/w/${workspaceSlug}/c`);
    },
  });

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);
  // Focus in on opening, and Escape back to the trigger.
  const panel = useRef<HTMLDivElement>(null);
  usePopover({ open, panel, onClose: () => setOpen(false) });

  const memberRows = members.data?.members ?? [];

  return (
    <div className="relative" ref={root}>
      <button
        aria-expanded={open}
        aria-label="Members and pinned messages"
        className={cn(
          'flex h-8 items-center gap-1.5 rounded-lg border border-border-default py-1 pr-2 pl-1 font-semibold text-secondary text-sm',
          'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
          open && 'bg-hover text-primary',
        )}
        onClick={() => setOpen((value) => !value)}
        title="Members and pinned messages"
        type="button"
      >
        {memberRows.length > 0 ? (
          <Users aria-hidden="true" className="ml-1 sm:hidden" size={16} />
        ) : null}
        {memberRows.length > 0 ? (
          <span aria-hidden="true" className="hidden -space-x-1.5 sm:flex">
            {memberRows.slice(0, 3).map((member) => (
              <Avatar
                className="ring-2 ring-surface"
                id={member.userId}
                image={member.image}
                key={member.userId}
                name={member.name}
                size="sm"
              />
            ))}
          </span>
        ) : (
          <Users aria-hidden="true" className="ml-1" size={16} />
        )}
        {members.data ? <span className="tabular-nums">{memberRows.length}</span> : null}
      </button>

      {open ? (
        <section
          aria-label="Members and pinned messages"
          ref={panel}
          className={cn(
            'absolute top-[calc(100%+6px)] right-0 z-50 flex max-h-[70vh] w-80 flex-col overflow-hidden rounded-xl',
            // On a phone, the width of the screen: right-aligned to its button
            // it ran about 30px off the left edge (found Dec 3).
            'max-sm:fixed max-sm:inset-x-3 max-sm:top-24 max-sm:w-auto',
            'border border-border-subtle bg-surface shadow-lg',
          )}
        >
          <div className="flex items-center gap-1 border-border-subtle border-b p-1.5">
            {(['members', 'pinned'] as const).map((entry) => (
              <button
                aria-pressed={tab === entry}
                className={cn(
                  'flex-1 rounded-md px-2 py-1 font-medium text-xs transition-colors duration-fast ease-out',
                  tab === entry
                    ? 'bg-accent-subtle text-accent-subtle-text'
                    : 'text-secondary hover:bg-hover',
                )}
                key={entry}
                onClick={() => setTab(entry)}
                type="button"
              >
                {entry === 'members' ? 'Members' : 'Pinned'}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {tab === 'members' ? (
              members.isPending ? (
                <p className="px-2 py-1.5 text-tertiary text-xs">Loading…</p>
              ) : (
                <ul className="flex flex-col">
                  {memberRows.map((member) => (
                    <li
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs"
                      key={member.userId}
                    >
                      <Avatar
                        id={member.userId}
                        image={member.image}
                        name={member.name}
                        size="sm"
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-primary">{member.name}</span>
                        <span className="truncate text-2xs text-tertiary">{member.email}</span>
                      </span>
                      {member.role === 'owner' ? (
                        <span className="text-[10px] text-tertiary uppercase tracking-caps">
                          owner
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )
            ) : pinned.isPending ? (
              <p className="px-2 py-1.5 text-tertiary text-xs">Loading…</p>
            ) : (pinned.data?.messages.length ?? 0) === 0 ? (
              <p className="px-2 py-3 text-center text-tertiary text-xs">
                Nothing pinned. Pin a message from its menu to keep it here.
              </p>
            ) : (
              <ul className="flex flex-col gap-1">
                {(pinned.data?.messages ?? []).map((message) => (
                  <li
                    className="rounded-md border border-border-subtle px-2.5 py-2"
                    key={message.id}
                  >
                    <p className="text-2xs text-tertiary">
                      {(message.authorId && names.get(message.authorId)) ?? 'Someone'} ·{' '}
                      {new Date(message.createdAt).toLocaleDateString()}
                    </p>
                    <p className="mt-0.5 line-clamp-3 text-primary text-xs">{message.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* A DM cannot be left — it is defined by who is in it — so only a
              channel offers the way out. */}
          {!isDirect && isMember ? (
            <div className="border-border-subtle border-t p-1.5">
              {confirmLeave ? (
                <div className="flex items-center gap-1.5">
                  <button
                    className="flex-1 rounded-md bg-danger-solid px-2 py-1.5 font-medium text-on-accent text-xs disabled:opacity-50"
                    disabled={!workspaceId || leave.isPending}
                    onClick={() => workspaceId && leave.mutate({ workspaceId, id: channelId })}
                    type="button"
                  >
                    Leave #{channelName}
                  </button>
                  <button
                    className="rounded-md px-2 py-1.5 text-tertiary text-xs hover:text-secondary"
                    onClick={() => setConfirmLeave(false)}
                    type="button"
                  >
                    Stay
                  </button>
                </div>
              ) : (
                <button
                  className="w-full rounded-md px-2 py-1.5 text-left text-tertiary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-danger"
                  onClick={() => setConfirmLeave(true)}
                  type="button"
                >
                  Leave channel…
                </button>
              )}
              {leave.error ? (
                <p className="px-2 pt-1 text-danger text-2xs">{leave.error.message}</p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
