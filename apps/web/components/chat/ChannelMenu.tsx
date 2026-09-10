'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { type FormEvent, useEffect, useRef, useState } from 'react';

/**
 * Everything you can do *to* a channel, as against in it.
 *
 * Star and mute sit in the header rather than behind the menu because they are
 * the two people toggle daily, and a preference two clicks deep is a
 * preference that gets set once and forgotten.
 *
 * Muting, starring and the notification level are the caller's own; renaming
 * and archiving change the channel for everyone. They are visually separated for that reason — the same
 * menu holding "quieten this for me" and "close this for the team" needs to
 * make the difference obvious before somebody clicks.
 */

/**
 * What reaches the inbox from this channel.
 *
 * Two options, not the three the column can hold. The schema's `mentions` is
 * deliberately not offered, because it is exactly what `all` already does:
 * this product does not write a notification per message — the sidebar's
 * unread state is that, and duplicating it in the inbox would make the inbox
 * a second unread count rather than a list of things addressed to you.
 *
 * Offering a third button that behaved identically to the first would be a
 * setting that teaches people their settings do nothing.
 */
const NOTIFICATION_LEVELS = [
  {
    value: 'all' as const,
    label: 'Mentions',
    hint: 'When your name, @channel or @everyone is used.',
  },
  { value: 'none' as const, label: 'Nothing', hint: 'Nothing from this channel reaches you.' },
];

export interface ChannelMenuChannel {
  id: string;
  name: string | null;
  topic: string | null;
  description: string | null;
  isDefault: boolean;
  archivedAt: Date | null;
  membership: {
    isMuted: boolean;
    isStarred: boolean;
    notificationLevel: 'all' | 'mentions' | 'none';
  } | null;
}

export function ChannelMenu({
  workspaceId,
  channel,
  canManage,
}: {
  workspaceId: string | undefined;
  channel: ChannelMenuChannel;
  /** `channel:manage`. Without it the destructive half is not rendered at all. */
  canManage: boolean;
}) {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(channel.name ?? '');
  const [topic, setTopic] = useState(channel.topic ?? '');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const refresh = async () => {
    await Promise.all([
      utils.channel.byId.invalidate({ workspaceId, id: channel.id }),
      // The sidebar carries the star and the mute too, so both have to move
      // together or the row and the header disagree about the same channel.
      utils.channel.list.invalidate(),
    ]);
  };

  const setPreferences = trpc.channel.setPreferences.useMutation({ onSuccess: refresh });
  const update = trpc.channel.update.useMutation({
    onSuccess: async () => {
      setEditing(false);
      setOpen(false);
      await refresh();
    },
  });
  const setArchived = trpc.channel.setArchived.useMutation({
    onSuccess: async () => {
      setOpen(false);
      await refresh();
    },
  });

  const notificationLevel = channel.membership?.notificationLevel ?? 'all';
  const isStarred = channel.membership?.isStarred ?? false;
  const isMuted = channel.membership?.isMuted ?? false;
  const isArchived = channel.archivedAt !== null;
  const joined = channel.membership !== null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId) return;
    update.mutate({
      workspaceId,
      id: channel.id,
      name: name.trim(),
      topic: topic.trim() === '' ? null : topic.trim(),
    });
  }

  return (
    <div className="flex items-center gap-0.5" ref={root}>
      {joined ? (
        <>
          <IconToggle
            active={isStarred}
            disabled={!workspaceId || setPreferences.isPending}
            label={isStarred ? 'Unstar this channel' : 'Star this channel'}
            onClick={() =>
              workspaceId &&
              setPreferences.mutate({ workspaceId, id: channel.id, isStarred: !isStarred })
            }
          >
            <path
              d="M8 1.9 9.9 5.8l4.3.6-3.1 3 .7 4.3L8 11.7 4.2 13.7l.7-4.3-3.1-3 4.3-.6L8 1.9Z"
              fill={isStarred ? 'currentColor' : 'none'}
            />
          </IconToggle>

          <IconToggle
            active={isMuted}
            disabled={!workspaceId || setPreferences.isPending}
            label={isMuted ? 'Unmute this channel' : 'Mute this channel'}
            onClick={() =>
              workspaceId &&
              setPreferences.mutate({ workspaceId, id: channel.id, isMuted: !isMuted })
            }
          >
            <path d="M6.2 12.4h3.6M4 6.6a4 4 0 0 1 8 0c0 3 1 4 1 4H3s1-1 1-4Z" />
            {isMuted ? <path d="m2.4 2.4 11.2 11.2" /> : null}
          </IconToggle>
        </>
      ) : null}

      <div className="relative">
        <IconToggle
          active={open}
          label="Channel settings"
          onClick={() => setOpen((value) => !value)}
        >
          <circle cx="3.4" cy="8" fill="currentColor" r="1.1" stroke="none" />
          <circle cx="8" cy="8" fill="currentColor" r="1.1" stroke="none" />
          <circle cx="12.6" cy="8" fill="currentColor" r="1.1" stroke="none" />
        </IconToggle>

        {open ? (
          <div
            className={cn(
              'absolute top-full right-0 z-50 mt-1 w-72 overflow-hidden rounded-lg',
              'border border-border-subtle bg-surface-raised p-1 shadow-lg',
            )}
            role="menu"
          >
            {editing ? (
              <form className="space-y-3 p-2" onSubmit={submit}>
                <TextField
                  label="Name"
                  onChange={(event) => setName(event.target.value)}
                  required
                  value={name}
                />
                <TextField
                  hint="One line on what belongs here. Shown beside the name."
                  label="Topic"
                  onChange={(event) => setTopic(event.target.value)}
                  value={topic}
                />
                {update.error ? (
                  <p className="text-danger text-xs">{update.error.message}</p>
                ) : null}
                <div className="flex items-center gap-2">
                  <Button loading={update.isPending} size="sm" type="submit">
                    Save
                  </Button>
                  <Button onClick={() => setEditing(false)} size="sm" type="button" variant="ghost">
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <>
                {/*
                  Notifications first, and above the line that separates "mine"
                  from "everyone's". This is the setting people come here for —
                  the star and the mute are in the header precisely because they
                  are the two they change daily, and this is the third.
                */}
                {joined ? (
                  <div className="px-2 py-1.5">
                    <p className="mb-1.5 font-mono text-2xs text-tertiary uppercase tracking-caps">
                      Notify me about
                    </p>
                    <div className="flex gap-1">
                      {NOTIFICATION_LEVELS.map((level) => (
                        <button
                          className={cn(
                            'flex-1 rounded-md border px-2 py-1 font-medium text-2xs',
                            'transition-colors duration-fast ease-out',
                            notificationLevel === level.value
                              ? 'border-border-accent bg-accent-subtle text-accent-subtle-text'
                              : 'border-border-subtle text-secondary hover:text-primary',
                          )}
                          disabled={!workspaceId || setPreferences.isPending}
                          key={level.value}
                          onClick={() =>
                            workspaceId &&
                            setPreferences.mutate({
                              workspaceId,
                              id: channel.id,
                              notificationLevel: level.value,
                            })
                          }
                          title={level.hint}
                          type="button"
                        >
                          {level.label}
                        </button>
                      ))}
                    </div>
                    {/*
                      Muting and this setting are not the same control and are
                      easy to mistake for one. Muting takes the channel out of
                      the sidebar's unread state; this decides what reaches the
                      inbox. Said here rather than left to be discovered.
                    */}
                    {isMuted ? (
                      <p className="mt-1.5 text-2xs text-tertiary">
                        Muted, so the sidebar stays quiet whatever this says.
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {canManage ? <div className="my-1 border-border-subtle border-t" /> : null}

                {canManage ? (
                  <MenuItem onClick={() => setEditing(true)}>Rename or set a topic</MenuItem>
                ) : null}

                {canManage ? (
                  <>
                    <div className="my-1 border-border-subtle border-t" />
                    <MenuItem
                      // Archiving keeps every message readable and searchable,
                      // which is the difference worth stating on the control
                      // itself rather than in a confirmation nobody reads.
                      danger
                      disabled={
                        !workspaceId || setArchived.isPending || (channel.isDefault && !isArchived)
                      }
                      onClick={() =>
                        workspaceId &&
                        setArchived.mutate({
                          workspaceId,
                          id: channel.id,
                          archived: !isArchived,
                        })
                      }
                    >
                      {isArchived ? 'Restore this channel' : 'Archive — history stays readable'}
                    </MenuItem>
                    {channel.isDefault && !isArchived ? (
                      <p className="px-2 pb-1 text-tertiary text-xs">
                        The default channel cannot be archived.
                      </p>
                    ) : null}
                    {setArchived.error ? (
                      <p className="px-2 pb-1 text-danger text-xs">{setArchived.error.message}</p>
                    ) : null}
                  </>
                ) : null}

                {!canManage ? (
                  <p className="px-2 py-1.5 text-tertiary text-xs">
                    Renaming and archiving need channel management.
                  </p>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MenuItem({
  children,
  danger = false,
  disabled = false,
  onClick,
}: {
  children: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={cn(
        'flex h-8 w-full items-center rounded-md px-2 text-left text-sm',
        'transition-colors duration-fast ease-out disabled:opacity-50',
        danger
          ? 'text-danger hover:bg-danger-bg'
          : 'text-secondary hover:bg-hover hover:text-primary',
      )}
      disabled={disabled}
      onClick={onClick}
      role="menuitem"
      type="button"
    >
      {children}
    </button>
  );
}

function IconToggle({
  active,
  children,
  disabled = false,
  label,
  onClick,
}: {
  active: boolean;
  children: React.ReactNode;
  disabled?: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      className={cn(
        'flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-fast ease-out',
        'disabled:opacity-50',
        active ? 'text-accent' : 'text-tertiary hover:bg-hover hover:text-secondary',
      )}
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      <svg
        aria-hidden="true"
        fill="none"
        height="15"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.4"
        viewBox="0 0 16 16"
        width="15"
      >
        {children}
      </svg>
    </button>
  );
}
