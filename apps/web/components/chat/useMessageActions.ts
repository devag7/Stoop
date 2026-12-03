'use client';

import type { useMessageHistory } from '@/components/chat/useMessageHistory';
import { useToast } from '@/components/ui/Toast';
import { copyText } from '@/lib/chat/clipboard';
import { failureReason } from '@/lib/chat/failure';
import { describeReminder } from '@/lib/reminders';
import { trpc } from '@/lib/trpc';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * What can be done to one message, and arriving at one by link.
 *
 * Save, remind, mark unread and copy link live together because they share one
 * job — the caller's own relationship to a message — and because a permalink is
 * the other half of "copy link": `?m=<id>` scrolls to the message, walking
 * history back to it if it is older than the first page, and marks it briefly.
 */
export function useMessageActions({
  workspaceId,
  workspaceSlug,
  channelId,
  messages,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  channelId: string;
  messages: ReturnType<typeof useMessageHistory>;
}) {
  const utils = trpc.useUtils();
  const toast = useToast();
  const router = useRouter();

  // Saving is the caller's own list, so nothing about the channel changes and
  // there is nothing here to refetch.
  const saveMutation = trpc.saved.add.useMutation({
    onSuccess: () => {
      void utils.saved.list.invalidate();
    },
    onError: (error) => toast(`Couldn’t save the message. ${failureReason(error)}`),
  });

  const markUnreadMutation = trpc.message.markUnread.useMutation({
    onSuccess: () => {
      // The unread line and the sidebar both read the caller's membership row.
      void utils.channel.byId.invalidate({ workspaceId, id: channelId });
      void utils.channel.list.invalidate();
      toast('Marked unread');
    },
    onError: (error) => toast(`Couldn’t mark it unread. ${failureReason(error)}`),
  });

  // Saving changes nothing on screen, so it says so; without it people
  // pressed Save twice to be sure.
  const save = (messageId: string) => {
    if (!workspaceId) return;
    saveMutation.mutate(
      { workspaceId, messageId },
      {
        onSuccess: () =>
          toast('Saved for later', {
            action: { label: 'View', onClick: () => router.push(`/w/${workspaceSlug}/saved`) },
          }),
      },
    );
  };

  // "Remind me" is a reminder on a saved message, so it shows up in Saved too.
  const remind = (messageId: string, at: Date) => {
    if (!workspaceId) return;
    saveMutation.mutate(
      { workspaceId, messageId, remindAt: at },
      {
        onSuccess: () =>
          toast(`We’ll remind you about this message ${describeReminder(at, new Date())}`),
      },
    );
  };

  const markUnread = (messageId: string) => {
    if (workspaceId) markUnreadMutation.mutate({ workspaceId, channelId, messageId });
  };

  const copyLink = useCallback(
    async (messageId: string) => {
      // The path as it is, minus whatever was open beside it: a link to a message
      // should land on the message, not on a thread somebody else had open.
      const url = new URL(window.location.pathname, window.location.origin);
      url.searchParams.set('m', messageId);
      toast(
        (await copyText(url.toString()))
          ? 'Link copied'
          : 'Could not copy — copy the address from the bar instead',
      );
    },
    [toast],
  );

  // A link to a message (`?m=`) scrolls to it and marks it for a moment.
  const linkedMessage = useSearchParams()?.get('m') ?? null;
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const jumped = useRef('');
  const firstLoaded = Boolean(messages.data);
  const { reveal } = messages;
  useEffect(() => {
    if (!linkedMessage || !firstLoaded) return;
    const key = `${channelId}:${linkedMessage}`;
    if (jumped.current === key) return;
    jumped.current = key;
    void reveal(linkedMessage).then((found) => {
      if (found) setHighlightId(linkedMessage);
      else toast('That message is no longer here');
    });
  }, [linkedMessage, firstLoaded, channelId, reveal, toast]);

  useEffect(() => {
    if (!highlightId) return;
    document
      .querySelector(`[data-message-id="${highlightId}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const clear = setTimeout(() => setHighlightId(null), 2600);
    return () => clearTimeout(clear);
  }, [highlightId]);

  return { save, remind, markUnread, copyLink, highlightId };
}
