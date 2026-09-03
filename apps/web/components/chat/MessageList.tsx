'use client';

import { cn } from '@sprintwire/ui';
import { useEffect, useMemo, useRef } from 'react';

export interface ChatMessage {
  id: string;
  body: string;
  authorId: string | null;
  authorName: string | null;
  authorImage: string | null;
  editedAt: Date | string | null;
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
  lastReadAt,
  currentUserId,
}: {
  messages: ChatMessage[];
  /** Where the unread divider goes. */
  lastReadAt?: Date | string | null;
  currentUserId?: string;
}) {
  const bottom = useRef<HTMLDivElement>(null);
  const ordered = useMemo(() => [...messages].reverse(), [messages]);

  const groups = useMemo(() => groupMessages(ordered), [ordered]);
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
      <div className="flex flex-1 items-center justify-center p-8">
        <p className="text-center text-sm text-tertiary">
          Nothing here yet. Say something to start the conversation.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col justify-end gap-3 px-4 py-4">
      {groups.map((group) => (
        <article key={group.key} className="flex gap-2.5">
          <Avatar name={group.authorName} image={group.authorImage} />

          <div className="min-w-0 flex-1">
            <header className="flex items-baseline gap-2">
              <span className="font-medium text-primary text-sm">
                {group.authorName ?? 'Someone'}
              </span>
              <time
                dateTime={group.at.toISOString()}
                className="font-mono text-2xs text-tertiary"
                title={group.at.toLocaleString()}
              >
                {formatTime(group.at)}
              </time>
            </header>

            <div className="flex flex-col gap-0.5">
              {group.messages.map((message) => (
                <div key={message.id}>
                  {message.id === firstUnreadId ? <UnreadDivider /> : null}
                  <p className="whitespace-pre-wrap break-words text-primary text-sm leading-relaxed">
                    {message.body}
                    {message.editedAt ? (
                      <span className="ml-1.5 font-mono text-2xs text-tertiary">edited</span>
                    ) : null}
                  </p>
                  {message.replyCount > 0 ? (
                    <p className="mt-0.5 text-link text-xs">
                      {message.replyCount} {message.replyCount === 1 ? 'reply' : 'replies'}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </article>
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
      <span className="font-mono text-2xs text-danger uppercase tracking-caps">New</span>
      <span aria-hidden="true" className="h-px flex-1 bg-danger/40" />
    </div>
  );
}

function Avatar({ name, image }: { name: string | null; image: string | null }) {
  if (image) {
    return (
      <img
        src={image}
        alt=""
        className="mt-0.5 size-7 shrink-0 rounded-md object-cover"
        aria-hidden="true"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md',
        'bg-subtle font-mono text-2xs text-secondary uppercase',
      )}
    >
      {(name ?? '?').slice(0, 1)}
    </span>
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
  return at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
