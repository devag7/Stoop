'use client';

import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { trpc } from '@/lib/trpc';
import { usePopover } from '@/lib/use-popover';
import { Bell, BellSlash, DotsThree, Star } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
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
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);
  // Focus in on opening, arrows between items, Escape back to the ⋯.
  const panel = useRef<HTMLDivElement>(null);
  usePopover({ open, panel, menu: true, onClose: () => setOpen(false) });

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
        // Shown at every width: below 640px they were hidden and not in the ⋯
        // menu either, so a phone could not star or mute a channel (Dec 3).
        <span className="flex items-center">
          <IconToggle
            active={isStarred}
            disabled={!workspaceId || setPreferences.isPending}
            label={isStarred ? 'Unstar this channel' : 'Star this channel'}
            onClick={() =>
              workspaceId &&
              setPreferences.mutate({ workspaceId, id: channel.id, isStarred: !isStarred })
            }
          >
            <Star size={18} weight={isStarred ? 'fill' : 'regular'} />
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
            {isMuted ? <BellSlash size={18} /> : <Bell size={18} />}
          </IconToggle>
        </span>
      ) : null}

      <div className="relative">
        <IconToggle
          active={open}
          label="Channel settings"
          popup
          onClick={() => setOpen((value) => !value)}
        >
          <DotsThree size={20} weight="bold" />
        </IconToggle>

        {open ? (
          <div
            className={cn(
              'absolute top-full right-0 z-50 mt-1 w-72 overflow-hidden rounded-lg',
              'border border-border-subtle bg-surface-raised p-1 shadow-lg',
            )}
            aria-label="Channel settings"
            ref={panel}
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
                    <p className="mb-1.5 label-caps" id="channel-notify-label">
                      Notify me about
                    </p>
                    <div
                      aria-labelledby="channel-notify-label"
                      className="flex gap-1"
                      // biome-ignore lint/a11y/useSemanticElements: a group inside a menu; a fieldset there would bring a form's semantics.
                      role="group"
                    >
                      {NOTIFICATION_LEVELS.map((level) => (
                        <button
                          aria-checked={notificationLevel === level.value}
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
                          // One of three, chosen in the menu: ↑/↓ reach it.
                          role="menuitemradio"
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
  popup = false,
}: {
  active: boolean;
  children: React.ReactNode;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  /** Opens a menu: announced as expanded or collapsed, not pressed. */
  popup?: boolean;
}) {
  return (
    <button
      aria-label={label}
      {...(popup
        ? { 'aria-expanded': active, 'aria-haspopup': 'menu' as const }
        : { 'aria-pressed': active })}
      className={cn(
        'flex size-8 items-center justify-center rounded-md transition-colors duration-fast ease-out',
        'disabled:opacity-50',
        active ? 'text-accent' : 'text-secondary hover:bg-hover hover:text-primary',
      )}
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      <span aria-hidden="true" className="flex">
        {children}
      </span>
    </button>
  );
}
