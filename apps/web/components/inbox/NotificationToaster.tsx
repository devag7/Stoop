'use client';

import { useTopic } from '@/components/realtime/RealtimeProvider';
import { Avatar } from '@/components/ui/Avatar';
import { useSession } from '@/lib/auth-client';
import { withGlyphs } from '@/lib/chat/emoji';
import { LEAVE, MOVE, SPRING } from '@/lib/motion';
import { trpc } from '@/lib/trpc';
import { topics } from '@stoop/realtime';
import { cn } from '@stoop/ui';
import { AnimatePresence, m } from 'motion/react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

/**
 * Telling somebody something arrived, wherever they are in the app.
 *
 * The inbox page used to be the only thing listening on a person's own stream,
 * so the badge went stale on every other page and nothing announced a new
 * notification at all — somebody could be mentioned and find out when
 * they next happened to open the inbox. This listens from the shell, on every
 * page:
 *
 * - the unread badge and the inbox list refresh at once;
 * - a toast names who did what, and opens it on a click;
 * - with the tab in the background, a desktop notification does the same — but
 *   only after the person has turned desktop alerts on, which is also the only
 *   moment the browser's permission prompt is shown.
 *
 * Do-not-disturb needs no handling here: the server does not send the event to
 * somebody who is paused, and the notification waits in the inbox.
 */

const PREFERENCE_KEY = 'stoop.desktopNotifications';
const VISIBLE_FOR_MS = 7000;

interface Toast {
  id: string;
  title: string;
  body: string | null;
  url: string | null;
  actorId: string | null;
  actorName: string | null;
  actorImage: string | null;
}

function desktopAlertsWanted(): boolean {
  try {
    return localStorage.getItem(PREFERENCE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function NotificationToaster({
  workspaceId,
  workspaceSlug,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
}) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const { data: session } = useSession();
  const userId = session?.user?.id;

  const [toasts, setToasts] = useState<Toast[]>([]);
  const shown = useRef(new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
    };
  }, []);

  const markRead = trpc.inbox.markRead.useMutation({
    onSettled: () => {
      void utils.inbox.unreadCount.invalidate();
      void utils.inbox.list.invalidate();
    },
  });

  function dismiss(id: string) {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
  }

  function open(toast: Toast) {
    dismiss(toast.id);
    if (workspaceId) markRead.mutate({ workspaceId, id: toast.id });
    if (toast.url) router.push(`/w/${workspaceSlug}${toast.url}`);
  }

  useTopic(workspaceId && userId ? topics.user(workspaceId, userId) : undefined, (event) => {
    if (event.type !== 'notification.created' || !workspaceId) return;

    void (async () => {
      // Cancel, then refresh: a fetch already in flight left before this
      // notification existed, and joining it would leave the badge a step behind.
      await Promise.all([utils.inbox.unreadCount.cancel(), utils.inbox.list.cancel()]);
      void utils.inbox.unreadCount.invalidate();
      void utils.inbox.list.invalidate();

      // The event is deliberately thin; what to show is read back through the
      // procedure, where the caller's access is checked again.
      const latest = await utils.inbox.list.fetch({ workspaceId, unreadOnly: true, limit: 1 });
      const note = latest.notifications[0];
      if (!note || shown.current.has(note.id)) return;
      shown.current.add(note.id);

      const toast: Toast = {
        id: note.id,
        title: note.title,
        // A reaction's body is its `:shortcode:`; people read the emoji.
        body: note.body ? withGlyphs(note.body) : null,
        url: note.url,
        actorId: note.actorId,
        actorName: note.actorName,
        actorImage: note.actorImage,
      };

      if (
        typeof document !== 'undefined' &&
        document.hidden &&
        desktopAlertsWanted() &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        const alert = new Notification(
          toast.actorName ? `${toast.actorName} — ${toast.title}` : toast.title,
          { body: toast.body ?? undefined, tag: toast.id },
        );
        alert.onclick = () => {
          window.focus();
          open(toast);
          alert.close();
        };
        return;
      }

      setToasts((current) => [toast, ...current].slice(0, 3));
      timers.current.set(
        toast.id,
        setTimeout(() => dismiss(toast.id), VISIBLE_FOR_MS),
      );
    })();
  });

  // Always mounted, so the live region exists before the first card lands.
  // Cards rise in on the spring, the stack slides down to make room, and a
  // dismissed card fades out.
  return (
    <section
      aria-label="New notifications"
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-4 z-600 flex w-[340px] max-w-[calc(100vw-2rem)] flex-col gap-2 max-md:inset-x-3 max-md:top-[calc(3rem+env(safe-area-inset-top))] max-md:bottom-auto max-md:w-auto max-md:max-w-none"
    >
      <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <m.div
            animate={{ opacity: 1, y: 0, transition: SPRING }}
            className={cn(
              'pointer-events-auto flex items-start gap-3 rounded-lg border border-border-subtle',
              'bg-surface-raised p-3 shadow-lg',
            )}
            exit={{ opacity: 0, transition: LEAVE }}
            initial={{ opacity: 0, y: 8 }}
            key={toast.id}
            layout="position"
            transition={MOVE}
          >
            <button
              className="flex min-w-0 flex-1 items-start gap-3 text-left"
              onClick={() => open(toast)}
              type="button"
            >
              <Avatar
                id={toast.actorId}
                image={toast.actorImage}
                name={toast.actorName ?? 'Stoop'}
                size="lg"
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-bold text-primary text-sm">
                  {toast.actorName ?? 'Stoop'}
                </span>
                <span className="truncate text-secondary text-xs">{toast.title}</span>
                {toast.body ? (
                  <span className="line-clamp-2 text-primary text-sm">{toast.body}</span>
                ) : null}
              </span>
            </button>
            <button
              aria-label="Dismiss notification"
              className="rounded px-1 text-tertiary transition-colors duration-fast ease-out hover:text-primary"
              onClick={() => dismiss(toast.id)}
              type="button"
            >
              ×
            </button>
          </m.div>
        ))}
      </AnimatePresence>
    </section>
  );
}

/**
 * Desktop alerts, on or off.
 *
 * The browser's permission prompt is shown only from this button — never on
 * page load, where a prompt nobody asked for is the fastest way to a
 * permanent "Block".
 */
export function DesktopNotificationsToggle() {
  const [state, setState] = useState<'unsupported' | 'blocked' | 'off' | 'on'>('off');

  useEffect(() => {
    if (!('Notification' in window)) return setState('unsupported');
    if (Notification.permission === 'denied') return setState('blocked');
    setState(desktopAlertsWanted() && Notification.permission === 'granted' ? 'on' : 'off');
  }, []);

  function remember(value: 'on' | 'off') {
    try {
      localStorage.setItem(PREFERENCE_KEY, value);
    } catch {
      // Private browsing: the choice lasts until the tab closes.
    }
  }

  async function turnOn() {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      remember('on');
      setState('on');
    } else {
      setState(permission === 'denied' ? 'blocked' : 'off');
    }
  }

  return (
    <div className="mt-2 flex items-center gap-2 border-border-subtle border-t pt-2">
      <span className="flex-1 text-secondary text-xs">
        Desktop alerts
        <span className="block text-2xs text-tertiary">
          {state === 'on'
            ? 'On while this tab is in the background.'
            : state === 'blocked'
              ? 'Blocked — allow notifications for this site in your browser.'
              : state === 'unsupported'
                ? 'This browser does not support them.'
                : 'Off.'}
        </span>
      </span>
      {state === 'on' ? (
        <button
          className="rounded-md border border-border-subtle px-2 py-1 font-medium text-2xs text-secondary transition-colors duration-fast ease-out hover:text-primary"
          onClick={() => {
            remember('off');
            setState('off');
          }}
          type="button"
        >
          Turn off
        </button>
      ) : state === 'off' ? (
        <button
          className="rounded-md border border-border-subtle px-2 py-1 font-medium text-2xs text-secondary transition-colors duration-fast ease-out hover:text-primary"
          onClick={() => void turnOn()}
          type="button"
        >
          Turn on
        </button>
      ) : null}
    </div>
  );
}
