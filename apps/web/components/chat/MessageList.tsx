'use client';

import { Avatar } from '@/components/ui/Avatar';

import { MessageMenu } from '@/components/chat/MessageMenu';
import { FileAttachments } from '@/components/files/FileAttachments';
import { StateDot } from '@/components/work-item/StateDot';
import { glyphFor } from '@/lib/chat/emoji';
import { quickReactions, useRecentEmoji } from '@/lib/chat/emoji-recents';
import { RichText } from '@/lib/rich-text';
import type { StateGroup } from '@/lib/work-items';
import { cn } from '@sprintwire/ui';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';

// Opens on a click, so it loads on a click.
const EmojiPicker = dynamic(
  () => import('@/components/chat/EmojiPicker').then((m) => m.EmojiPicker),
  {
    ssr: false,
  },
);

export interface MessageLink {
  messageId: string;
  linkType: 'created_from' | 'mentioned_in';
  workItemId: string;
  title: string;
  sequence: number;
  projectKey: string;
  stateName: string | null;
  stateGroup: StateGroup | null;
}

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
  links = [],
  lastReadAt,
  currentUserId,
  onConvert,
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
  fileUrls,
  onRenameFile,
  onRemoveFile,
  workspaceSlug,
  names,
}: {
  messages: ChatMessage[];
  /** Work items these messages point at, for the chips. */
  links?: MessageLink[];
  /** Where the unread divider goes. */
  lastReadAt?: Date | string | null;
  currentUserId?: string;
  /** Offered on hover. Omitted where there is nowhere to file a task. */
  onConvert?: (messageId: string) => void;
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
  workspaceSlug?: string;
}) {
  const bottom = useRef<HTMLDivElement>(null);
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

  const linksByMessage = useMemo(() => {
    const map = new Map<string, MessageLink[]>();
    for (const link of links) {
      const list = map.get(link.messageId) ?? [];
      list.push(link);
      map.set(link.messageId, list);
    }
    return map;
  }, [links]);
  const firstUnreadId = useMemo(
    () => findFirstUnread(ordered, lastReadAt, currentUserId),
    [ordered, lastReadAt, currentUserId],
  );

  // Chat is read from the bottom. Jumping there on arrival — and on each new
  // message — is the behaviour that makes it feel live rather than archival.
  const newest = ordered.at(-1)?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `newest` is the trigger, not an input — the effect scrolls *because* the last message changed, and it does not read the id
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [newest]);

  if (ordered.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <span
          aria-hidden="true"
          className="flex size-11 items-center justify-center rounded-full bg-accent-subtle text-accent-subtle-text"
        >
          <svg
            aria-hidden="true"
            fill="none"
            height="20"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
            viewBox="0 0 20 20"
            width="20"
          >
            <path d="M16.8 11.4a1.9 1.9 0 0 1-1.9 1.9H7.4L4 16.3V5.4a1.9 1.9 0 0 1 1.9-1.9h9a1.9 1.9 0 0 1 1.9 1.9v6Z" />
          </svg>
        </span>
        <p className="font-medium text-primary text-sm">This is the beginning</p>
        <p className="max-w-xs text-secondary text-xs">
          Say something to start it off. Anything said here can become a work item without leaving
          the conversation.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col justify-end gap-1 px-5 py-4">
      {groups.map((group, index) => (
        <div key={group.key}>
          {/*
            A divider where the day changes, as in Slack — "Today", "Yesterday",
            then the date. A long channel read without one is a wall of times
            that do not say which day they belong to.
          */}
          {index === 0 || !sameDay(groups[index - 1]?.at, group.at) ? (
            <DayDivider at={group.at} />
          ) : null}
          <article className="-mx-2 flex gap-2.5 rounded-md px-2 py-1 transition-colors duration-fast ease-out hover:bg-hover">
            <Avatar
              className="mt-0.5 rounded-md"
              id={group.authorId}
              image={group.authorImage}
              name={group.authorName}
              size="lg"
            />

            <div className="min-w-0 flex-1">
              <header className="flex items-baseline gap-2">
                <span className="font-black text-[15px] text-primary">
                  {group.authorName ?? 'Someone'}
                </span>
                <time
                  dateTime={group.at.toISOString()}
                  className="text-[11px] text-tertiary"
                  title={group.at.toLocaleString()}
                >
                  {formatTime(group.at)}
                </time>
              </header>

              <div className="flex flex-col gap-0.5">
                {group.messages.map((message) => (
                  <div
                    key={message.id}
                    data-message-id={message.id}
                    className={cn(
                      'group/message relative rounded-md transition-colors duration-slow ease-out',
                      message.id === highlightId && 'bg-warning-bg',
                    )}
                  >
                    {message.id === firstUnreadId ? <UnreadDivider /> : null}
                    {/*
                    A pin is a property of the message, so it is stated on the
                    message. Only the hover row's label would otherwise say so,
                    and a hover row is invisible on touch and to anybody
                    scanning.
                  */}
                    {message.pinnedAt ? (
                      <p className="mb-0.5 flex items-center gap-1 font-medium text-2xs text-accent">
                        <svg
                          aria-hidden="true"
                          fill="none"
                          height="11"
                          stroke="currentColor"
                          strokeLinejoin="round"
                          strokeWidth="1.5"
                          viewBox="0 0 16 16"
                          width="11"
                        >
                          <path d="M6 2h4l-.5 4 2.2 2.2H4.3L6.5 6 6 2Z" />
                          <path d="M8 8.2V14" strokeLinecap="round" />
                        </svg>
                        Pinned
                      </p>
                    ) : null}
                    {editingId === message.id && onEdit ? (
                      <form
                        className="flex flex-col gap-1.5"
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
                          // Focused through a ref rather than `autoFocus`: the
                          // attribute steals focus on mount wherever it renders,
                          // and this box mounts inside a scrolled list. Moving
                          // the caret is right; yanking the viewport is not.
                          ref={editor}
                          className={cn(
                            'w-full resize-y rounded-md border border-border-default bg-surface p-2',
                            'text-primary text-sm leading-relaxed',
                          )}
                          onChange={(event) => setDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') setEditingId(null);
                            // Enter saves and Shift+Enter breaks the line, as in the
                            // composer — an edit box that behaves differently from the
                            // box you just came from is a small, constant surprise.
                            if (event.key === 'Enter' && !event.shiftKey) {
                              event.preventDefault();
                              event.currentTarget.form?.requestSubmit();
                            }
                          }}
                          rows={2}
                          value={draft}
                        />
                        <div className="flex items-center gap-2">
                          <button
                            className="rounded-md bg-accent px-2 py-1 font-medium text-2xs text-on-accent"
                            type="submit"
                          >
                            Save
                          </button>
                          <button
                            className="rounded-md px-2 py-1 font-medium text-2xs text-tertiary hover:text-secondary"
                            onClick={() => setEditingId(null)}
                            type="button"
                          >
                            Cancel
                          </button>
                          <span className="text-2xs text-tertiary">
                            Enter to save · Escape to cancel
                          </span>
                        </div>
                      </form>
                    ) : (
                      <div className="text-[15px] text-primary leading-relaxed">
                        <RichText body={message.body} />
                        {message.editedAt ? (
                          <span className="ml-1.5 text-[11px] text-tertiary">(edited)</span>
                        ) : null}
                      </div>
                    )}

                    {(linksByMessage.get(message.id) ?? []).map((link) => (
                      <WorkItemChip key={link.workItemId} link={link} slug={workspaceSlug} />
                    ))}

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
                      names={names}
                      {...(onReact ? { onToggle: (emoji) => onReact(message.id, emoji) } : {})}
                    />

                    {message.replyCount > 0 ? (
                      <button
                        type="button"
                        disabled={!onOpenThread}
                        onClick={() => onOpenThread?.(message.id)}
                        className="mt-1 font-bold text-link text-xs transition-colors duration-fast ease-out hover:underline disabled:no-underline"
                      >
                        {message.replyCount} {message.replyCount === 1 ? 'reply' : 'replies'}
                      </button>
                    ) : null}

                    {/*
                    One hover row, not three overlapping absolutely-positioned
                    controls. Two of them at the same corner is how the convert
                    button ended up under the reaction buttons and unclickable.
                  */}
                    <div
                      className={cn(
                        'absolute top-0 right-0 flex items-center gap-0.5 rounded-md border',
                        'border-border-subtle bg-surface-raised px-1 py-0.5 opacity-0 shadow-sm',
                        'transition-opacity duration-fast ease-out',
                        'group-hover/message:opacity-100 focus-within:opacity-100',
                      )}
                    >
                      {onReact
                        ? quick.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => {
                                record(emoji);
                                onReact(message.id, emoji);
                              }}
                              aria-label={`React with ${emoji}`}
                              className="rounded px-1 py-0.5 text-2xs transition-colors duration-fast ease-out hover:bg-hover"
                            >
                              {glyphFor(emoji)}
                            </button>
                          ))
                        : null}
                      {onReact ? (
                        <div className="relative">
                          <button
                            aria-label="React with any emoji"
                            className="rounded px-1 py-0.5 text-2xs text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-secondary"
                            onClick={(event) => {
                              setPickerAnchor(event.currentTarget);
                              setPickerFor((current) =>
                                current === message.id ? null : message.id,
                              );
                            }}
                            title="React with any emoji"
                            type="button"
                          >
                            <svg
                              aria-hidden="true"
                              fill="none"
                              height="13"
                              stroke="currentColor"
                              strokeLinecap="round"
                              strokeWidth="1.4"
                              viewBox="0 0 16 16"
                              width="13"
                            >
                              <circle cx="8" cy="8" r="6" />
                              <path d="M5.6 9.4a3 3 0 0 0 4.8 0M6 6.2v.01M10 6.2v.01" />
                            </svg>
                          </button>
                          {pickerFor === message.id ? (
                            <EmojiPicker
                              anchor={pickerAnchor}
                              onClose={() => setPickerFor(null)}
                              onPick={(shortcode) => {
                                onReact(message.id, shortcode);
                                setPickerFor(null);
                              }}
                            />
                          ) : null}
                        </div>
                      ) : null}
                      {onOpenThread ? (
                        <button
                          type="button"
                          onClick={() => onOpenThread(message.id)}
                          className="rounded px-1.5 py-0.5 font-medium text-2xs text-secondary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                        >
                          Reply
                        </button>
                      ) : null}
                      {onSave ? (
                        <button
                          type="button"
                          onClick={() => onSave(message.id)}
                          className="rounded px-1.5 py-0.5 font-medium text-2xs text-secondary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                        >
                          Save
                        </button>
                      ) : null}
                      {/*
                        Everything else is behind the ⋮. Editing is the
                        author's alone at every role — deleting someone's
                        message is moderation, rewriting one is putting words
                        in their mouth, and the API refuses it too.
                      */}
                      <MessageMenu
                        {...(onCopyLink ? { onCopyLink: () => onCopyLink(message.id) } : {})}
                        {...(onMarkUnread ? { onMarkUnread: () => onMarkUnread(message.id) } : {})}
                        {...(onRemind ? { onRemind: (at: Date) => onRemind(message.id, at) } : {})}
                        {...(onConvert ? { onConvert: () => onConvert(message.id) } : {})}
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
                  </div>
                ))}
              </div>
            </div>
          </article>
        </div>
      ))}
      <div ref={bottom} />
    </div>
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
    <div className="flex items-center gap-2 py-1.5">
      <span aria-hidden="true" className="h-px flex-1 bg-danger/40" />
      <span className="font-bold text-[11px] text-badge">New</span>
      <span aria-hidden="true" className="h-px flex-1 bg-danger/40" />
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
}: {
  counts: Map<string, string[]> | undefined;
  currentUserId: string | undefined;
  names: Map<string, string> | undefined;
  onToggle?: (emoji: string) => void;
}) {
  if (!counts || counts.size === 0) return null;

  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {[...counts.entries()].map(([emoji, userIds]) => {
        const mine = currentUserId ? userIds.includes(currentUserId) : false;
        // Who, not only how many. Three thumbs under a proposal mean something
        // different when the three are the people who have to build it.
        const who = userIds.map((id) =>
          id === currentUserId ? 'You' : (names?.get(id) ?? 'Someone'),
        );
        return (
          <button
            key={emoji}
            type="button"
            disabled={!onToggle}
            onClick={() => onToggle?.(emoji)}
            aria-pressed={mine}
            // The glyph is decorative, so without this the accessible name is
            // the bare count and a screen reader announces the button as "1".
            aria-label={`${emoji}, ${userIds.length} ${
              userIds.length === 1 ? 'reaction' : 'reactions'
            }: ${who.join(', ')}`}
            title={`${listOf(who)} reacted with ${glyphFor(emoji)}`}
            className={cn(
              'flex items-center gap-1 rounded-full border px-1.5 py-px text-2xs',
              'transition-colors duration-fast ease-out',
              mine
                ? 'border-border-accent bg-selected text-primary'
                : 'border-border-subtle bg-surface text-secondary hover:bg-hover',
            )}
          >
            <span aria-hidden="true">{glyphFor(emoji)}</span>
            <span className="font-bold text-[11px]">{userIds.length}</span>
          </button>
        );
      })}
    </div>
  );
}

/** "Ada", "Ada and Grace", "Ada, Grace and You". */
function listOf(people: string[]): string {
  if (people.length <= 1) return people[0] ?? '';
  return `${people.slice(0, -1).join(', ')} and ${people[people.length - 1]}`;
}

/**
 * A work item, as it appears inside a conversation.
 *
 * The state is read live rather than stored on the link, which is the point: a
 * mention written last week shows what the item is now. A chip that froze at
 * write time would be a screenshot of a status, and the reason to have one at
 * all is that it does not go stale.
 */
function WorkItemChip({ link, slug }: { link: MessageLink; slug: string | undefined }) {
  const identifier = `${link.projectKey}-${link.sequence}`;
  const label = link.linkType === 'created_from' ? 'Created' : 'Mentioned';

  const body = (
    <>
      <span className="font-mono text-2xs text-tertiary">{identifier}</span>
      <span className="truncate text-primary">{link.title}</span>
      {link.stateGroup ? (
        <span className="ml-auto flex shrink-0 items-center gap-1 text-tertiary">
          <StateDot group={link.stateGroup} />
          {link.stateName}
        </span>
      ) : null}
    </>
  );

  const className = cn(
    'mt-1 flex max-w-md items-center gap-1.5 rounded-md border border-border-subtle bg-surface',
    'px-2 py-1 text-xs shadow-xs transition-colors duration-fast ease-out',
  );

  return (
    <div className="mt-1 flex flex-col gap-0.5">
      <span className="label-caps">{label}</span>
      {slug ? (
        <a href={`/w/${slug}/i/${link.workItemId}`} className={cn(className, 'hover:bg-hover')}>
          {body}
        </a>
      ) : (
        <span className={className}>{body}</span>
      )}
    </div>
  );
}

function groupMessages(ordered: ChatMessage[]): Group[] {
  const groups: Group[] = [];

  for (const message of ordered) {
    const at = new Date(message.createdAt);
    const open = groups.at(-1);

    const continues =
      open &&
      open.authorId === message.authorId &&
      at.getTime() - open.at.getTime() < GROUP_WINDOW_MS;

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

function formatTime(at: Date): string {
  return at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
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
    <div className="my-2 flex items-center gap-3">
      <span className="h-px flex-1 bg-border-subtle" />
      <span className="rounded-full border border-border-subtle bg-surface px-3 py-0.5 font-bold text-[11px] text-secondary">
        {label}
      </span>
      <span className="h-px flex-1 bg-border-subtle" />
    </div>
  );
}
