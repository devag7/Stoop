'use client';

import { DesktopNotificationsToggle } from '@/components/inbox/NotificationToaster';
import { Avatar } from '@/components/ui/Avatar';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { signOut, useSession } from '@/lib/auth-client';
import { openShortcuts } from '@/lib/shortcuts';
import { trpc } from '@/lib/trpc';
import { usePopover } from '@/lib/use-popover';
import { cn } from '@stoop/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

/**
 * You, in the top right.
 *
 * Everything here is about the person rather than the workspace: what you are
 * up to, whether you want to be interrupted, and how the interface looks. The
 * workspace switcher deliberately lives elsewhere — mixing "which company am I
 * in" with "am I on lunch" is how a menu becomes a drawer.
 *
 * Status and do-not-disturb are per workspace, and the copy says so where it
 * would otherwise be a surprise: the same person is a contractor in one and an
 * employee in another, and "back Monday" is not true everywhere at once.
 */

const PRESETS: Array<{ emoji: string; text: string; minutes: number | null }> = [
  { emoji: '📅', text: 'In a meeting', minutes: 60 },
  { emoji: '🍽️', text: 'At lunch', minutes: 60 },
  { emoji: '🎧', text: 'Focusing', minutes: 120 },
  { emoji: '🏠', text: 'Working remotely', minutes: null },
  { emoji: '🤒', text: 'Out sick', minutes: null },
  { emoji: '🌴', text: 'On leave', minutes: null },
];

const PAUSES: Array<{ label: string; minutes: number }> = [
  { label: '30 minutes', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '2 hours', minutes: 120 },
  { label: 'Until tomorrow', minutes: 60 * 16 },
];

export function UserMenu({
  workspaceId,
  workspaceSlug,
  placement = 'below',
}: {
  workspaceId: string | undefined;
  /** Where "Your profile" points. Absent outside a workspace. */
  workspaceSlug?: string;
  /** `beside` for the bottom of the rail, where the menu opens to the right. */
  placement?: 'below' | 'beside';
}) {
  const { data: session } = useSession();
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const root = useRef<HTMLDivElement>(null);

  const members = trpc.workspace.members.useQuery(
    { workspaceId },
    { enabled: Boolean(workspaceId) },
  );
  const me = members.data?.members.find((member) => member.userId === session?.user?.id);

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

  const refresh = () => {
    void utils.workspace.members.invalidate();
  };

  const setStatus = trpc.workspace.setStatus.useMutation({ onSuccess: refresh });
  const setDnd = trpc.workspace.setDoNotDisturb.useMutation({ onSuccess: refresh });

  const paused = me?.dndUntil ? new Date(me.dndUntil) > new Date() : false;
  const name = session?.user?.name ?? session?.user?.email ?? 'You';

  function apply(emoji: string | null, text: string | null, minutes: number | null) {
    if (!workspaceId) return;
    setStatus.mutate({
      workspaceId,
      emoji,
      text,
      expiresAt: minutes === null ? null : new Date(Date.now() + minutes * 60_000),
    });
  }

  return (
    <div className="relative" ref={root}>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="You"
        className={cn(
          'flex items-center gap-1.5 rounded-md transition-colors duration-fast ease-out',
          placement === 'beside' ? 'p-0.5' : 'h-7 pr-1.5 pl-1',
          open ? 'bg-chrome-active' : 'hover:bg-chrome-hover',
        )}
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <span className="relative flex">
          <Avatar
            id={session?.user?.id}
            image={session?.user?.image}
            name={name}
            size={placement === 'beside' ? 'lg' : 'sm'}
          />
          {/*
            The dot is the whole point of putting the status here. Somebody with
            notifications paused looks identical to somebody who is ignoring
            you, and only one of those is worth being annoyed about.
          */}
          <span
            className={cn(
              'absolute right-[-3px] bottom-[-3px] size-3 rounded-full border-2 border-rail',
              paused ? 'bg-warning' : 'bg-presence',
            )}
          />
        </span>
        {me?.statusEmoji && placement === 'below' ? (
          <span aria-hidden="true" className="text-[13px] leading-none">
            {me.statusEmoji}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          aria-label="You"
          ref={panel}
          // biome-ignore lint/a11y/useSemanticElements: a non-modal popover positioned by hand; the <dialog> element brings its own positioning and styles.
          role="dialog"
          className={cn(
            'absolute z-50 w-[286px] overflow-hidden rounded-xl',
            placement === 'beside'
              ? 'bottom-0 left-[calc(100%+10px)]'
              : 'top-[calc(100%+6px)] right-0',
            'border border-border-subtle bg-surface shadow-lg',
          )}
        >
          <div className="border-border-subtle border-b px-3 py-2.5">
            <p className="truncate font-semibold text-primary text-sm">{name}</p>
            {me?.statusText ? (
              <p className="mt-0.5 truncate text-secondary text-xs">
                {me.statusEmoji} {me.statusText}
              </p>
            ) : (
              <p className="mt-0.5 text-tertiary text-xs">No status set</p>
            )}
          </div>

          <MenuSection label="Status">
            <div className="flex flex-col gap-0.5">
              {PRESETS.map((preset) => (
                <button
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                  key={preset.text}
                  onClick={() => apply(preset.emoji, preset.text, preset.minutes)}
                  type="button"
                >
                  <span aria-hidden="true" className="text-sm leading-none">
                    {preset.emoji}
                  </span>
                  <span className="flex-1 truncate">{preset.text}</span>
                  {preset.minutes ? (
                    <span className="text-2xs text-tertiary">{humanMinutes(preset.minutes)}</span>
                  ) : null}
                </button>
              ))}
            </div>

            <form
              className="mt-1.5 flex gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                const text = custom.trim();
                if (!text) return;
                apply('💬', text, null);
                setCustom('');
              }}
            >
              <input
                aria-label="A status of your own"
                className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-xs placeholder:text-disabled"
                maxLength={120}
                onChange={(event) => setCustom(event.target.value)}
                placeholder="Something else…"
                value={custom}
              />
              <button
                className="rounded-md bg-accent px-2 font-medium text-2xs text-on-accent disabled:opacity-50"
                disabled={custom.trim().length === 0 || setStatus.isPending}
                type="submit"
              >
                Set
              </button>
            </form>

            {me?.statusText ? (
              <button
                className="mt-1.5 w-full rounded-md px-2 py-1 text-left text-2xs text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-secondary"
                onClick={() => apply(null, null, null)}
                type="button"
              >
                Clear status
              </button>
            ) : null}
          </MenuSection>

          <MenuSection label="Notifications">
            {paused ? (
              <div className="flex items-center gap-2">
                <span className="flex-1 text-secondary text-xs">
                  Paused until {timeOfDay(me?.dndUntil)}
                </span>
                <button
                  className="rounded-md border border-border-subtle px-2 py-1 font-medium text-2xs text-secondary transition-colors duration-fast ease-out hover:text-primary"
                  onClick={() => workspaceId && setDnd.mutate({ workspaceId, until: null })}
                  type="button"
                >
                  Resume
                </button>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-1">
                  {PAUSES.map((pause) => (
                    <button
                      className="rounded-md border border-border-subtle px-2 py-1 text-2xs text-secondary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                      key={pause.label}
                      onClick={() =>
                        workspaceId &&
                        setDnd.mutate({
                          workspaceId,
                          until: new Date(Date.now() + pause.minutes * 60_000),
                        })
                      }
                      type="button"
                    >
                      {pause.label}
                    </button>
                  ))}
                </div>
                {/*
                  Said plainly, because the alternative assumption is the one
                  that stops people using it: pausing must not mean losing a
                  mention.
                */}
                <p className="mt-1.5 text-2xs text-tertiary">
                  Nothing is lost — mentions wait in your inbox.
                </p>
              </>
            )}
            <DesktopNotificationsToggle />
          </MenuSection>

          <div className="flex items-center justify-between border-border-subtle border-t px-3 py-2">
            <span className="text-2xs text-tertiary">Appearance</span>
            <ThemeToggle />
          </div>

          {/*
            Your account, and the way out. Both were missing entirely: there was
            no way to change your own name or picture, and no way to sign out of
            the product at all short of clearing cookies.
          */}
          <div className="flex flex-col gap-0.5 border-border-subtle border-t p-1.5">
            {workspaceSlug ? (
              <Link
                className="rounded-md px-2 py-1.5 text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                href={`/w/${workspaceSlug}/settings/profile`}
                onClick={() => setOpen(false)}
              >
                Your profile
              </Link>
            ) : null}
            <button
              className="flex items-center justify-between rounded-md px-2 py-1.5 text-left text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
              onClick={() => {
                setOpen(false);
                openShortcuts();
              }}
              type="button"
            >
              Keyboard shortcuts
              <kbd className="font-mono text-2xs text-tertiary">?</kbd>
            </button>
            <button
              className="rounded-md px-2 py-1.5 text-left text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-danger disabled:opacity-60"
              disabled={leaving}
              onClick={async () => {
                setLeaving(true);
                try {
                  await signOut();
                } finally {
                  // Replaced rather than pushed: the back button must not walk
                  // into a workspace this browser no longer has a session for.
                  router.replace('/sign-in');
                  router.refresh();
                }
              }}
              type="button"
            >
              {leaving ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function MenuSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="border-border-subtle border-b px-3 py-2.5">
      <p className="mb-1.5 label-caps">{label}</p>
      {children}
    </section>
  );
}

function humanMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return `${hours}h`;
}

function timeOfDay(value: Date | string | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
