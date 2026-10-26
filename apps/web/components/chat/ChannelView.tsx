'use client';

import { BookmarkBar } from '@/components/chat/BookmarkBar';
import { ChannelDetails } from '@/components/chat/ChannelDetails';
import { ChannelMenu } from '@/components/chat/ChannelMenu';
import { Composer } from '@/components/chat/Composer';
import { LoadOlder } from '@/components/chat/LoadOlder';
import type { MentionCandidate } from '@/components/chat/MentionPicker';
import { MessageList } from '@/components/chat/MessageList';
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
import { EmptyState } from '@/components/ui/EmptyState';
import { ChannelSkeleton, Skeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/components/ui/Toast';
import { useSession } from '@/lib/auth-client';
import { describeReminder } from '@/lib/reminders';
import { trpc } from '@/lib/trpc';
import { topics } from '@sprintwire/realtime';
import { cn } from '@sprintwire/ui';
import { useRouter, useSearchParams } from 'next/navigation';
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
  const messages = useMessageHistory(listInput, ready);
  const toast = useToast();
  const router = useRouter();
  const actions = useMessageActions({ workspaceId, channelId, messages });

  const [typists, setTypists] = useState<string[]>([]);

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

  useTopic(workspaceId ? topics.channel(workspaceId, channelId) : undefined, () => {
    void utils.message.list.invalidate(listInput);
    void messages.reload();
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

  const refreshMessages = () => {
    void utils.message.list.invalidate({ workspaceId, channelId });
    void messages.reload();
  };

  const setPinned = trpc.message.setPinned.useMutation({ onSuccess: refreshMessages });

  const editMessage = trpc.message.edit.useMutation({ onSuccess: refreshMessages });
  const removeMessage = trpc.message.remove.useMutation({ onSuccess: refreshMessages });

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
   * as every board query.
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
      await utils.message.list.invalidate(listInput);
    },
  });

  // The reply thread, open beside the timeline rather than over it. A thread in
  // a dialog hides the conversation it belongs to, which is the context the
  // reply is being written against.
  const [threadRoot, setThreadRoot] = useState<string | null>(null);
  // A notification about a reply links here with `?thread=`, so the reply is
  // what opens rather than the top of the channel.
  const requestedThread = useSearchParams()?.get('thread') ?? null;
  useEffect(() => {
    if (requestedThread) setThreadRoot(requestedThread);
  }, [requestedThread]);

  // What `@` offers. People come from the workspace; tasks come from the same
  // search the palette uses, so a mention finds an item by any word in it
  // rather than only by its identifier.
  const [mentionQuery, setMentionQuery] = useState('');
  const people = trpc.workspace.members.useQuery({ workspaceId }, { enabled: ready });
  // Teams are the workspace's user groups. Small and stable, so the whole list
  // is fetched once and filtered here rather than searched per keystroke.
  const teams = trpc.team.list.useQuery({ workspaceId }, { enabled: ready });
  const mentionable = trpc.search.query.useQuery(
    { workspaceId, q: mentionQuery, kinds: ['work_item'], limit: 5 },
    { enabled: ready && mentionQuery.trim().length > 0 },
  );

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

    const items = (mentionable.data?.hits ?? []).map((hit) => ({
      type: 'work_item' as const,
      id: hit.id,
      label: hit.title,
      detail: hit.detail,
    }));

    // People first, then teams, then tasks. Naming one person is the common
    // case by a wide margin, and a team pushed above them costs a keystroke
    // every time.
    return [...users, ...groups, ...items];
  }, [people.data, teams.data, mentionable.data, mentionQuery]);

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

  // Only offered when there is somewhere to file a task. A "turn into task"
  // action that opens an empty picker teaches people the feature is broken.
  const projects = trpc.project.list.useQuery({ workspaceId }, { enabled: ready });
  const [converting, setConverting] = useState<string | null>(null);

  const convert = trpc.message.convertToWorkItem.useMutation({
    onSuccess() {
      // Closed first, and the refetch is not awaited. Returning the promise
      // here keeps the mutation "pending" until the refetch lands, which leaves
      // the bar on screen with every button disabled for as long as the network
      // takes — filing a second task in a row means waiting on a row of
      // controls that look broken.
      setConverting(null);
      void utils.message.list.invalidate(listInput);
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

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/*
        The channel's name is the heading of the screen and was set two steps
        below the size of a card title on the board — so the most important
        word on the page read as a caption. The topic sits under it rather than
        beside it: on the same line it competes with the name for the same
        glance, and it is the thing you read second.
      */}
      <header className="flex h-[50px] shrink-0 items-center justify-between gap-3 border-border-subtle border-b px-5">
        <div className="flex min-w-0 items-baseline gap-1.5">
          {/* A person's face for a direct message, as in the Figma file; a # for a channel. */}
          {isDirect ? (
            <Avatar
              className="self-center rounded-md"
              id={channel.data?.participants?.[0]?.userId}
              name={name}
              size="xs"
            />
          ) : (
            <span aria-hidden="true" className="text-[15px] text-tertiary">
              #
            </span>
          )}
          <h1 className="truncate font-black text-[15px] text-primary">{name}</h1>
          {channel.data?.topic ? (
            <span className="hidden min-w-0 truncate border-border-subtle border-l pl-2 text-tertiary text-xs sm:block">
              {channel.data.topic}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <PresenceBar names={memberNames} users={present} />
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

      <BookmarkBar canEdit={isMember} channelId={channelId} workspaceId={workspaceId} />

      {/*
        A window over the corner rather than a strip in the flow. The strip was
        reasoned from "a huddle belongs to its conversation", which is true of
        where the call lives and wrong about its controls: it pushed the whole
        timeline down whenever somebody joined, and a shared screen inside a row
        of the conversation is one nobody can read.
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

      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" ref={scroller}>
          {messages.hasOlder ? (
            <LoadOlder loading={messages.loadingOlder} onLoad={loadEarlier} />
          ) : null}
          {/*
            The channel's intro, as in the Figma file. Only when everything the
            conversation holds has loaded: fewer messages came back than a page,
            so "the very beginning" is true. An empty channel keeps the message
            list's own first-message prompt instead, so the page does not say it
            twice. Not a heading — the header already names the channel.
          */}
          {!messages.isLoading &&
          channel.data &&
          (messages.data?.messages.length ?? 0) > 0 &&
          !messages.hasOlder ? (
            <div className="border-border-subtle border-b px-5 pt-6 pb-4">
              {isDirect ? (
                <Avatar
                  className="mb-3 rounded-xl"
                  id={channel.data.participants?.[0]?.userId}
                  name={name}
                  size="lg"
                />
              ) : (
                <span className="mb-3 flex size-12 items-center justify-center rounded-xl bg-brand font-black text-white text-xl">
                  #
                </span>
              )}
              <p className="font-black text-primary text-xl">{isDirect ? name : `#${name}`}</p>
              <p className="mt-1 text-secondary text-sm">
                {isDirect
                  ? `This is the beginning of your direct message history with ${name}.`
                  : (channel.data.topic ?? `This is the very beginning of the #${name} channel.`)}
              </p>
            </div>
          ) : null}
          {messages.isLoading ? (
            <ChannelSkeleton />
          ) : (
            <MessageList
              messages={messages.data?.messages ?? []}
              links={messages.data?.links ?? []}
              reactions={messages.data?.reactions ?? []}
              attachments={messages.data?.attachments ?? []}
              fileUrls={fileUrls}
              onRemoveFile={(id) => workspaceId && removeFile.mutate({ workspaceId, id })}
              onRenameFile={(id, fileName) =>
                workspaceId && renameFile.mutate({ workspaceId, id, fileName })
              }
              workspaceSlug={workspaceSlug}
              names={memberNames}
              onReact={(messageId, emoji) => react.mutate({ workspaceId, id: messageId, emoji })}
              onOpenThread={setThreadRoot}
              lastReadAt={channel.data?.membership?.lastReadAt ?? null}
              {...(session?.user?.id ? { currentUserId: session.user.id } : {})}
              {...(isMember && (projects.data?.projects.length ?? 0) > 0
                ? { onConvert: setConverting }
                : {})}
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
              onDelete={(messageId) =>
                workspaceId && removeMessage.mutate({ workspaceId, id: messageId })
              }
            />
          )}
        </div>

        {threadRoot ? (
          <ThreadPanel
            workspaceId={workspaceId}
            rootMessageId={threadRoot}
            onClose={() => setThreadRoot(null)}
          />
        ) : null}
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
  onClose,
}: {
  workspaceId: string | undefined;
  rootMessageId: string;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const send = trpc.message.send.useMutation({
    async onSuccess() {
      await utils.message.list.invalidate();
    },
  });

  return (
    <aside className="flex w-80 shrink-0 flex-col border-border-subtle border-l bg-sunken">
      <header className="flex h-11 shrink-0 items-center justify-between border-border-subtle border-b px-3">
        <h2 className="font-medium text-primary text-sm">Thread</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close thread"
          className="rounded-md px-1.5 py-0.5 text-tertiary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
        >
          Close
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <ThreadMessages workspaceId={workspaceId} rootMessageId={rootMessageId} />
      </div>

      <Composer
        channelName="thread"
        draftKey={`thread:${rootMessageId}`}
        onSend={async (body) => {
          await send.mutateAsync({ workspaceId, replyToMessageId: rootMessageId, body });
        }}
      />
    </aside>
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
}: {
  workspaceId: string | undefined;
  rootMessageId: string;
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
    return <p className="px-3 py-4 text-tertiary text-xs">Loading…</p>;
  }

  if (!replies.data || replies.data.messages.length === 0) {
    return (
      <p className="px-3 py-4 text-tertiary text-xs">
        No replies yet. Write one below to start the thread.
      </p>
    );
  }

  return (
    <MessageList
      attachments={replies.data.attachments}
      fileUrls={fileUrls}
      messages={replies.data.messages}
      names={names}
      reactions={replies.data.reactions}
    />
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
