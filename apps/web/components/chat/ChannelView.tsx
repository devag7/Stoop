'use client';

import { BookmarkBar } from '@/components/chat/BookmarkBar';
import { ChannelDetails } from '@/components/chat/ChannelDetails';
import { ChannelMenu } from '@/components/chat/ChannelMenu';
import { Composer, type PendingMessage } from '@/components/chat/Composer';
import { LoadOlder } from '@/components/chat/LoadOlder';
import type { MentionCandidate } from '@/components/chat/MentionPicker';
import { type ChatMessage, MessageList } from '@/components/chat/MessageList';
import { useChannelCommands } from '@/components/chat/useChannelCommands';
import { useMessageActions } from '@/components/chat/useMessageActions';
import { useHistoryAnchor, useMessageHistory } from '@/components/chat/useMessageHistory';
import { HuddleDock } from '@/components/huddle/HuddleDock';
import { HuddleButton } from '@/components/huddle/HuddlePanel';
import { useHuddle } from '@/components/huddle/useHuddle';
import { PresenceBar } from '@/components/realtime/PresenceBar';
import { usePresence, useRealtime, useTopic } from '@/components/realtime/RealtimeProvider';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { ChannelSkeleton, Skeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/components/ui/Toast';
import { useSession } from '@/lib/auth-client';
import { coversPage, useBackToClose } from '@/lib/back-to-close';
import { failureReason } from '@/lib/chat/failure';
import { ENTER, PANEL } from '@/lib/motion';
import { describeReminder } from '@/lib/reminders';
import { trpc } from '@/lib/trpc';
import { useSwipe } from '@/lib/use-swipe';
import { ChatCircleText, Hash, LockSimple, PushPin, UserPlus, X } from '@phosphor-icons/react';
import { topics } from '@stoop/realtime';
import { cn } from '@stoop/ui';
import { AnimatePresence, m } from 'motion/react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/**
 * One channel.
 *
 * The timeline is a query and the socket only ever says "something changed" —
 * it never carries a message body. An event travels to a tab whose access may have changed a moment ago, so the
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
  const messages = useMessageHistory(listInput, ready);
  const toast = useToast();
  const router = useRouter();
  const actions = useMessageActions({ workspaceId, workspaceSlug, channelId, messages });

  const [typists, setTypists] = useState<string[]>([]);
  // Sent from this page and not stored yet: shown as "Sending…" at the end.
  const [pending, setPending] = useState<PendingMessage[]>([]);

  /**
   * One huddle per channel, held here.
   *
   * The header button and the panel under it are two places on screen and one
   * piece of state — a microphone, a mesh and whatever went wrong. Calling the
   * hook in each of them makes two of everything, which is how a Start button
   * ends up silently doing nothing while the error sits in a copy nothing
   * renders.
   */
  const huddle = useHuddle(workspaceId, channelId);

  // Every message list in the workspace, not just this channel's: an open
  // thread is listed by its root message, so a channel-only key left a thread
  // panel unchanged by a live reply or reaction until something else refetched
  // it (found on the live site, Dec 2). Lists not on screen are only marked
  // stale; nothing extra is fetched for them.
  const readChannel = () => {
    void utils.message.list.invalidate({ workspaceId });
    void messages.reload();
  };
  useTopic(
    workspaceId ? topics.channel(workspaceId, channelId) : undefined,
    readChannel,
    readChannel,
  );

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

  // Every action below says when it fails. They used to fail silently: a
  // menu closed and nothing changed, which reads as "it worked" (Dec 3).
  const failed = (what: string) => (error: unknown) =>
    toast(`Couldn’t ${what}. ${failureReason(error)}`);

  const join = trpc.channel.join.useMutation({
    async onSuccess() {
      await utils.channel.byId.invalidate({ workspaceId, id: channelId });
    },
    onError: failed('join the channel'),
  });

  const refreshMessages = () => {
    // The whole workspace's lists, so an open thread (keyed by its root, not
    // by the channel) shows an edit or a deletion made from it.
    void utils.message.list.invalidate({ workspaceId });
    void messages.reload();
  };

  const setPinned = trpc.message.setPinned.useMutation({
    onSuccess: refreshMessages,
    onError: (error, input) =>
      failed(input.pinned ? 'pin the message' : 'unpin the message')(error),
  });

  const editMessage = trpc.message.edit.useMutation({
    onSuccess: refreshMessages,
    onError: failed('save your edit'),
  });
  const removeMessage = trpc.message.remove.useMutation({
    onSuccess: refreshMessages,
    onError: failed('delete the message'),
  });
  // Deleting cannot be undone, so it asks first.
  const [deleting, setDeleting] = useState<string | null>(null);

  const markRead = trpc.message.markRead.useMutation({
    // The sidebar reads unread state off `channel.list`. Without this the row
    // stays bold and the badge stays up while you are reading the channel,
    // which reads as the mark-read having failed.
    onSuccess: () => {
      void utils.channel.list.invalidate();
    },
  });

  const createUpload = trpc.attachment.createUpload.useMutation();
  const confirmUpload = trpc.attachment.confirm.useMutation();

  /**
   * Links for the files this page is showing.
   *
   * The timeline read deliberately returns no URLs — signing every file on
   * every poll would be a signature per file for links most people never click.
   * But a picture nobody can see is a file name, so the ids actually on screen
   * are signed in one call, and the map is handed to the list.
   */
  const fileIds = useMemo(
    () => (messages.data?.attachments ?? []).map((file) => file.id).slice(0, 50),
    [messages.data],
  );
  const signed = trpc.attachment.signed.useQuery(
    { workspaceId, ids: fileIds },
    { enabled: ready && fileIds.length > 0, retry: false },
  );
  const fileUrls = useMemo(
    () => new Map((signed.data?.urls ?? []).map((row) => [row.id, row.url])),
    [signed.data],
  );

  const refreshFiles = async () => {
    await utils.message.list.invalidate(listInput);
    await utils.attachment.signed.invalidate();
  };
  const renameFile = trpc.attachment.rename.useMutation({ onSuccess: refreshFiles });
  const removeFile = trpc.attachment.remove.useMutation({ onSuccess: refreshFiles });

  /**
   * Files go up after the message exists, because an attachment hangs off a
   * message id and there is none until it is written.
   *
   * The bytes go straight to storage with a signed URL — they never pass
   * through the API, which is what keeps a 50MB video off the same event loop
   * as every message read.
   */
  const uploadAll = useCallback(
    async (messageId: string, files: File[]) => {
      for (const file of files) {
        const upload = await createUpload.mutateAsync({
          workspaceId,
          entityType: 'message',
          entityId: messageId,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
        });

        const response = await fetch(upload.url, {
          method: 'PUT',
          body: file,
          headers: { 'content-type': file.type || 'application/octet-stream' },
        });
        if (!response.ok) throw new Error(`upload failed with ${response.status}`);

        await confirmUpload.mutateAsync({
          workspaceId,
          entityType: 'message',
          entityId: messageId,
          key: upload.key,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
        });
      }
    },
    [workspaceId, createUpload.mutateAsync, confirmUpload.mutateAsync],
  );

  const react = trpc.message.react.useMutation({
    async onSuccess() {
      // Channel and thread alike: a reply's reaction lives in the thread's list.
      await utils.message.list.invalidate({ workspaceId });
    },
    onError: failed('react'),
  });

  // The reply thread, open beside the timeline rather than over it. A thread in
  // a dialog hides the conversation it belongs to, which is the context the
  // reply is being written against.
  const [threadRoot, setThreadRoot] = useState<string | null>(null);
  const [view, setView] = useState<'messages' | 'pins'>('messages');
  // A notification about a reply links here with `?thread=`, so the reply is
  // what opens rather than the top of the channel.
  const requestedThread = useSearchParams()?.get('thread') ?? null;
  useEffect(() => {
    if (requestedThread) setThreadRoot(requestedThread);
  }, [requestedThread]);
  // Where the thread covers the channel, the phone's Back closes it instead
  // of leaving the channel. Beside the channel on a wide screen, Back keeps
  // its usual meaning.
  const threadLinkClick = useBackToClose(
    threadRoot !== null,
    () => setThreadRoot(null),
    coversPage(),
  );

  // What `@` offers: the people in the workspace and its teams.
  const [mentionQuery, setMentionQuery] = useState('');
  const people = trpc.workspace.members.useQuery({ workspaceId }, { enabled: ready });
  // Teams are the workspace's user groups. Small and stable, so the whole list
  // is fetched once and filtered here rather than searched per keystroke.
  const teams = trpc.team.list.useQuery({ workspaceId }, { enabled: ready });

  /**
   * userId → name, for anything that has an id and needs a person.
   *
   * The huddle roster carries connection ids and user ids and nothing else —
   * the gateway knows who connected, not what they are called — so the name has
   * to be joined in here, where the member list already is.
   */
  const memberNames = useMemo(
    () => new Map((people.data?.members ?? []).map((member) => [member.userId, member.name])),
    [people.data],
  );

  const mentionCandidates: MentionCandidate[] = useMemo(() => {
    const needle = mentionQuery.trim().toLowerCase();

    const users = (people.data?.members ?? [])
      .filter((member) => !needle || member.name.toLowerCase().includes(needle))
      .slice(0, 5)
      .map((member) => ({
        type: 'user' as const,
        id: member.userId,
        label: member.name,
        detail: member.email,
      }));

    const groups = (teams.data?.teams ?? [])
      .filter((team) => !needle || team.name.toLowerCase().includes(needle))
      .slice(0, 3)
      .map((team) => ({
        type: 'team' as const,
        id: team.id,
        label: team.name,
        detail: `${team.memberCount} ${team.memberCount === 1 ? 'person' : 'people'}`,
      }));

    // People first, then teams. Naming one person is the common case by a
    // wide margin, and a team pushed above them costs a keystroke every time.
    return [...users, ...groups];
  }, [people.data, teams.data, mentionQuery]);

  // Up arrow in an empty composer opens the caller's own latest message for editing.
  const [editRequest, setEditRequest] = useState<{ id: string; tick: number } | null>(null);
  const editLast = () => {
    // Newest first, so the first of the caller's own is the last they wrote.
    const mine = messages.data?.messages.find((message) => message.authorId === session?.user?.id);
    if (mine) setEditRequest({ id: mine.id, tick: Date.now() });
  };

  const schedule = trpc.scheduledMessage.create.useMutation({
    onSuccess: () => {
      void utils.scheduledMessage.list.invalidate();
    },
  });

  const { scroller, loadEarlier } = useHistoryAnchor(messages);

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

  // Everything below up to the early returns is derived from the two queries and calls hooks,
  // so it has to run on every render — a hook after a `return` changes the hook order the
  // moment the loading state ends.
  const isMember = Boolean(channel.data?.membership);
  // A DM carries no name — the constraint allows the null precisely for these —
  // so it is named after whoever else is in it.
  const isDirect = channel.data?.type === 'dm' || channel.data?.type === 'group_dm';
  /**
   * `channel:manage`, mirrored for the interface only.
   *
   * Admin and owner hold it workspace-wide; a channel's own owner holds it for
   * their channel. Computed once because the header menu and every message's
   * pin control have to agree — two copies of this is one that gets updated.
   * The API is still what decides; this only avoids offering a refusal.
   */
  const canManageChannel =
    channel.data?.membership?.role === 'owner' ||
    workspace.data?.role === 'admin' ||
    workspace.data?.role === 'owner';
  const name =
    channel.data?.name ??
    (channel.data?.participants ?? []).map((person) => person.name).join(', ') ??
    'channel';

  const { commands, runCommand } = useChannelCommands({
    workspaceId,
    workspaceSlug,
    channelId,
    name,
    isDirect,
    isMember,
    canManageChannel,
    muted: Boolean(channel.data?.membership?.isMuted),
  });

  if (workspace.isLoading || channel.isLoading) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  // Not there, or not yours, is "not found"; anything else is a failed
  // request, and gets a way to try again.
  if (channel.error && channel.error.data?.code !== 'NOT_FOUND') {
    return (
      <div className="p-6">
        <LoadFailed
          error={channel.error}
          onRetry={() => void channel.refetch()}
          what="this conversation"
        />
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

  const rootMessage = threadRoot
    ? messages.data?.messages.find((message) => message.id === threadRoot)
    : undefined;

  return (
    <div className="flex h-full min-h-0">
      {/*
        A channel switch fades only the conversation in (120 ms): the sidebar
        and rail never move, so the eye keeps its place. This view mounts once
        per channel, so the fade runs on the switch and nowhere else.
      */}
      <div className="flex min-h-0 min-w-0 flex-1 animate-fade flex-col">
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 px-5">
          <div className="flex min-w-0 items-center gap-2">
            {/* A person's face for a direct message; # or a lock for a channel. */}
            {isDirect ? (
              <Avatar
                id={channel.data?.participants?.[0]?.userId}
                name={name}
                presence={
                  present.some((person) =>
                    channel.data?.participants?.some((p) => p.userId === person.userId),
                  )
                    ? 'active'
                    : 'away'
                }
                size="sm"
              />
            ) : channel.data?.type === 'private' ? (
              <LockSimple aria-hidden="true" className="text-secondary" size={18} weight="bold" />
            ) : (
              <Hash aria-hidden="true" className="text-secondary" size={18} weight="bold" />
            )}
            <h1 className="truncate font-bold text-lg text-primary tracking-tight">{name}</h1>
            {channel.data?.topic && !threadRoot ? (
              <span className="hidden min-w-0 truncate border-border-default border-l pl-2.5 text-secondary text-sm lg:block">
                {channel.data.topic}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div className={cn('hidden', threadRoot ? '2xl:block' : 'lg:block')}>
              <PresenceBar names={memberNames} users={present} />
            </div>
            {channel.data ? (
              <ChannelDetails
                channelId={channelId}
                channelName={name}
                isDirect={isDirect}
                isMember={isMember}
                workspaceId={workspaceId}
                workspaceSlug={workspaceSlug}
              />
            ) : null}
            {channel.data && isMember ? <HuddleButton disabled={!ready} huddle={huddle} /> : null}
            {channel.data && !isDirect ? (
              <ChannelMenu
                // `channel:manage` belongs to admin and owner, and a channel's
                // own owner holds it for their channel. Mirrored here so the
                // menu does not offer a control the API will refuse — the API
                // is still what decides.
                canManage={canManageChannel}
                channel={channel.data}
                workspaceId={workspaceId}
              />
            ) : null}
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

        {/*
          The tab row: the conversation, its pins, and the channel's links. One
          line instead of a second bar of small type under the header.
        */}
        <nav
          aria-label="Channel views"
          className="flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-border-subtle border-b px-4"
        >
          <ViewTab
            active={view === 'messages'}
            icon={<ChatCircleText size={16} weight={view === 'messages' ? 'fill' : 'regular'} />}
            label="Messages"
            onClick={() => setView('messages')}
          />
          {!isDirect ? (
            <ViewTab
              active={view === 'pins'}
              icon={<PushPin size={16} weight={view === 'pins' ? 'fill' : 'regular'} />}
              label="Pins"
              onClick={() => setView('pins')}
            />
          ) : null}
          {!isDirect ? (
            <>
              <span aria-hidden="true" className="mx-1.5 h-4 w-px shrink-0 bg-border-default" />
              <BookmarkBar canEdit={isMember} channelId={channelId} workspaceId={workspaceId} />
            </>
          ) : null}
        </nav>

        {/*
          A window over the corner rather than a strip in the flow: a strip
          pushed the whole timeline down whenever somebody joined.
        */}
        {isMember ? (
          <HuddleDock
            channelName={name}
            huddle={huddle}
            meId={session?.user?.id}
            names={memberNames}
            ready={ready}
          />
        ) : null}

        {view === 'pins' ? (
          <PinnedView channelId={channelId} names={memberNames} workspaceId={workspaceId} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" ref={scroller}>
            {messages.hasOlder ? (
              <LoadOlder loading={messages.loadingOlder} onLoad={loadEarlier} />
            ) : null}
            {/*
              The channel's intro. Only when everything the conversation holds
              has loaded, so "the very beginning" is true. Not a heading — the
              header already names the channel.
            */}
            {!messages.isLoading &&
            channel.data &&
            (messages.data?.messages.length ?? 0) > 0 &&
            !messages.hasOlder ? (
              <div className="px-5 pt-8 pb-4">
                {isDirect ? (
                  <Avatar
                    className="mb-3"
                    id={channel.data.participants?.[0]?.userId}
                    name={name}
                    size="2xl"
                  />
                ) : (
                  <span className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-accent-subtle text-accent-subtle-text">
                    {channel.data.type === 'private' ? (
                      <LockSimple aria-hidden="true" size={28} weight="bold" />
                    ) : (
                      <Hash aria-hidden="true" size={28} weight="bold" />
                    )}
                  </span>
                )}
                <p className="font-bold text-2xl text-primary tracking-tight">
                  {isDirect ? name : `#${name}`}
                </p>
                <p className="mt-1.5 max-w-2xl text-md text-secondary">
                  {isDirect
                    ? `This is the beginning of your direct message history with ${name}.`
                    : (channel.data.description ??
                      channel.data.topic ??
                      `This is the very beginning of the #${name} channel.`)}
                </p>
                {!isDirect && isMember ? (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Link
                      className="flex h-8 items-center gap-1.5 rounded-lg border border-border-default px-3 font-semibold text-primary text-sm transition-colors duration-fast hover:bg-hover"
                      href={`/w/${workspaceSlug}/settings/people`}
                    >
                      <UserPlus aria-hidden="true" size={16} />
                      Add people
                    </Link>
                  </div>
                ) : null}
              </div>
            ) : null}
            {messages.isLoading ? (
              <ChannelSkeleton align="end" />
            ) : messages.isError && !messages.data ? (
              // A failed first load is not an empty channel (it looked like
              // one until Dec 3): say so, and offer the obvious next step.
              <div className="px-5 py-10" role="alert">
                <EmptyState
                  action={
                    <Button onClick={() => void messages.refetch()} variant="secondary">
                      Try again
                    </Button>
                  }
                  description={failureReason(messages.error)}
                  icon={<ChatCircleText size={24} />}
                  title="Couldn’t load messages"
                />
              </div>
            ) : (
              <MessageList
                pending={pending}
                messages={messages.data?.messages ?? []}
                reactions={messages.data?.reactions ?? []}
                attachments={messages.data?.attachments ?? []}
                threads={messages.data?.threads ?? []}
                fileUrls={fileUrls}
                onRemoveFile={(id) => workspaceId && removeFile.mutate({ workspaceId, id })}
                onRenameFile={(id, fileName) =>
                  workspaceId && renameFile.mutate({ workspaceId, id, fileName })
                }
                names={memberNames}
                onReact={(messageId, emoji) => react.mutate({ workspaceId, id: messageId, emoji })}
                onOpenThread={setThreadRoot}
                lastReadAt={channel.data?.membership?.lastReadAt ?? null}
                {...(session?.user?.id ? { currentUserId: session.user.id } : {})}
                canPin={canManageChannel}
                canDeleteAny={workspace.data?.role === 'admin' || workspace.data?.role === 'owner'}
                onPin={(messageId, pinned) =>
                  workspaceId && setPinned.mutate({ workspaceId, id: messageId, pinned })
                }
                onSave={actions.save}
                onCopyLink={(messageId) => void actions.copyLink(messageId)}
                onMarkUnread={actions.markUnread}
                onRemind={actions.remind}
                editRequest={editRequest}
                highlightId={actions.highlightId}
                onEdit={(messageId, body) =>
                  workspaceId && editMessage.mutate({ workspaceId, id: messageId, body })
                }
                onDelete={setDeleting}
              />
            )}
          </div>
        )}

        <Composer
          onPendingChange={setPending}
          onEditLast={editLast}
          slashCommands={commands}
          onCommand={runCommand}
          draftKey={`channel:${channelId}`}
          channelName={name}
          disabled={!isMember}
          onTyping={onTyping}
          mentionCandidates={mentionCandidates}
          onMentionQuery={setMentionQuery}
          onSchedule={async (at, body, mentions) => {
            await schedule.mutateAsync({ workspaceId, channelId, body, mentions, sendAt: at });
            toast(`Message scheduled for ${describeReminder(at, new Date())}`, {
              action: { label: 'View', onClick: () => router.push(`/w/${workspaceSlug}/drafts`) },
            });
          }}
          onSend={async (body, mentions, files) => {
            const created = await send.mutateAsync({ workspaceId, channelId, body, mentions });
            if (files.length > 0) {
              await uploadAll(created.id, files);
              await utils.message.list.invalidate(listInput);
            }
          }}
        />

        <TypingLine names={typists.map((id) => memberNames.get(id) ?? 'Someone')} />
      </div>

      {/*
        The thread slides in from the right (280 ms) and out a little faster.
        The conversation narrows at once: only transform and opacity animate,
        so nothing reflows mid-slide.
      */}
      <AnimatePresence initial={false}>
        {threadRoot ? (
          <ThreadPanel
            key="thread"
            channelName={name}
            isDirect={isDirect}
            mentionCandidates={mentionCandidates}
            names={memberNames}
            onClose={() => setThreadRoot(null)}
            onLinkClick={threadLinkClick}
            onMentionQuery={setMentionQuery}
            root={rootMessage}
            uploadFiles={uploadAll}
            onReact={(messageId, emoji) => react.mutate({ workspaceId, id: messageId, emoji })}
            onEdit={(messageId, body) =>
              workspaceId && editMessage.mutate({ workspaceId, id: messageId, body })
            }
            onDelete={setDeleting}
            canDeleteAny={workspace.data?.role === 'admin' || workspace.data?.role === 'owner'}
            rootReactions={(messages.data?.reactions ?? []).filter(
              (reaction) => reaction.messageId === threadRoot,
            )}
            rootMessageId={threadRoot}
            {...(session?.user?.id ? { currentUserId: session.user.id } : {})}
            workspaceId={workspaceId}
          />
        ) : null}
      </AnimatePresence>
      <ConfirmDialog
        confirmLabel="Delete"
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting && workspaceId) removeMessage.mutate({ workspaceId, id: deleting });
          setDeleting(null);
        }}
        open={deleting !== null}
        title="Delete this message?"
      >
        It will be removed for everyone in the conversation. This can’t be undone.
      </ConfirmDialog>
    </div>
  );
}

/** One tab in the row under the header. */
function ViewTab({
  label,
  icon,
  active,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex h-10 shrink-0 items-center gap-1.5 px-2 font-semibold text-sm transition-colors duration-fast',
        active ? 'text-primary' : 'text-secondary hover:text-primary',
      )}
      onClick={onClick}
      type="button"
    >
      <span aria-hidden="true" className="flex">
        {icon}
      </span>
      {label}
      {active ? (
        <span
          aria-hidden="true"
          className="absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-accent"
        />
      ) : null}
    </button>
  );
}

/** The channel's pinned messages, as a tab of their own. */
function PinnedView({
  workspaceId,
  channelId,
  names,
}: {
  workspaceId: string | undefined;
  channelId: string;
  names: Map<string, string>;
}) {
  const pinned = trpc.message.pinned.useQuery(
    { workspaceId, channelId },
    { enabled: Boolean(workspaceId) },
  );
  if (pinned.isLoading) return <ChannelSkeleton />;
  if (pinned.isError && !pinned.data) {
    return (
      <LoadFailed
        error={pinned.error}
        onRetry={() => void pinned.refetch()}
        what="the pinned messages"
      />
    );
  }
  const rows = pinned.data?.messages ?? [];
  if (rows.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState
          description="Pin a message from its ⋮ menu to keep it here for everyone in the channel."
          icon={<PushPin size={24} />}
          title="Nothing pinned yet"
        />
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <MessageList
        messages={rows.map((message) => ({
          ...message,
          authorName: (message.authorId && names.get(message.authorId)) || null,
          authorImage: null,
          replyCount: 0,
        }))}
        names={names}
      />
    </div>
  );
}

/**
 * One message's replies, beside the timeline.
 *
 * The thread is not a different kind of thing: it is the same `messages` rows
 * in a thread owned by the root message, read and written by the same
 * procedures, so this panel is a second `MessageList` and a second `Composer`
 * rather than a second implementation of chat.
 */
function ThreadPanel({
  workspaceId,
  rootMessageId,
  root,
  uploadFiles,
  rootReactions,
  channelName,
  isDirect,
  names,
  currentUserId,
  mentionCandidates,
  onMentionQuery,
  onClose,
  onLinkClick,
  onReact,
  onEdit,
  onDelete,
  canDeleteAny,
}: {
  workspaceId: string | undefined;
  rootMessageId: string;
  /** The message the thread hangs off, when the timeline has it loaded. */
  root: ChatMessage | undefined;
  /** The channel's uploader: a reply's files go up the same way a message's do. */
  uploadFiles: (messageId: string, files: File[]) => Promise<void>;
  /** The root's reactions, from the channel's list, so the panel shows them too. */
  rootReactions: { messageId: string; emoji: string; userId: string }[];
  channelName: string;
  isDirect: boolean;
  names: Map<string, string>;
  currentUserId?: string;
  mentionCandidates: MentionCandidate[];
  onMentionQuery: (query: string) => void;
  onClose: () => void;
  /** Follows a link from the panel once its Back entry is off. */
  onLinkClick: (event: MouseEvent) => void;
  /** The channel's own actions, for the root and every reply alike. */
  onReact: (messageId: string, emoji: string) => void;
  onEdit: (messageId: string, body: string) => void;
  onDelete: (messageId: string) => void;
  canDeleteAny: boolean;
}) {
  // Replies could only be read: no reacting, editing or deleting (found Dec 2).
  const messageActions = { onReact, onEdit, onDelete, canDeleteAny };

  // Opening a thread takes you to its reply box; closing it brings focus back
  // to what opened it ("Reply in thread", the reply count), so a keyboard user
  // is not dropped at the top of the page. On a touch screen the heading takes
  // focus instead, so the keyboard does not cover the thread on arrival.
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = panel.current?.querySelector<HTMLTextAreaElement>('textarea');
    if (box && window.matchMedia('(pointer: fine)').matches) box.focus({ preventScroll: true });
    else heading.current?.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  // Escape closes it: from inside the panel, or with nothing focused. Whatever
  // inside handled Escape first (a picker, an edit, a menu) keeps it.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const focus = document.activeElement;
      const inside = focus instanceof Node && panel.current?.contains(focus);
      if (!inside && focus !== document.body) return;
      event.preventDefault();
      closeRef.current();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // On a phone it is a sheet over the channel: swipe it right to put it away.
  useSwipe(panel, {
    onSwipe: (direction) => {
      if (direction === 'right') closeRef.current();
    },
    follow: 'right',
    release: 'keep',
  });
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const utils = trpc.useUtils();
  const send = trpc.message.send.useMutation({
    async onSuccess() {
      await utils.message.list.invalidate();
    },
  });

  return (
    <m.aside
      aria-labelledby="thread-title"
      onClickCapture={onLinkClick}
      ref={panel}
      initial={{ opacity: 0, x: 32 }}
      animate={{ opacity: 1, x: 0, transition: PANEL }}
      exit={{ opacity: 0, x: 32, transition: ENTER }}
      // Over the channel below `lg`: beside it, a 400px panel left the
      // channel itself about 40px wide on a tablet (768–1000px).
      className="absolute inset-0 z-30 flex touch-pan-y flex-col border-border-subtle bg-surface lg:static lg:w-[400px] lg:shrink-0 lg:border-l xl:w-[440px]"
    >
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-border-subtle border-b px-4">
        <div className="min-w-0">
          <h2
            className="font-bold text-lg text-primary tracking-tight focus:outline-none"
            id="thread-title"
            ref={heading}
            tabIndex={-1}
          >
            Thread
          </h2>
        </div>
        <div className="flex min-w-0 items-center gap-1">
          <span className="truncate text-secondary text-sm">
            {isDirect ? channelName : `#${channelName}`}
          </span>
          <IconButton
            icon={<X size={18} />}
            label="Close thread"
            onClick={onClose}
            tooltip="bottom"
          />
        </div>
      </header>

      <div className="min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto">
        {root ? (
          <MessageList
            dayDividers={false}
            messages={[{ ...root, replyCount: 0 }]}
            names={names}
            reactions={rootReactions}
            {...messageActions}
            {...(currentUserId ? { currentUserId } : {})}
          />
        ) : null}
        <ThreadMessages
          actions={messageActions}
          pending={pending}
          workspaceId={workspaceId}
          rootMessageId={rootMessageId}
          {...(currentUserId ? { currentUserId } : {})}
        />
      </div>

      <Composer
        onPendingChange={setPending}
        channelName="thread"
        placeholder="Reply…"
        draftKey={`thread:${rootMessageId}`}
        mentionCandidates={mentionCandidates}
        onMentionQuery={onMentionQuery}
        onSend={async (body, mentions, files) => {
          // The files too: the composer offers an attach button here, and a
          // reply used to arrive as just the file's name with no file
          // (found Dec 2).
          const created = await send.mutateAsync({
            workspaceId,
            replyToMessageId: rootMessageId,
            body,
            mentions,
          });
          if (files.length > 0) {
            await uploadFiles(created.id, files);
            await utils.message.list.invalidate();
          }
        }}
      />
    </m.aside>
  );
}

/**
 * The replies themselves.
 *
 * Split out so the panel can render its chrome before the thread exists — a
 * message with no replies has no thread yet, and asking for one by root id is
 * how the first reply creates it.
 */
function ThreadMessages({
  workspaceId,
  rootMessageId,
  currentUserId,
  actions,
  pending,
}: {
  workspaceId: string | undefined;
  rootMessageId: string;
  currentUserId?: string;
  pending: PendingMessage[];
  actions: {
    onReact: (messageId: string, emoji: string) => void;
    onEdit: (messageId: string, body: string) => void;
    onDelete: (messageId: string) => void;
    canDeleteAny: boolean;
  };
}) {
  // Asked for by root message rather than by thread id, because the thread does
  // not exist until the first reply and reading must not be what creates it.
  const replies = trpc.message.list.useQuery(
    { workspaceId, rootMessageId },
    { enabled: Boolean(workspaceId) },
  );

  // Reactions in a thread say who, the same as in the channel.
  const people = trpc.workspace.members.useQuery(
    { workspaceId },
    { enabled: Boolean(workspaceId) },
  );
  const names = useMemo(
    () => new Map((people.data?.members ?? []).map((member) => [member.userId, member.name])),
    [people.data],
  );

  // The same on-demand signing the channel does, for the replies' own files.
  const fileIds = useMemo(
    () => (replies.data?.attachments ?? []).map((file) => file.id).slice(0, 50),
    [replies.data],
  );
  const signed = trpc.attachment.signed.useQuery(
    { workspaceId, ids: fileIds },
    { enabled: Boolean(workspaceId) && fileIds.length > 0, retry: false },
  );
  const fileUrls = useMemo(
    () => new Map((signed.data?.urls ?? []).map((row) => [row.id, row.url])),
    [signed.data],
  );

  if (replies.isLoading) {
    return <ChannelSkeleton />;
  }
  // A failed read is not "No replies yet".
  if (replies.isError && !replies.data) {
    return (
      <LoadFailed
        error={replies.error}
        onRetry={() => void replies.refetch()}
        size="sm"
        what="the replies"
      />
    );
  }

  const count = replies.data?.messages.length ?? 0;
  return (
    <>
      <div className="flex items-center gap-3 px-5 py-1">
        <span className="font-medium text-secondary text-sm">
          {count === 0 ? 'No replies yet' : `${count} ${count === 1 ? 'reply' : 'replies'}`}
        </span>
        <span aria-hidden="true" className="h-px flex-1 bg-border-subtle" />
      </div>
      {count === 0 && pending.length === 0 ? (
        <p className="px-5 pb-4 text-secondary text-sm">Write the first reply below.</p>
      ) : (
        <MessageList
          attachments={replies.data?.attachments ?? []}
          fileUrls={fileUrls}
          messages={replies.data?.messages ?? []}
          names={names}
          pending={pending}
          reactions={replies.data?.reactions ?? []}
          {...actions}
          {...(currentUserId ? { currentUserId } : {})}
        />
      )}
    </>
  );
}

/**
 * Holds its height whether or not anyone is typing.
 *
 * A line that appears and disappears would push the whole conversation up and
 * down by its own height every few seconds, which is worse than the indicator
 * is useful.
 */
const TYPING_DOTS = [0, 150, 300] as const;

function TypingLine({ names }: { names: string[] }) {
  const [first, second] = names;
  const text =
    names.length === 0
      ? ' '
      : names.length === 1
        ? `${first} is typing…`
        : names.length === 2
          ? `${first} and ${second} are typing…`
          : 'Several people are typing…';
  return (
    <p
      aria-live="polite"
      className="flex h-6 shrink-0 items-center gap-1.5 px-5 font-medium text-secondary text-xs leading-6 transition-opacity duration-fast ease-out"
      style={{ opacity: names.length > 0 ? 1 : 0 }}
    >
      {/* Three dots, each a beat behind the last, only while someone types. */}
      {names.length > 0 ? (
        <span aria-hidden="true" className="flex items-center gap-0.5">
          {TYPING_DOTS.map((delay) => (
            <span
              className="size-1 animate-typing rounded-full bg-current"
              key={delay}
              style={{ animationDelay: `${delay}ms` }}
            />
          ))}
        </span>
      ) : null}
      <span className="truncate">{text}</span>
    </p>
  );
}
