'use client';

import { MessageMenu } from '@/components/chat/MessageMenu';
import { FileAttachments } from '@/components/files/FileAttachments';
import { Avatar } from '@/components/ui/Avatar';
import { IconButton } from '@/components/ui/IconButton';
import { glyphFor } from '@/lib/chat/emoji';
import { quickReactions, useRecentEmoji } from '@/lib/chat/emoji-recents';
import { relativeTime } from '@/lib/dates';
import { type Mentioned, RichText } from '@/lib/rich-text';
import { useCoarsePointer } from '@/lib/touch';
import {
  ArrowDown,
  BookmarkSimple,
  CaretRight,
  ChatCircleDots,
  ChatCircleText,
  PushPin,
  Smiley,
} from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';

// Opens on a click, so it loads on a click.
const EmojiPicker = dynamic(
  () => import('@/components/chat/EmojiPicker').then((m) => m.EmojiPicker),
  {
    ssr: false,
  },
);

export interface ChatMessage {
  id: string;
  body: string;
  authorId: string | null;
  authorName: string | null;
  authorImage: string | null;
  editedAt: Date | string | null;
  /** Set when the channel has pinned this. Projected by `messageColumns`. */
  pinnedAt?: Date | string | null;
  replyCount: number;
  createdAt: Date | string;
  /** Who the message mentions, as resolved when it was sent. */
  mentions?: { type: string; id?: string }[] | null;
}

/** Who replied to a root message, and when — from `message.list`. */
export interface ThreadSummaryData {
  rootMessageId: string;
  participantIds: string[];
  lastReplyAt: Date | string;
}

/** Consecutive messages from one person, close together in time. */
interface Group {
  key: string;
  authorId: string | null;
  authorName: string | null;
  authorImage: string | null;
  at: Date;
  messages: ChatMessage[];
}

/** Beyond this gap a new group starts even for the same person. */
const GROUP_WINDOW_MS = 5 * 60 * 1000;

const NO_PENDING: { key: string; body: string }[] = [];

/**
 * A channel timeline.
 *
 * Grouping is what makes chat readable: a name and a timestamp on every line
 * turns a conversation into a log. Consecutive messages from one person inside
 * five minutes become one block with a single attribution, which is the
 * difference between reading a discussion and parsing it.
 *
 * Ordered oldest-first for reading even though the query returns newest-first —
 * paging backwards wants a cursor from the oldest row, and reversing here keeps
 * that shape without asking the database for the whole channel.
 */
export function MessageList({
  messages,
  lastReadAt,
  currentUserId,
  onReact,
  onOpenThread,
  onPin,
  onSave,
  onEdit,
  onDelete,
  onCopyLink,
  onMarkUnread,
  onRemind,
  editRequest = null,
  highlightId = null,
  canPin = false,
  canDeleteAny = false,
  reactions = [],
  attachments = [],
  threads = [],
  dayDividers = true,
  fileUrls,
  onRenameFile,
  onRemoveFile,
  pending = NO_PENDING,
  names,
}: {
  messages: ChatMessage[];
  /** Where the unread divider goes. */
  lastReadAt?: Date | string | null;
  currentUserId?: string;
  onReact?: (messageId: string, emoji: string) => void;
  onOpenThread?: (messageId: string) => void;
  /** Pin or unpin — the caller is told which, from the message's own state. */
  onPin?: (messageId: string, pinned: boolean) => void;
  /**
   * Save for later. Private to the person clicking it, which is why it sits
   * beside Pin rather than replacing it: a pin is for the channel, this is for
   * you, and confusing the two puts somebody's reading list on a shared wall.
   */
  onSave?: (messageId: string) => void;
  /** Save an edit. The in-place editor is this component's; the write is not. */
  onEdit?: (messageId: string, body: string) => void;
  onDelete?: (messageId: string) => void;
  /** Copies a permalink to the message. */
  onCopyLink?: (messageId: string) => void;
  /** Moves the channel's unread line to this message. Omitted in a thread. */
  onMarkUnread?: (messageId: string) => void;
  onRemind?: (messageId: string, at: Date) => void;
  /**
   * Ask for a message to be opened for editing — Up arrow in an empty composer.
   * `tick` changes on every request, so asking twice for the same message works.
   */
  editRequest?: { id: string; tick: number } | null;
  /** The message a link pointed at; it is scrolled to and briefly highlighted. */
  highlightId?: string | null;
  /** `channel:manage`. A pin anybody can set is a pin nobody trusts. */
  canPin?: boolean;
  /** `message:delete_any` — moderating, as against deleting your own. */
  canDeleteAny?: boolean;
  reactions?: { messageId: string; emoji: string; userId: string }[];
  /** Reply avatars and "last reply" for the messages that have threads. */
  threads?: ThreadSummaryData[];
  /** Off for a single message shown on its own, such as a thread's root. */
  dayDividers?: boolean;
  /** userId → name, so a reaction can say who, not only how many. */
  names?: Map<string, string>;
  attachments?: {
    id: string;
    messageId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    uploadedById?: string | null;
  }[];
  /** id → signed URL, so a picture can be shown where it was posted. */
  fileUrls?: Map<string, string>;
  /** Offered on the reader's own files. Absent in a read-only timeline. */
  onRenameFile?: (id: string, fileName: string) => void;
  onRemoveFile?: (id: string) => void;
  /** Messages sent from this page that the server has not stored yet. */
  pending?: { key: string; body: string }[];
}) {
  const bottom = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // The three reactions on the hover row are the ones this person actually uses.
  const { recents, record } = useRecentEmoji();
  const quick = useMemo(() => quickReactions(recents), [recents]);
  const ordered = useMemo(() => [...messages].reverse(), [messages]);
  // Editing state lives here rather than in the parent: it is a property of
  // this list's rendering, and lifting it would make every channel view carry
  // a field it only passes back down.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const editor = useRef<HTMLTextAreaElement>(null);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);
  // Touch screens have no hover, so the toolbar was unreachable on a phone:
  // no reacting, replying, editing or deleting (found Dec 2). A tap on a
  // message selects it and shows the same toolbar; a tap anywhere else
  // lets go. A mouse keeps hovering, as before.
  const [tapped, setTapped] = useState<string | null>(null);
  const lastPointer = useRef<string>('mouse');
  const touch = useCoarsePointer();

  useEffect(() => {
    if (!tapped) return;
    const release = (event: PointerEvent) => {
      const target = event.target as Element | null;
      // Inside the message, or a menu or picker it opened: still selected.
      if (target?.closest(`[data-message-id="${tapped}"], [role="menu"], [role="dialog"]`)) return;
      setTapped(null);
    };
    document.addEventListener('pointerdown', release);
    return () => document.removeEventListener('pointerdown', release);
  }, [tapped]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `editRequest.tick` is the trigger; the messages are read at the moment it fires.
  useEffect(() => {
    if (!editRequest) return;
    const target = messages.find((message) => message.id === editRequest.id);
    if (!target || !onEdit) return;
    setDraft(target.body);
    setEditingId(target.id);
    document
      .querySelector(`[data-message-id="${target.id}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [editRequest?.tick]);

  useEffect(() => {
    if (!editingId) return;
    const box = editor.current;
    if (!box) return;
    box.focus({ preventScroll: true });
    // Caret at the end, not selecting everything: an edit is usually a
    // correction to the tail of a sentence, and a full selection means the
    // next keystroke destroys the message.
    box.setSelectionRange(box.value.length, box.value.length);
  }, [editingId]);

  const groups = useMemo(() => groupMessages(ordered), [ordered]);
  const reactionsByMessage = useMemo(() => {
    const map = new Map<string, Map<string, string[]>>();
    for (const reaction of reactions) {
      const perMessage = map.get(reaction.messageId) ?? new Map<string, string[]>();
      perMessage.set(reaction.emoji, [...(perMessage.get(reaction.emoji) ?? []), reaction.userId]);
      map.set(reaction.messageId, perMessage);
    }
    return map;
  }, [reactions]);

  const filesByMessage = useMemo(() => {
    const map = new Map<string, typeof attachments>();
    for (const file of attachments) {
      map.set(file.messageId, [...(map.get(file.messageId) ?? []), file]);
    }
    return map;
  }, [attachments]);

  const threadsByRoot = useMemo(
    () => new Map(threads.map((summary) => [summary.rootMessageId, summary])),
    [threads],
  );

  const firstUnreadId = useMemo(
    () => findFirstUnread(ordered, lastReadAt, currentUserId),
    [ordered, lastReadAt, currentUserId],
  );

  /**
   * What counts as "new".
   *
   * Only messages that arrive after this list first rendered animate in: a
   * channel opening on forty messages, or older history loading above, is
   * not news. The line is the newest message's time at first render, so a
   * page of older messages (always older than it) never moves.
   */
  const [live, setLive] = useState(false);
  useEffect(() => setLive(true), []);
  const [arrivedAfter] = useState(() =>
    ordered.reduce((latest, message) => Math.max(latest, toTime(message.createdAt)), 0),
  );

  /**
   * Chat is read from the bottom, and a new message is followed there —
   * unless the reader has scrolled up into history. Yanking them down mid-
   * sentence on every arrival was the old behaviour; now the view stays put
   * and a "Jump to latest" pill says how much is waiting. Your own message
   * always brings you down: you just said it.
   */
  const pinned = useRef(true);
  const [waitingFrom, setWaitingFrom] = useState<string | null>(null);
  const newest = pending.at(-1)?.key ?? ordered.at(-1)?.id;
  const newestMessage = ordered.at(-1);
  const previousNewest = useRef<string | undefined>(undefined);
  const hasMessages = ordered.length + pending.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `newest` is the trigger; the rest is read at the moment it changes.
  useEffect(() => {
    const before = previousNewest.current;
    previousNewest.current = newest;
    const mine = pending.length > 0 || newestMessage?.authorId === currentUserId;
    if (before === undefined || pinned.current || mine) {
      bottom.current?.scrollIntoView({ block: 'end' });
      pinned.current = true;
      setWaitingFrom(null);
      return;
    }
    // Scrolled up and somebody else spoke: remember where the unread run starts.
    setWaitingFrom((current) => current ?? before ?? null);
  }, [newest]);

  const waiting = useMemo(() => {
    if (!waitingFrom) return 0;
    const from = ordered.findIndex((message) => message.id === waitingFrom);
    return from === -1 ? 0 : ordered.length - 1 - from;
  }, [ordered, waitingFrom]);

  const jumpToLatest = () => {
    bottom.current?.scrollIntoView({ block: 'end' });
    pinned.current = true;
    setWaitingFrom(null);
  };

  /**
   * Stay at the bottom when the layout changes under the reader.
   *
   * Opening a thread narrows the timeline, lines rewrap, and the content grows
   * taller — which left the newest message half under the composer for someone
   * who had been reading the end of the conversation. If the reader was at the
   * bottom before a resize, they are put back there after it; someone scrolled
   * up into history is left exactly where they were.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `hasMessages` is the trigger — the list element exists only once there are messages, so the observer is attached then.
  useEffect(() => {
    const list = root.current;
    const scroller = list?.parentElement;
    if (!list || !scroller) return;
    const onScroll = () => {
      pinned.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
      // Back at the end by hand: nothing is waiting any more.
      if (pinned.current) setWaitingFrom(null);
    };
    const observer = new ResizeObserver(() => {
      if (pinned.current) scroller.scrollTop = scroller.scrollHeight;
    });
    scroller.addEventListener('scroll', onScroll, { passive: true });
    observer.observe(list);
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [hasMessages]);

  if (ordered.length === 0 && pending.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <span
          aria-hidden="true"
          className="flex size-12 items-center justify-center rounded-xl bg-accent-subtle text-accent-subtle-text"
        >
          <ChatCircleDots size={24} />
        </span>
        <p className="font-semibold text-md text-primary">This is the beginning</p>
        <p className="max-w-xs text-secondary text-sm">Say something to start it off.</p>
      </div>
    );
  }

  const mentionedIn = (message: ChatMessage): Mentioned[] =>
    (message.mentions ?? [])
      .filter((mention) => mention.type === 'user' && mention.id)
      .map((mention) => {
        const full = (mention.id && names?.get(mention.id)) || '';
        const first = full.split(/\s+/)[0] ?? '';
        return { labels: [full, first], self: mention.id === currentUserId };
      });

  return (
    <div className="flex flex-1 flex-col justify-end pt-4 pb-2" ref={root}>
      {groups.map((group, index) => (
        <section
          key={group.key}
          aria-label={`${group.authorName ?? 'Someone'}, ${formatTime(group.at)}`}
        >
          {/*
            A divider where the day changes — "Today", "Yesterday", then the
            date. Sticky, so a long scroll always says which day it is in.
          */}
          {dayDividers && (index === 0 || !sameDay(groups[index - 1]?.at, group.at)) ? (
            <DayDivider at={group.at} />
          ) : null}
          {group.messages.map((message, position) => {
            const first = position === 0;
            const at = new Date(message.createdAt);
            const mentions = mentionedIn(message);
            const mentionsMe = mentions.some((mention) => mention.self);
            const summary = threadsByRoot.get(message.id);
            // On a phone the selected message's toolbar sits under it, in the
            // flow: floating across its top edge it covered the author's name
            // and time and the end of the message above (found Dec 3).
            const docked = touch && tapped === message.id;
            // Arrived after the list opened: someone else's message rises in;
            // your own replaces its "Sending…" row, so it only settles.
            const arrived = toTime(message.createdAt) > arrivedAfter;
            return (
              <div
                key={message.id}
                className={cn(
                  arrived &&
                    (message.authorId === currentUserId ? 'animate-settle' : 'animate-arrive'),
                )}
              >
                {message.id === firstUnreadId ? <UnreadDivider /> : null}
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: the click only selects on touch; a keyboard reaches the toolbar by focus (focus-within). */}
                <article
                  data-message-id={message.id}
                  data-selected={tapped === message.id ? '' : undefined}
                  onPointerDown={(event) => {
                    lastPointer.current = event.pointerType;
                  }}
                  // On `click`, the last event a tap fires. Selecting on
                  // pointer-up showed the toolbar under the finger before the
                  // tap's click arrived, and that click landed on whichever
                  // reaction appeared there (found live, Dec 3).
                  onClick={(event) => {
                    if (lastPointer.current !== 'touch') return;
                    // A tap on a link, button or field does that thing instead.
                    const target = event.target as Element;
                    if (target.closest('a, button, input, textarea, select, [role="button"]'))
                      return;
                    // Neither does a long press that selected text.
                    if (window.getSelection()?.toString()) return;
                    setTapped((current) => (current === message.id ? null : message.id));
                  }}
                  className={cn(
                    'group/message relative flex gap-2 px-5 transition-colors duration-slow ease-out',
                    tapped === message.id && 'bg-hover',
                    docked && 'flex-wrap',
                    first ? 'pt-2 pb-1' : 'py-0.5',
                    message.id === highlightId
                      ? 'bg-warning-bg'
                      : mentionsMe
                        ? 'bg-mention-row hover:bg-hover'
                        : 'hover:bg-hover',
                    message.pinnedAt && 'bg-accent-subtle/40',
                  )}
                >
                  {/* The gutter: a face on the first message of a run, the time on hover after that. */}
                  <div className="flex w-9 shrink-0 justify-center">
                    {first ? (
                      <Avatar
                        className="mt-0.5"
                        id={group.authorId}
                        image={group.authorImage}
                        name={group.authorName}
                        size="lg"
                      />
                    ) : (
                      <time
                        className="mt-[3px] select-none text-[11px] text-tertiary leading-[22px] opacity-0 transition-opacity duration-fast ease-out group-hover/message:opacity-100"
                        dateTime={at.toISOString()}
                        title={at.toLocaleString()}
                      >
                        {formatShortTime(at)}
                      </time>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    {first ? (
                      <header className="flex items-baseline gap-2">
                        <span className="font-bold text-message text-primary">
                          {group.authorName ?? 'Someone'}
                        </span>
                        <time
                          dateTime={group.at.toISOString()}
                          className="text-tertiary text-xs hover:underline"
                          title={group.at.toLocaleString()}
                        >
                          {formatTime(group.at)}
                        </time>
                      </header>
                    ) : null}

                    {/*
                      A pin is a property of the message, so it is stated on the
                      message — a hover row is invisible on touch and to anybody
                      scanning.
                    */}
                    {message.pinnedAt ? (
                      <p className="mb-0.5 flex items-center gap-1 font-medium text-accent-subtle-text text-xs">
                        <PushPin aria-hidden="true" size={12} weight="fill" />
                        Pinned
                      </p>
                    ) : null}

                    {editingId === message.id && onEdit ? (
                      <form
                        className="my-1 flex flex-col gap-1.5"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const next = draft.trim();
                          // An empty edit is a delete wearing a different hat,
                          // and the API refuses it. Cancelling is the control
                          // for "I did not mean to start this".
                          if (next && next !== message.body) onEdit(message.id, next);
                          setEditingId(null);
                        }}
                      >
                        <textarea
                          aria-label="Edit message"
                          // Focused through a ref rather than `autoFocus`: the
                          // attribute steals focus on mount wherever it renders,
                          // and this box mounts inside a scrolled list.
                          ref={editor}
                          className={cn(
                            'w-full resize-y rounded-lg border border-border-strong bg-surface px-3 py-2',
                            'text-message text-primary leading-message focus:border-border-accent focus:outline-none',
                          )}
                          onChange={(event) => setDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              // Handled here: Escape cancels the edit, not the
                              // thread it may sit in.
                              event.preventDefault();
                              setEditingId(null);
                            }
                            // Enter saves and Shift+Enter breaks the line, as in the composer;
                            // on a phone keyboard Enter is a new line and Save saves.
                            if (event.key === 'Enter' && !event.shiftKey && !touch) {
                              event.preventDefault();
                              event.currentTarget.form?.requestSubmit();
                            }
                          }}
                          rows={2}
                          value={draft}
                        />
                        <div className="flex items-center gap-2">
                          <button
                            className="rounded-md border border-border-default px-3 py-1 font-medium text-primary text-sm hover:bg-hover"
                            onClick={() => setEditingId(null)}
                            type="button"
                          >
                            Cancel
                          </button>
                          <button
                            className="rounded-md bg-accent px-3 py-1 font-semibold text-on-accent text-sm hover:bg-accent-hover"
                            type="submit"
                          >
                            Save
                          </button>
                          <span className="text-tertiary text-xs">
                            Enter to save · Escape to cancel
                          </span>
                        </div>
                      </form>
                    ) : (
                      <div className="text-message text-primary leading-message [overflow-wrap:anywhere]">
                        <RichText body={message.body} mentions={mentions} />
                        {message.editedAt ? (
                          <span className="ml-1 text-tertiary text-xs">(edited)</span>
                        ) : null}
                      </div>
                    )}

                    <FileAttachments
                      currentUserId={currentUserId}
                      files={filesByMessage.get(message.id)}
                      {...(fileUrls ? { urls: fileUrls } : {})}
                      {...(onRenameFile ? { onRename: onRenameFile } : {})}
                      {...(onRemoveFile ? { onRemove: onRemoveFile } : {})}
                    />

                    <Reactions
                      counts={reactionsByMessage.get(message.id)}
                      currentUserId={currentUserId}
                      live={live}
                      names={names}
                      {...(onReact ? { onToggle: (emoji) => onReact(message.id, emoji) } : {})}
                      {...(onReact
                        ? {
                            onAdd: (anchor: HTMLElement) => {
                              setPickerAnchor(anchor);
                              setPickerFor((current) =>
                                current === message.id ? null : message.id,
                              );
                            },
                          }
                        : {})}
                    />

                    {message.replyCount > 0 ? (
                      <ThreadSummary
                        count={message.replyCount}
                        names={names}
                        onOpen={onOpenThread ? () => onOpenThread(message.id) : undefined}
                        summary={summary}
                      />
                    ) : null}
                  </div>

                  {/*
                    One floating toolbar above the message's top-right corner,
                    never over its text: the four things done most — your
                    favourite reaction, any emoji, reply, save — and everything
                    else, your next two reactions included, behind the ⋮.
                  */}
                  {docked ? (
                    // Docked under a tapped message, the toolbar starts its own
                    // line. It used to rely on being too wide to fit beside the
                    // text; four actions fit, and squeezed the message into a
                    // narrow column.
                    <div aria-hidden="true" className="h-0 basis-full" />
                  ) : null}
                  <div
                    className={cn(
                      docked ? 'mb-1 ml-11' : 'absolute -top-4 right-5 z-10',
                      'flex items-center gap-0.5 rounded-lg border',
                      'border-border-default bg-surface-raised p-0.5 opacity-0 shadow-md',
                      'pointer-events-none transition-[opacity,transform] duration-fast ease-out',
                      'group-hover/message:pointer-events-auto group-hover/message:opacity-100',
                      // With a mouse it rises 4 px into place, a beat after the
                      // pointer settles: 60 ms, so sweeping across a channel
                      // doesn't flicker a toolbar on every row it crosses.
                      // Hiding has no delay. A phone keeps it still: there it
                      // sits in the flow under the tapped message.
                      'pointer-fine:translate-y-1 pointer-fine:group-hover/message:translate-y-0',
                      'pointer-fine:group-hover/message:delay-60',
                      'pointer-fine:focus-within:translate-y-0',
                      'focus-within:pointer-events-auto focus-within:opacity-100',
                      (pickerFor === message.id || tapped === message.id) &&
                        'pointer-events-auto opacity-100 pointer-fine:translate-y-0',
                    )}
                    // Choosing an action lets go of the message, the way a
                    // phone's action sheet closes; the ⋮ menu keeps it, since
                    // its list opens from here.
                    onClickCapture={(event) => {
                      const button = (event.target as Element).closest('button');
                      if (button && !button.hasAttribute('aria-haspopup')) setTapped(null);
                    }}
                  >
                    {onReact
                      ? quick.slice(0, 1).map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => {
                              record(emoji);
                              onReact(message.id, emoji);
                            }}
                            aria-label={`React with ${emoji}`}
                            title={`React with :${emoji}:`}
                            className="flex size-8 items-center justify-center rounded-md text-lg leading-none transition-colors duration-fast ease-out hover:bg-hover pointer-coarse:size-10"
                          >
                            <span aria-hidden="true">{glyphFor(emoji)}</span>
                          </button>
                        ))
                      : null}
                    {onReact ? (
                      <IconButton
                        icon={<Smiley size={18} />}
                        label="React with any emoji"
                        onClick={(event) => {
                          setPickerAnchor(event.currentTarget);
                          setPickerFor((current) => (current === message.id ? null : message.id));
                        }}
                      />
                    ) : null}
                    {onOpenThread ? (
                      <IconButton
                        icon={<ChatCircleText size={18} />}
                        label="Reply in thread"
                        onClick={() => onOpenThread(message.id)}
                      />
                    ) : null}
                    {onSave ? (
                      <IconButton
                        icon={<BookmarkSimple size={18} />}
                        label="Save for later"
                        onClick={() => onSave(message.id)}
                      />
                    ) : null}
                    <MessageMenu
                      {...(onReact
                        ? {
                            reactions: quick.slice(1),
                            onReact: (emoji: string) => {
                              record(emoji);
                              onReact(message.id, emoji);
                            },
                          }
                        : {})}
                      {...(onCopyLink ? { onCopyLink: () => onCopyLink(message.id) } : {})}
                      {...(onMarkUnread ? { onMarkUnread: () => onMarkUnread(message.id) } : {})}
                      {...(onRemind
                        ? { onRemind: (when: Date) => onRemind(message.id, when) }
                        : {})}
                      {...(onPin && canPin
                        ? { onPin: () => onPin(message.id, message.pinnedAt === null) }
                        : {})}
                      pinned={message.pinnedAt !== null}
                      {...(onEdit && message.authorId === currentUserId
                        ? {
                            onEdit: () => {
                              setDraft(message.body);
                              setEditingId(message.id);
                            },
                          }
                        : {})}
                      {...(onDelete && (message.authorId === currentUserId || canDeleteAny)
                        ? { onDelete: () => onDelete(message.id) }
                        : {})}
                    />
                  </div>
                  {pickerFor === message.id && onReact ? (
                    <EmojiPicker
                      anchor={pickerAnchor}
                      onClose={() => setPickerFor(null)}
                      onPick={(shortcode) => {
                        onReact(message.id, shortcode);
                        setPickerFor(null);
                      }}
                    />
                  ) : null}
                </article>
              </div>
            );
          })}
        </section>
      ))}
      {pending.map((item) => (
        // Not an article: nothing can be done to it until it is stored, and it
        // must not be mistaken for a message that has arrived.
        <div
          aria-busy="true"
          className="flex animate-fade gap-2 px-5 py-0.5"
          data-pending
          key={item.key}
        >
          <span aria-hidden="true" className="w-9 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="whitespace-pre-wrap break-words text-message text-secondary leading-message">
              {item.body}
            </p>
            <p className="text-tertiary text-xs">Sending…</p>
          </div>
        </div>
      ))}
      <div ref={bottom} />
      {waiting > 0 ? (
        // Sticky inside the scroller, so it floats over the end of the view
        // while the reader is up in history. A raised surface, not brick: the
        // composer's Send is this region's one brick element.
        <div className="pointer-events-none sticky bottom-3 z-20 flex justify-center">
          <button
            aria-label="Jump to latest"
            className={cn(
              'pointer-events-auto flex h-8 animate-arrive items-center gap-1.5 rounded-full border px-3',
              'border-border-default bg-surface-raised font-semibold text-primary text-sm shadow-md',
              'transition-[background-color,transform] duration-fast ease-out hover:bg-hover active:scale-[.96]',
              'pointer-coarse:h-10',
            )}
            onClick={jumpToLatest}
            type="button"
          >
            <ArrowDown aria-hidden="true" size={14} weight="bold" />
            {waiting === 1 ? '1 new message' : `${waiting} new messages`}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The line under a message that has replies: who replied, how many, and when
 * the last one was — the three things that decide whether to open it.
 */
function ThreadSummary({
  count,
  summary,
  names,
  onOpen,
}: {
  count: number;
  summary: ThreadSummaryData | undefined;
  names: Map<string, string> | undefined;
  onOpen: (() => void) | undefined;
}) {
  const people = summary?.participantIds ?? [];
  const [firstCount] = useState(count);
  return (
    <button
      type="button"
      disabled={!onOpen}
      onClick={onOpen}
      className={cn(
        'group/thread -ml-1 mt-1 flex max-w-md items-center gap-2 rounded-lg border border-transparent p-1 pr-2 text-left',
        'transition-colors duration-fast ease-out hover:border-border-default hover:bg-surface',
      )}
    >
      {people.length > 0 ? (
        <span aria-hidden="true" className="flex -space-x-1">
          {people.map((id) => (
            <Avatar
              key={id}
              className="ring-2 ring-surface"
              id={id}
              name={names?.get(id)}
              size="sm"
            />
          ))}
        </span>
      ) : null}
      <span className="font-semibold text-link text-sm">
        {/* A new reply rolls the number up rather than swapping it. */}
        <span className="inline-block overflow-hidden align-bottom">
          <span className={cn('inline-block', count !== firstCount && 'animate-roll')} key={count}>
            {count}
          </span>
        </span>{' '}
        {count === 1 ? 'reply' : 'replies'}
      </span>
      {summary ? (
        <span className="truncate text-tertiary text-xs group-hover/thread:hidden">
          Last reply {relativeTime(new Date(summary.lastReplyAt))}
        </span>
      ) : null}
      <span className="hidden items-center gap-0.5 text-secondary text-xs group-hover/thread:flex">
        View thread <CaretRight aria-hidden="true" size={12} />
      </span>
    </button>
  );
}

/**
 * The line marking where reading stopped.
 *
 * Placed once, at the first message the reader has not seen, and deliberately
 * never on their own — arriving at a channel to be told you have not read your
 * own message reads as a bug.
 */
function UnreadDivider() {
  return (
    <div className="relative my-1 flex animate-fade items-center px-5">
      <span aria-hidden="true" className="h-px flex-1 bg-badge" />
      <span className="ml-2 rounded-sm bg-badge px-1.5 py-px font-bold text-[11px] text-white uppercase tracking-wide">
        New
      </span>
    </div>
  );
}

/**
 * Reactions already on a message.
 *
 * Grouped by shortcode with a count, and the caller's own is marked — the
 * question a reader actually has is "did I already react", and a row of
 * identical glyphs cannot answer it.
 */
function Reactions({
  counts,
  currentUserId,
  names,
  onToggle,
  onAdd,
  live,
}: {
  counts: Map<string, string[]> | undefined;
  currentUserId: string | undefined;
  names: Map<string, string> | undefined;
  /** The list has been on screen: a chip that appears now is news. */
  live: boolean;
  onToggle?: (emoji: string) => void;
  /** Opens the emoji picker from the trailing + pill. */
  onAdd?: (anchor: HTMLElement) => void;
}) {
  if (!counts || counts.size === 0) return null;

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {[...counts.entries()].map(([emoji, userIds]) => (
        <ReactionChip
          currentUserId={currentUserId}
          emoji={emoji}
          key={emoji}
          live={live}
          names={names}
          onToggle={onToggle}
          userIds={userIds}
        />
      ))}
      {onAdd ? (
        <button
          aria-label="Add reaction"
          className="flex h-6 items-center rounded-full border border-border-subtle bg-sunken px-2 text-tertiary pointer-coarse:h-8 pointer-coarse:px-2.5 opacity-0 transition duration-fast ease-out hover:border-border-strong hover:text-primary focus-visible:opacity-100 group-hover/message:opacity-100 group-data-[selected]/message:opacity-100"
          onClick={(event) => onAdd(event.currentTarget)}
          title="Add reaction"
          type="button"
        >
          <Smiley aria-hidden="true" size={16} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * One reaction: the emoji and how many.
 *
 * It answers a tap at once and with a little warmth: the glyph pops (spring,
 * 180 ms) and the new count rolls up into place, so a change is seen without
 * anything flashing. A chip somebody else adds while you watch pops in. What
 * was already there when the list opened stays still.
 */
function ReactionChip({
  emoji,
  userIds,
  currentUserId,
  names,
  live,
  onToggle,
}: {
  emoji: string;
  userIds: string[];
  currentUserId: string | undefined;
  names: Map<string, string> | undefined;
  live: boolean;
  onToggle: ((emoji: string) => void) | undefined;
}) {
  const mine = currentUserId ? userIds.includes(currentUserId) : false;
  const count = userIds.length;
  const [born] = useState(live);
  const [first] = useState({ count, mine });
  const changed = count !== first.count || mine !== first.mine;
  // Who, not only how many. Three thumbs under a proposal mean something
  // different when the three are the people who have to build it.
  const who = userIds.map((id) => (id === currentUserId ? 'You' : (names?.get(id) ?? 'Someone')));
  return (
    <button
      type="button"
      disabled={!onToggle}
      onClick={() => onToggle?.(emoji)}
      aria-pressed={mine}
      // The glyph is decorative, so without this the accessible name is
      // the bare count and a screen reader announces the button as "1".
      aria-label={`${emoji}, ${count} ${count === 1 ? 'reaction' : 'reactions'}: ${who.join(', ')}`}
      title={`${listOf(who)} reacted with ${glyphFor(emoji)}`}
      className={cn(
        'flex h-6 items-center gap-1 rounded-full border px-2 pointer-coarse:h-8 pointer-coarse:px-2.5',
        'transition-colors duration-fast ease-out',
        born && 'animate-pop-in',
        mine
          ? 'border-border-accent bg-mention-bg text-mention'
          : 'border-border-subtle bg-sunken text-secondary hover:border-border-strong hover:bg-surface',
      )}
    >
      <span
        aria-hidden="true"
        className={cn('inline-block text-base leading-none', changed && 'animate-pop')}
        key={`${count}:${mine}`}
      >
        {glyphFor(emoji)}
      </span>
      <span className="inline-flex overflow-hidden font-semibold text-xs tabular-nums">
        <span className={cn('inline-block', changed && 'animate-roll')} key={count}>
          {count}
        </span>
      </span>
    </button>
  );
}

/** "Ada", "Ada and Grace", "Ada, Grace and You". */
function listOf(people: string[]): string {
  if (people.length <= 1) return people[0] ?? '';
  return `${people.slice(0, -1).join(', ')} and ${people[people.length - 1]}`;
}

function groupMessages(ordered: ChatMessage[]): Group[] {
  const groups: Group[] = [];

  for (const message of ordered) {
    const at = new Date(message.createdAt);
    const open = groups.at(-1);

    const continues =
      open &&
      open.authorId === message.authorId &&
      at.getTime() - open.at.getTime() < GROUP_WINDOW_MS &&
      // A run that crossed midnight hid the day divider: 23:58 and 00:01
      // read as one block under the earlier day.
      sameDay(open.at, at);

    if (continues && open) {
      open.messages.push(message);
      continue;
    }

    groups.push({
      key: message.id,
      authorId: message.authorId,
      authorName: message.authorName,
      authorImage: message.authorImage,
      at,
      messages: [message],
    });
  }

  return groups;
}

function findFirstUnread(
  ordered: ChatMessage[],
  lastReadAt: Date | string | null | undefined,
  currentUserId: string | undefined,
): string | undefined {
  if (!lastReadAt) return undefined;
  const read = new Date(lastReadAt).getTime();

  return ordered.find(
    (message) => new Date(message.createdAt).getTime() > read && message.authorId !== currentUserId,
  )?.id;
}

function toTime(at: Date | string): number {
  return new Date(at).getTime();
}

function formatTime(at: Date): string {
  return at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** "2:49" without the AM/PM, for the gutter beside a follow-up message. */
function formatShortTime(at: Date): string {
  return formatTime(at).replace(/\s?[AP]M$/i, '');
}

function sameDay(a: Date | undefined, b: Date): boolean {
  return Boolean(a) && a?.toDateString() === b.toDateString();
}

/** "Today", "Yesterday", or the date, centred on a hairline. */
function DayDivider({ at }: { at: Date }) {
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const label = sameDay(today, at)
    ? 'Today'
    : sameDay(yesterday, at)
      ? 'Yesterday'
      : at.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <div className="sticky top-0 z-20 my-2 flex items-center">
      <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px bg-border-subtle" />
      <span className="relative mx-auto rounded-full border border-border-default bg-surface px-3.5 py-1 font-semibold text-primary text-xs shadow-xs">
        {label}
      </span>
    </div>
  );
}
