'use client';

import { Avatar } from '@/components/ui/Avatar';
import { useSession } from '@/lib/auth-client';
import { trpc } from '@/lib/trpc';
import { usePopover } from '@/lib/use-popover';
import { NotePencil, Plus } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Start a conversation with one person, or a few.
 *
 * `channel.openDirect` returns the existing conversation when the same set of
 * people already has one, so this never produces a second DM with somebody —
 * picking a colleague you have spoken to before takes you back to that thread,
 * which is what a person expects from "message Ada".
 *
 * Group DMs are the same call with more people in it. The cap mirrors the API's
 * fifteen, and past a handful the right answer is a private channel anyway.
 */
export function NewMessage({
  workspaceId,
  workspaceSlug,
  variant = 'section',
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  /**
   * `section` is the small + beside "Direct messages"; `compose` is the round
   * compose button in the sidebar header, where Slack puts "new message".
   */
  variant?: 'section' | 'compose';
}) {
  const router = useRouter();
  const { data: session } = useSession();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const people = trpc.workspace.members.useQuery(
    { workspaceId },
    { enabled: open && Boolean(workspaceId) },
  );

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

  const utils = trpc.useUtils();
  const openDirect = trpc.channel.openDirect.useMutation({
    onSuccess: async (channel) => {
      setOpen(false);
      setPicked([]);
      setQuery('');
      await utils.channel.list.invalidate();
      router.push(`/w/${workspaceSlug}/c/${channel.id}`);
    },
  });

  // Everyone except the caller, who is always in the conversation and is not
  // somebody you can choose to message.
  const candidates = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (people.data?.members ?? [])
      .filter((member) => member.userId !== session?.user?.id)
      .filter(
        (member) =>
          !needle ||
          member.name.toLowerCase().includes(needle) ||
          member.email.toLowerCase().includes(needle),
      );
  }, [people.data, query, session?.user?.id]);

  const toggle = (userId: string) =>
    setPicked((current) =>
      current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId],
    );

  return (
    <div className="relative" ref={root}>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={variant === 'compose' ? 'Compose a message' : 'New message'}
        className={cn(
          'flex items-center justify-center transition-colors duration-fast ease-out',
          variant === 'compose'
            ? 'size-8 rounded-lg bg-chrome-active text-on-chrome hover:bg-chrome-hover'
            : 'size-6 rounded-md text-on-chrome-muted hover:bg-chrome-hover hover:text-on-chrome',
        )}
        onClick={() => {
          // Positioned from the button's place on screen rather than inside the
          // sidebar. The sidebar is a scroll container narrower than this
          // panel, so an absolutely positioned child overflowed it, scrolled it
          // sideways and pushed the channel list out of view.
          const rect = trigger.current?.getBoundingClientRect();
          if (rect) {
            const width = 256;
            const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
            setAnchor({ top: rect.bottom + 4, left });
          }
          setOpen((value) => !value);
        }}
        ref={trigger}
        title={variant === 'compose' ? 'Compose a message' : 'New message'}
        type="button"
      >
        {variant === 'compose' ? (
          <NotePencil aria-hidden="true" size={18} />
        ) : (
          <Plus aria-hidden="true" size={14} weight="bold" />
        )}
      </button>

      {open ? (
        <div
          aria-label="New message"
          ref={panel}
          // biome-ignore lint/a11y/useSemanticElements: a non-modal popover positioned by hand; the <dialog> element brings its own positioning and styles.
          role="dialog"
          className={cn(
            'fixed z-50 w-64 overflow-hidden rounded-xl',
            'border border-border-subtle bg-surface shadow-lg',
          )}
          style={anchor ? { top: anchor.top, left: anchor.left } : undefined}
        >
          <div className="border-border-subtle border-b p-2">
            <input
              aria-label="Find a person"
              className="w-full rounded-md border border-border-subtle bg-surface px-2 py-1.5 text-primary text-xs outline-none placeholder:text-disabled focus:border-border-accent"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Message someone…"
              value={query}
            />
          </div>

          <ul className="max-h-64 overflow-y-auto p-1">
            {people.isPending ? (
              <li className="px-2 py-1.5 text-tertiary text-xs">Loading people…</li>
            ) : candidates.length === 0 ? (
              <li className="px-2 py-1.5 text-tertiary text-xs">
                {(people.data?.members.length ?? 0) <= 1
                  ? 'Nobody else is in this workspace yet. Invite someone first.'
                  : 'Nobody matches.'}
              </li>
            ) : (
              candidates.map((member) => {
                const selected = picked.includes(member.userId);
                return (
                  <li key={member.userId}>
                    <button
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs',
                        'transition-colors duration-fast ease-out hover:bg-hover',
                        selected && 'bg-accent-subtle',
                      )}
                      // A toggle: announced as selected or not, not just a ✓.
                      aria-pressed={selected}
                      onClick={() => toggle(member.userId)}
                      type="button"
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
                      {selected ? (
                        <span aria-hidden="true" className="text-accent text-xs">
                          ✓
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          <div className="flex items-center justify-between gap-2 border-border-subtle border-t p-2">
            <span className="text-2xs text-tertiary">
              {picked.length === 0
                ? 'Pick one person, or several for a group.'
                : `${picked.length} selected`}
            </span>
            <button
              className="rounded-md bg-accent px-2.5 py-1 font-medium text-2xs text-on-accent disabled:opacity-50"
              disabled={picked.length === 0 || openDirect.isPending || !workspaceId}
              onClick={() => workspaceId && openDirect.mutate({ workspaceId, userIds: picked })}
              type="button"
            >
              {openDirect.isPending ? 'Opening…' : 'Message'}
            </button>
          </div>

          {openDirect.error ? (
            <p className="px-2 pb-2 text-danger text-2xs">{openDirect.error.message}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
