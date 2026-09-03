'use client';

import { EmptyState } from '@/components/EmptyState';
import { PresenceBar } from '@/components/PresenceBar';
import { usePresence, useRealtime, useTopic } from '@/components/RealtimeProvider';
import { Skeleton } from '@/components/Skeleton';
import { Composer } from '@/components/chat/Composer';
import { MessageList } from '@/components/chat/MessageList';
import { Button } from '@/components/ui/Button';
import { useSession } from '@/lib/auth-client';
import { trpc } from '@/lib/trpc';
import { topics } from '@sprintwire/realtime';
import { cn } from '@sprintwire/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * One channel.
 *
 * The timeline is a query and the socket only ever says "something changed" —
 * it never carries a message body. That is the same discipline the board uses:
 * an event travels to a tab whose access may have changed a moment ago, so the
 * content comes back through a procedure where visibility is checked again.
 *
 * Typing is a `signal`, not a row. It is true for three seconds and worthless
 * afterwards, and writing it to Postgres would put the highest-frequency,
 * lowest-value write in the product on the same path as the messages.
 */
export function ChannelView({
  workspaceSlug,
  channelId,
}: {
  workspaceSlug: string;
  channelId: string;
}) {
  const { data: session } = useSession();
  const utils = trpc.useUtils();
  const { client } = useRealtime();

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  const channel = trpc.channel.byId.useQuery({ workspaceId, id: channelId }, { enabled: ready });
  const listInput = useMemo(() => ({ workspaceId, channelId }), [workspaceId, channelId]);
  const messages = trpc.message.list.useQuery(listInput, { enabled: ready });

  const [typists, setTypists] = useState<string[]>([]);

  useTopic(workspaceId ? topics.channel(workspaceId, channelId) : undefined, () => {
    void utils.message.list.invalidate(listInput);
  });

  // Typing arrives on the same topic as the events but through a different
  // frame, so it never invalidates a query — a keystroke somewhere else must
  // not cost a refetch here.
  useEffect(() => {
    if (!client || !workspaceId) return;
    const topic = topics.channel(workspaceId, channelId);

    const expiries = new Map<string, number>();
    const stop = client.onSignal((signal) => {
      if (signal.topic !== topic || signal.kind !== 'typing') return;
      if (signal.userId === session?.user?.id) return;

      expiries.set(signal.userId, Date.now() + 4000);
      setTypists([...expiries.keys()]);
    });

    const sweep = setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const [userId, expiry] of expiries) {
        if (expiry <= now) {
          expiries.delete(userId);
          changed = true;
        }
      }
      if (changed) setTypists([...expiries.keys()]);
    }, 1000);

    return () => {
      stop();
      clearInterval(sweep);
      setTypists([]);
    };
  }, [client, workspaceId, channelId, session?.user?.id]);

  const present = usePresence(
    workspaceId,
    useMemo(() => ({ surface: 'channel', id: channelId }), [channelId]),
  );

  const send = trpc.message.send.useMutation({
    async onSuccess() {
      await utils.message.list.invalidate(listInput);
      markRead.mutate({ workspaceId, channelId });
    },
  });

  const join = trpc.channel.join.useMutation({
    async onSuccess() {
      await utils.channel.byId.invalidate({ workspaceId, id: channelId });
    },
  });

  const markRead = trpc.message.markRead.useMutation();

  // Only offered when there is somewhere to file a task. A "turn into task"
  // action that opens an empty picker teaches people the feature is broken.
  const projects = trpc.project.list.useQuery({ workspaceId }, { enabled: ready });
  const [converting, setConverting] = useState<string | null>(null);

  const convert = trpc.message.convertToWorkItem.useMutation({
    async onSuccess() {
      setConverting(null);
      await utils.message.list.invalidate(listInput);
    },
  });

  // Arriving in a channel is reading it. Sent once per channel per mount
  // rather than on every render or every message, which would be a write per
  // keystroke of someone else's typing.
  const marked = useRef<string>('');
  useEffect(() => {
    if (!ready || !channel.data?.membership || marked.current === channelId) return;
    marked.current = channelId;
    markRead.mutate({ workspaceId, channelId });
  }, [ready, channelId, channel.data?.membership, workspaceId, markRead.mutate]);

  const lastTyped = useRef(0);
  const onTyping = useCallback(() => {
    if (!client || !workspaceId) return;
    // Throttled: the signal is worth sending a few times a sentence, not on
    // every character.
    const now = Date.now();
    if (now - lastTyped.current < 2000) return;
    lastTyped.current = now;
    client.signal(topics.channel(workspaceId, channelId), 'typing');
  }, [client, workspaceId, channelId]);

  if (workspace.isLoading || channel.isLoading) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  if (channel.error) {
    return (
      <div className="p-6">
        <EmptyState
          title="Channel not found"
          description="It may have been archived, or it may be private and you are not in it."
        />
      </div>
    );
  }

  const isMember = Boolean(channel.data?.membership);
  const name = channel.data?.name ?? 'channel';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-border-subtle border-b px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="font-mono text-sm text-tertiary">
            #
          </span>
          <h1 className="truncate font-medium text-primary text-sm">{name}</h1>
          {channel.data?.topic ? (
            <span className="hidden truncate text-tertiary text-xs sm:block">
              {channel.data.topic}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-3">
          <PresenceBar users={present} />
          {!isMember ? (
            <Button
              size="sm"
              loading={join.isPending}
              onClick={() => join.mutate({ workspaceId, id: channelId })}
            >
              Join
            </Button>
          ) : null}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {messages.isLoading ? (
          <div className="flex flex-col gap-3 p-4">
            <Skeleton className="h-10 w-2/3" />
            <Skeleton className="h-10 w-1/2" />
          </div>
        ) : (
          <MessageList
            messages={messages.data?.messages ?? []}
            links={messages.data?.links ?? []}
            workspaceSlug={workspaceSlug}
            lastReadAt={channel.data?.membership?.lastReadAt ?? null}
            {...(session?.user?.id ? { currentUserId: session.user.id } : {})}
            {...(isMember && (projects.data?.projects.length ?? 0) > 0
              ? { onConvert: setConverting }
              : {})}
          />
        )}
      </div>

      {converting ? (
        <ConvertBar
          projects={projects.data?.projects ?? []}
          pending={convert.isPending}
          error={convert.error?.message ?? null}
          onCancel={() => setConverting(null)}
          onPick={(projectId) => convert.mutate({ workspaceId, messageId: converting, projectId })}
        />
      ) : null}

      <TypingLine count={typists.length} />

      <Composer
        channelName={name}
        disabled={!isMember}
        onTyping={onTyping}
        onSend={async (body) => {
          await send.mutateAsync({ workspaceId, channelId, body });
        }}
      />
    </div>
  );
}

/**
 * Choosing where a task goes, without leaving the conversation.
 *
 * A bar rather than a dialog. The exit criterion for this whole phase is that a
 * discussion produces tasks *without leaving the channel*, and a modal is a
 * small way of leaving it: it covers the messages the decision is being made
 * from.
 */
function ConvertBar({
  projects,
  pending,
  error,
  onCancel,
  onPick,
}: {
  projects: { id: string; name: string; key: string }[];
  pending: boolean;
  error: string | null;
  onCancel: () => void;
  onPick: (projectId: string) => void;
}) {
  return (
    <div className="shrink-0 border-border-subtle border-t bg-sunken px-4 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-secondary text-xs">File this in</span>
        {projects.map((project) => (
          <button
            key={project.id}
            type="button"
            disabled={pending}
            onClick={() => onPick(project.id)}
            className={cn(
              'flex items-center gap-1.5 rounded-md border border-border-default bg-surface px-2 py-1',
              'text-xs transition-colors duration-fast ease-out hover:bg-hover',
              'disabled:cursor-not-allowed disabled:opacity-60',
            )}
          >
            <span className="font-mono text-2xs text-tertiary">{project.key}</span>
            <span className="text-primary">{project.name}</span>
          </button>
        ))}
        <button
          type="button"
          onClick={onCancel}
          className="ml-auto text-tertiary text-xs transition-colors duration-fast ease-out hover:text-secondary"
        >
          Cancel
        </button>
      </div>
      {error ? (
        <p className="mt-1 text-danger text-xs" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Holds its height whether or not anyone is typing.
 *
 * A line that appears and disappears would push the whole conversation up and
 * down by its own height every few seconds, which is worse than the indicator
 * is useful.
 */
function TypingLine({ count }: { count: number }) {
  return (
    <p
      aria-live="polite"
      className="h-4 shrink-0 px-4 text-2xs text-tertiary transition-opacity duration-fast ease-out"
      style={{ opacity: count > 0 ? 1 : 0 }}
    >
      {count === 1 ? 'Someone is typing…' : count > 1 ? `${count} people are typing…` : ' '}
    </p>
  );
}
