'use client';

import { type MentionCandidate, MentionPicker } from '@/components/chat/MentionPicker';
import { SendLaterMenu } from '@/components/chat/SendLaterMenu';
import { SlashPicker } from '@/components/chat/SlashPicker';
import { IconButton } from '@/components/ui/IconButton';
import { draftStorageKey } from '@/lib/chat/drafts';
import { glyphFor } from '@/lib/chat/emoji';
import { failureReason } from '@/lib/chat/failure';
import { type SlashCommand, matchCommands, parseInvocation } from '@/lib/chat/slash-commands';
import { formatBytes } from '@/lib/files';
import { type MarkName, applyMark } from '@/lib/rich-text';
import { useCoarsePointer } from '@/lib/touch';
import {
  At,
  Code,
  CodeBlock,
  type Icon,
  Lightning,
  LinkSimple,
  ListBullets,
  ListNumbers,
  PaperPlaneRight,
  Plus,
  Quotes,
  Smiley,
  TextB,
  TextItalic,
  TextStrikethrough,
  X,
} from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import dynamic from 'next/dynamic';
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

// Opens on a click, so it loads on a click.
const EmojiPicker = dynamic(
  () => import('@/components/chat/EmojiPicker').then((m) => m.EmojiPicker),
  { ssr: false },
);

/** A mention, resolved at send time so the inbox never re-parses a body. */
export interface ComposedMention {
  type: 'user' | 'team';
  id: string;
  offset: number;
  length: number;
}

/** One press of Enter: what the box held at that moment. */
interface Outgoing {
  /** Names this message in the list of what is still on its way. */
  key: string;
  body: string;
  mentions: ComposedMention[];
  files: File[];
}

/** A message Enter has taken but the server has not stored yet. */
export interface PendingMessage {
  key: string;
  body: string;
}

/**
 * Where a message is written.
 *
 * Enter sends and Shift+Enter breaks the line, which is the convention every
 * chat tool shares and the one place familiarity beats invention outright.
 *
 * The field grows with its content up to a ceiling rather than scrolling from
 * the first wrap, because a composer that hides the start of what you are
 * writing makes people paste from somewhere else.
 *
 * ## Drafts
 *
 * What is half-written survives leaving the channel, and survives closing the
 * tab. It is kept in `localStorage` rather than sent anywhere: an unsent
 * message is not a message, and syncing one would mean storing something the
 * author has not decided to say — visible to an admin reading the database,
 * and recoverable from a backup. The cost of that choice is that a draft does
 * not follow you to another machine, which is the right trade for the thing it
 * protects.
 */
export function Composer({
  channelName,
  draftKey,
  disabled = false,
  onSend,
  onPendingChange,
  onSchedule,
  onEditLast,
  slashCommands,
  onCommand,
  onTyping,
  mentionCandidates = [],
  onMentionQuery,
  placeholder,
}: {
  channelName: string;
  /** Overrides "Message #channel" — a thread says "Reply…". */
  placeholder?: string;
  /**
   * What identifies this composer's draft. A channel id, a thread id.
   *
   * Omitting it turns drafts off, which is right for a composer that is opened
   * and closed as part of another action rather than lived in.
   */
  draftKey?: string;
  disabled?: boolean;
  onSend: (body: string, mentions: ComposedMention[], files: File[]) => Promise<void> | void;
  /**
   * What is on its way: the message being sent and any queued behind it, in
   * order. The view shows them as "Sending…" at the end of the conversation,
   * so the words do not just vanish from the box on a slow connection. Each
   * leaves the list once `onSend` has resolved, by which time the stored
   * message is on screen.
   */
  onPendingChange?: (pending: PendingMessage[]) => void;
  /**
   * Send this later. Offering it adds the chevron beside Send. A scheduled
   * message carries words and mentions but not files — a file is uploaded
   * against a message that exists, and this one does not yet.
   */
  onSchedule?: (at: Date, body: string, mentions: ComposedMention[]) => Promise<void> | void;
  /** Up arrow in an empty box: open your last message for editing, as Slack does. */
  onEditLast?: () => void;
  /**
   * Slash commands available in this conversation. Absent turns the feature off,
   * which is right for a thread reply box where none of them mean anything.
   */
  slashCommands?: readonly SlashCommand[];
  /**
   * Run a command. Return `{ send }` to have the composer post that text as a
   * message instead (what `/shrug` does). Throwing puts the text back.
   */
  onCommand?: (
    name: string,
    args: string,
  ) => Promise<{ send: string } | undefined> | { send: string } | undefined;
  onTyping?: () => void;
  /** Offered after an `@`. Empty disables mentioning entirely. */
  mentionCandidates?: MentionCandidate[];
  onMentionQuery?: (query: string) => void;
}) {
  const [value, setValue] = useState('');
  const [sending, setSending] = useState(false);
  // Why the last send failed. The words going back in the box was the only
  // sign anything had gone wrong (Dec 3).
  const [failure, setFailure] = useState<string | null>(null);
  const [picked, setPicked] = useState<MentionCandidate[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [mentionAt, setMentionAt] = useState<number | null>(null);
  // Depth rather than a boolean: dragging over a child fires `dragleave` on the
  // parent, and a boolean flickers the overlay off halfway across the box.
  const [dragDepth, setDragDepth] = useState(0);
  const [activeCandidate, setActiveCandidate] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  // A phone keyboard has no Shift+Enter, so there Enter is a new line and the
  // Send button sends. With a hardware keyboard, Enter still sends.
  const touch = useCoarsePointer();

  // The box grows with what is typed, up to its `max-h-48`, then scrolls.
  // It stayed one line high and scrolled inside itself (found Dec 3). Sized
  // by hand rather than with CSS `field-sizing`, which iOS Safari lacks.
  //
  // It grows smoothly (a 120 ms height transition, one of the two layout
  // animations DESIGN.md allows). Measuring needs `height: auto`, and a
  // transition can't start from `auto`, so the old height is put back and
  // committed before the new one is set.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `value` is the trigger; the height is read from the element.
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    const previous = box.style.height;
    box.style.height = 'auto';
    const next = `${box.scrollHeight}px`;
    if (previous && previous !== next) {
      box.style.height = previous;
      void box.offsetHeight;
    }
    box.style.height = next;
  }, [value]);
  const [emojiAnchor, setEmojiAnchor] = useState<HTMLElement | null>(null);

  const picking = mentionAt !== null && mentionCandidates.length > 0;

  // `/` at the start of the box, while the command name is still being typed.
  const slashMatches = useMemo(
    () => (slashCommands ? matchCommands(value, slashCommands) : []),
    [value, slashCommands],
  );
  const [slashActive, setSlashActive] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const slashOpen = slashMatches.length > 0 && !slashDismissed && !picking;
  // biome-ignore lint/correctness/useExhaustiveDependencies: typing is the trigger — a new query restarts the list from its top and un-dismisses it.
  useEffect(() => {
    setSlashActive(0);
    setSlashDismissed(false);
  }, [value]);

  /**
   * Load this channel's draft, and clear the field when there is none.
   *
   * The `else` matters as much as the `if`: without it, switching from a
   * channel with a draft to one without leaves the first channel's half-written
   * message in the second one's box, ready to be sent to the wrong people.
   *
   * Every access is guarded. A private window, cleared site data, or a browser
   * set to block storage all make this throw, and a composer that will not
   * render because it could not read a draft is worse than one with no drafts.
   */
  useEffect(() => {
    if (!draftKey) return;
    try {
      setValue(window.localStorage.getItem(draftStorageKey(draftKey)) ?? '');
    } catch {
      setValue('');
    }
    setPicked([]);
    setMentionAt(null);
  }, [draftKey]);

  useEffect(() => {
    if (!draftKey) return;
    try {
      if (value.trim()) window.localStorage.setItem(draftStorageKey(draftKey), value);
      else window.localStorage.removeItem(draftStorageKey(draftKey));
      window.dispatchEvent(new Event('stp:drafts-changed'));
    } catch {
      // Storage is unavailable or full. The message is still in the field and
      // still sends; only its survival across a reload is lost.
    }
  }, [draftKey, value]);

  /**
   * Where each chosen mention ended up in the finished text.
   *
   * Recomputed at send time rather than tracked as the text is edited: the
   * caret moves, words get deleted, and an offset stored when the label was
   * inserted is wrong by the time anyone presses Enter. A label that is no
   * longer in the body was edited away, and is dropped.
   */
  const resolveMentions = (body: string): ComposedMention[] => {
    const seen = new Set<string>();
    const out: ComposedMention[] = [];

    for (const candidate of picked) {
      const key = `${candidate.type}:${candidate.id}`;
      if (seen.has(key)) continue;
      const at = body.indexOf(`@${candidate.label}`);
      if (at === -1) continue;
      seen.add(key);
      out.push({
        type: candidate.type,
        id: candidate.id,
        offset: at,
        length: candidate.label.length + 1,
      });
    }

    return out;
  };

  const canSend = !disabled && !sending && (value.trim().length > 0 || files.length > 0);

  /**
   * Enter pressed while the previous message is still on its way.
   *
   * Hosted, the other people in the channel can see a message before the
   * sender's own request has returned, and a file upload takes seconds, so a
   * quick reply typed in that gap is normal. Each Enter sends exactly what was
   * in the box when it was pressed: the text is taken and the box cleared at
   * once, and queued messages go out in order as each one before finishes.
   *
   * Two earlier versions were wrong (both found on the live site, Dec 2): the
   * first dropped that Enter, leaving the text unsent; the second remembered
   * only that Enter had been pressed and sent whatever the box held later,
   * which split words typed in between across two messages.
   */
  const queued = useRef<Outgoing[]>([]);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const outgoingCount = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reported when the list changes; the callback's identity is not a reason to report again.
  useEffect(() => {
    onPendingChange?.(pending);
  }, [pending]);
  useEffect(() => {
    if (sending) return;
    const next = queued.current.shift();
    if (next) void deliver(next);
  }, [sending]);

  function send() {
    const body = value.trim();
    if (disabled) return;
    // A file with no words is still a message worth sending — dropping a
    // screenshot into a channel is the common case, not an edge one.
    if (!body && files.length === 0) return;

    // Cleared now, not after the request: the message shows as "Sending…"
    // in the conversation at once (`onPendingChange`), and a field that still
    // held the text would read as though nothing had happened.
    outgoingCount.current += 1;
    const outgoing: Outgoing = {
      key: `outgoing-${outgoingCount.current}`,
      body,
      mentions: resolveMentions(body),
      files,
    };
    // A slash command is not a message, so it never shows as one.
    const command =
      slashCommands && onCommand && files.length === 0 && parseInvocation(body, slashCommands);
    if (!command) {
      const shown = body || files.map((file) => file.name).join(', ');
      setPending((current) => [...current, { key: outgoing.key, body: shown }]);
    }
    setFailure(null);
    setValue('');
    setPicked([]);
    setFiles([]);
    setMentionAt(null);

    if (sending) {
      queued.current.push(outgoing);
      return;
    }
    void deliver(outgoing);
  }

  /** On a failure, everything not yet sent goes back in the box, in order. */
  function restore(failed: Outgoing) {
    const unsent = [failed, ...queued.current.splice(0)];
    // All of it is back in the box, so none of it is on its way any more.
    setPending([]);
    const text = unsent
      .map((item) => item.body)
      .filter(Boolean)
      .join('\n');
    // Anything typed since stays, after what is put back.
    setValue((current) => (current ? `${text}\n${current}` : text));
    setFiles((current) => [...unsent.flatMap((item) => item.files), ...current]);
  }

  async function deliver(outgoing: Outgoing) {
    const { body, mentions, files: attaching } = outgoing;
    setSending(true);
    try {
      // A command is not a message. Only without files: a screenshot with a
      // slash in its caption is a message.
      const invocation =
        slashCommands && onCommand && attaching.length === 0
          ? parseInvocation(body, slashCommands)
          : null;
      if (invocation && onCommand) {
        const result = await onCommand(invocation.command.name, invocation.args);
        if (result?.send) await onSend(result.send, [], []);
      } else {
        await onSend(body || attaching.map((file) => file.name).join(', '), mentions, attaching);
      }
    } catch (error) {
      // Put it back rather than losing what someone typed, and say why.
      restore(outgoing);
      setFailure(`Couldn’t send. ${failureReason(error)} Your message is back in the box.`);
    } finally {
      setPending((current) => current.filter((item) => item.key !== outgoing.key));
      setSending(false);
      field.current?.focus();
    }
  }

  async function schedule(at: Date) {
    const body = value.trim();
    if (!body || files.length > 0 || sending || disabled || !onSchedule) return;

    const mentions = resolveMentions(body);
    // Cleared first, like `send`: the words are now the server's to hold.
    setValue('');
    setPicked([]);
    setMentionAt(null);
    setSending(true);
    try {
      await onSchedule(at, body, mentions);
    } catch {
      // Put it back rather than losing what someone typed.
      setValue(body);
    } finally {
      setSending(false);
      field.current?.focus();
    }
  }

  /**
   * Wrap the selection in a mark.
   *
   * The caret is restored afterwards, in an effect-free `requestAnimationFrame`
   * rather than synchronously: React has not written the new value to the
   * textarea yet when this returns, and setting `selectionStart` before it does
   * puts the caret in the old text.
   */
  function mark(name: MarkName) {
    const field_ = field.current;
    if (!field_ || disabled) return;
    const edit = applyMark(value, field_.selectionStart ?? 0, field_.selectionEnd ?? 0, name);
    setValue(edit.value);
    requestAnimationFrame(() => {
      field_.focus();
      field_.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    });
  }

  function attach(chosen: File[]) {
    if (chosen.length === 0 || disabled) return;
    setFiles((current) => [...current, ...chosen]);
    // Back to the words, as after every other way of adding to a message. Left
    // on the attach control, Enter opened the file picker again instead of
    // sending.
    field.current?.focus();
  }

  /**
   * A screenshot from the clipboard.
   *
   * Copying an image and pressing paste is how most screenshots are shared, and
   * without this the keystroke does nothing at all — the browser puts an image
   * on the clipboard, the textarea ignores it, and people go and find the file
   * on disk instead.
   */
  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = Array.from(event.clipboardData?.files ?? []);
    if (pasted.length === 0) return;
    // Only when there are files. Pasting text must stay a plain paste.
    event.preventDefault();
    attach(pasted);
  }

  function insert(candidate: MentionCandidate) {
    if (mentionAt === null) return;
    const caret = field.current?.selectionStart ?? value.length;
    const before = value.slice(0, mentionAt);
    const after = value.slice(caret);
    const next = `${before}@${candidate.label} ${after}`;

    setValue(next);
    setPicked((current) => [...current, candidate]);
    setMentionAt(null);
    setActiveCandidate(0);
    field.current?.focus();
  }

  /**
   * Type a character at the caret from a toolbar button — `@` or `/` — so the
   * picker it starts opens exactly as if it had been typed.
   */
  function typeAtCaret(text: string) {
    const box = field.current;
    if (!box || disabled) return;
    const start = box.selectionStart ?? value.length;
    const end = box.selectionEnd ?? value.length;
    const needsSpace = text === '@' && start > 0 && !/\s/.test(value[start - 1] ?? ' ');
    const inserted = needsSpace ? ` ${text}` : text;
    const next = value.slice(0, start) + inserted + value.slice(end);
    const caret = start + inserted.length;
    setValue(next);
    const token = readMentionToken(next, caret);
    setMentionAt(token ? token.at : null);
    setActiveCandidate(0);
    if (token) onMentionQuery?.(token.query);
    requestAnimationFrame(() => {
      box.focus();
      box.setSelectionRange(caret, caret);
    });
  }

  function completeCommand(command: SlashCommand) {
    setValue(`/${command.name} `);
    field.current?.focus();
  }

  const pickerId = useId();
  const slashShown = slashOpen && slashMatches.length > 0;
  const listShown = slashShown || (picking && mentionCandidates.length > 0);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // The command list owns the arrows, Tab and Enter while it is open —
    // otherwise Enter sends a half-typed `/sta` as a message.
    if (slashOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashActive((index) => Math.min(index + 1, slashMatches.length - 1));
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashActive((index) => Math.max(index - 1, 0));
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const command = slashMatches[slashActive];
        if (command) completeCommand(command);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }

    // The picker owns the arrows and Enter while it is open, otherwise Enter
    // sends a half-typed `@ad` and the mention is lost.
    if (picking) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveCandidate((index) => Math.min(index + 1, mentionCandidates.length - 1));
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveCandidate((index) => Math.max(index - 1, 0));
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const candidate = mentionCandidates[activeCandidate];
        if (candidate) insert(candidate);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionAt(null);
        return;
      }
    }

    if (
      event.key === 'ArrowUp' &&
      onEditLast &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.altKey &&
      value === '' &&
      files.length === 0
    ) {
      event.preventDefault();
      onEditLast();
      return;
    }

    if (event.metaKey || event.ctrlKey) {
      const shortcut = SHORTCUTS[event.key.toLowerCase()];
      if (shortcut) {
        event.preventDefault();
        mark(shortcut);
        return;
      }
    }

    if (event.key === 'Enter' && !event.shiftKey && !touch) {
      event.preventDefault();
      send();
    }
  }

  /** The `@…` the caret is currently inside, if any. */
  function readMentionToken(text: string, caret: number): { at: number; query: string } | null {
    const upToCaret = text.slice(0, caret);
    const at = upToCaret.lastIndexOf('@');
    if (at === -1) return null;

    // An `@` only starts a mention at a word boundary, so an email address does
    // not turn the rest of a sentence into a picker.
    const before = at === 0 ? ' ' : (upToCaret[at - 1] ?? ' ');
    if (!/\s/.test(before)) return null;

    const query = upToCaret.slice(at + 1);
    if (/\n/.test(query)) return null;
    return { at, query };
  }

  return (
    <div
      className="relative shrink-0 bg-surface px-5 pt-1 pb-1"
      onDragEnter={(event: DragEvent<HTMLDivElement>) => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        setDragDepth((depth) => depth + 1);
      }}
      onDragLeave={() => setDragDepth((depth) => Math.max(0, depth - 1))}
      onDragOver={(event: DragEvent<HTMLDivElement>) => {
        // Without this the browser navigates to the dropped file, which throws
        // away whatever was typed.
        if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
      }}
      onDrop={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragDepth(0);
        attach(Array.from(event.dataTransfer?.files ?? []));
      }}
    >
      {failure ? (
        <p className="px-1 pb-1 text-danger text-sm" role="alert">
          {failure}
        </p>
      ) : null}
      {dragDepth > 0 && !disabled ? (
        <div className="pointer-events-none absolute inset-x-5 inset-y-0 z-20 flex items-center justify-center rounded-xl border-2 border-accent border-dashed bg-accent-subtle/90">
          <span className="font-bold text-accent-subtle-text text-sm">
            Drop to attach to this message
          </span>
        </div>
      ) : null}
      {slashOpen ? (
        <SlashPicker
          id={pickerId}
          active={slashActive}
          commands={slashMatches}
          onHover={setSlashActive}
          onPick={completeCommand}
        />
      ) : null}
      {picking ? (
        <MentionPicker
          id={pickerId}
          candidates={mentionCandidates}
          active={activeCandidate}
          onPick={insert}
          onHover={setActiveCandidate}
        />
      ) : null}

      {files.length > 0 ? (
        <ul className="mb-2 flex flex-wrap gap-2">
          {files.map((file) => (
            <li
              key={`${file.name}:${file.size}`}
              className="flex items-center gap-2 rounded-lg border border-border-subtle bg-surface p-1.5 pr-2 text-xs shadow-xs"
            >
              <Thumbnail file={file} />
              <span className="flex min-w-0 flex-col">
                <span className="max-w-40 truncate font-bold text-primary">{file.name}</span>
                <span className="text-[11px] text-tertiary">{formatBytes(file.size)}</span>
              </span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles((current) => current.filter((f) => f !== file))}
                className="flex size-5 shrink-0 items-center justify-center rounded-full text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-danger"
              >
                <X aria-hidden="true" size={12} weight="bold" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div
        className={cn(
          'flex flex-col rounded-xl border border-border-strong bg-surface shadow-xs',
          'transition-[border-color,box-shadow] duration-fast ease-out',
          'focus-within:border-border-accent focus-within:shadow-[0_0_0_3px_var(--stp-mention-bg)]',
          disabled && 'opacity-60',
        )}
      >
        {/* Formatting on top, as in Slack: it acts on what is being written. */}
        <div className="hidden items-center gap-0.5 rounded-t-xl border-border-subtle border-b bg-sunken px-1.5 py-1 sm:flex">
          {FORMATS.map((format, index) => (
            <span className="flex items-center" key={format.mark}>
              {index === 4 || index === 6 ? (
                <span aria-hidden="true" className="mx-1 h-4 w-px bg-border-default" />
              ) : null}
              <button
                aria-label={format.label}
                className={cn(
                  'group/tool relative flex size-7 shrink-0 items-center justify-center rounded-md text-secondary',
                  'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
                  disabled && 'pointer-events-none opacity-40',
                )}
                onClick={() => mark(format.mark)}
                // Without this the button takes focus on mousedown, the
                // textarea's selection collapses to its start, and pressing
                // Bold with a word selected wraps nothing.
                onMouseDown={(event) => event.preventDefault()}
                title={format.title}
                type="button"
              >
                <format.icon aria-hidden="true" size={16} weight="bold" />
              </button>
            </span>
          ))}
        </div>

        <textarea
          ref={field}
          rows={1}
          value={value}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            setValue(next);
            onTyping?.();

            const token = readMentionToken(next, event.target.selectionStart ?? next.length);
            setMentionAt(token ? token.at : null);
            setActiveCandidate(0);
            if (token) onMentionQuery?.(token.query);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          enterKeyHint={touch ? 'enter' : 'send'}
          placeholder={
            disabled ? 'Join the channel to post' : (placeholder ?? `Message #${channelName}`)
          }
          aria-label={`Message ${channelName}`}
          // A combobox while a list of people or commands is open: the list is
          // announced, and so is each option ↑/↓ moves to.
          aria-autocomplete="list"
          aria-expanded={listShown}
          {...(listShown
            ? {
                'aria-controls': pickerId,
                'aria-activedescendant': `${pickerId}-${slashShown ? slashActive : activeCandidate}`,
              }
            : {})}
          className={cn(
            'max-h-48 min-h-11 w-full resize-none bg-transparent px-3.5 pt-3 pb-1.5 text-message text-primary leading-message',
            'transition-[height] duration-fast ease-out',
            'placeholder:text-tertiary focus:outline-none',
          )}
        />

        {/* The action row: attach, emoji, mention, command — then send. */}
        <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
          <label
            className={cn(
              'group/tool relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full pointer-coarse:size-10',
              'bg-sunken text-secondary transition-colors duration-fast ease-out hover:bg-active hover:text-primary',
              'focus-within:outline-2 focus-within:outline-[var(--stp-focus-ring)]',
              disabled && 'pointer-events-none opacity-40',
            )}
            title="Attach a file"
          >
            <span className="sr-only">Attach a file</span>
            <input
              type="file"
              multiple
              className="sr-only"
              disabled={disabled}
              onChange={(event) => {
                // Read out *before* the input is cleared: the updater runs in a
                // later render, after the line below has emptied the input.
                const chosen = Array.from(event.target.files ?? []);
                // Cleared so picking the same file twice in a row still fires.
                event.target.value = '';
                attach(chosen);
              }}
            />
            <Plus aria-hidden="true" size={16} weight="bold" />
          </label>
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-border-default" />
          <div className="relative">
            <IconButton
              disabled={disabled}
              icon={<Smiley size={18} />}
              label="Insert an emoji"
              onClick={(event) => setEmojiAnchor(emojiAnchor ? null : event.currentTarget)}
              onMouseDown={(event) => event.preventDefault()}
            />
            {emojiAnchor ? (
              <EmojiPicker
                anchor={emojiAnchor}
                onClose={() => setEmojiAnchor(null)}
                onPick={(shortcode) => {
                  setEmojiAnchor(null);
                  typeAtCaret(glyphFor(shortcode));
                }}
              />
            ) : null}
          </div>
          {mentionCandidates.length > 0 || onMentionQuery ? (
            <IconButton
              disabled={disabled}
              icon={<At size={18} />}
              label="Mention someone"
              onClick={() => typeAtCaret('@')}
              onMouseDown={(event) => event.preventDefault()}
            />
          ) : null}
          {slashCommands && slashCommands.length > 0 ? (
            <IconButton
              disabled={disabled || value.length > 0}
              icon={<Lightning size={18} />}
              label="Run a command"
              onClick={() => typeAtCaret('/')}
              onMouseDown={(event) => event.preventDefault()}
            />
          ) : null}

          <span className="flex-1" />

          <div
            className={cn(
              'flex shrink-0 items-center overflow-hidden rounded-lg transition-colors duration-fast',
              canSend ? 'bg-accent text-on-accent' : 'text-tertiary',
            )}
          >
            <button
              type="button"
              onClick={send}
              disabled={!canSend}
              aria-label="Send message"
              title="Send  ↵"
              className={cn(
                'flex h-8 w-9 shrink-0 items-center justify-center pointer-coarse:size-10',
                'transition-[background-color,color,transform] duration-fast ease-out',
                // A press you can feel: the button gives a little under the finger.
                'enabled:hover:bg-accent-hover enabled:active:scale-[.96] disabled:cursor-not-allowed',
              )}
            >
              <PaperPlaneRight aria-hidden="true" size={16} weight="fill" />
            </button>
            {onSchedule ? (
              <>
                <span
                  aria-hidden="true"
                  className={cn('h-5 w-px', canSend ? 'bg-on-accent/30' : 'bg-border-default')}
                />
                <SendLaterMenu
                  disabled={disabled || sending || value.trim().length === 0 || files.length > 0}
                  disabledReason={
                    files.length > 0
                      ? 'A scheduled message cannot carry files yet'
                      : 'Write a message to schedule it'
                  }
                  onPick={(at) => void schedule(at)}
                />
              </>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** What the toolbar offers, in the order a hand reaches for it. */
const FORMATS: Array<{ mark: MarkName; label: string; title: string; icon: Icon }> = [
  { mark: 'bold', label: 'Bold', title: 'Bold  ⌘B', icon: TextB },
  { mark: 'italic', label: 'Italic', title: 'Italic  ⌘I', icon: TextItalic },
  { mark: 'strike', label: 'Strikethrough', title: 'Strikethrough', icon: TextStrikethrough },
  { mark: 'link', label: 'Link', title: 'Link', icon: LinkSimple },
  { mark: 'number', label: 'Numbered list', title: 'Numbered list', icon: ListNumbers },
  { mark: 'bullet', label: 'Bulleted list', title: 'Bulleted list', icon: ListBullets },
  { mark: 'quote', label: 'Quote', title: 'Quote', icon: Quotes },
  { mark: 'code', label: 'Code', title: 'Code', icon: Code },
  { mark: 'codeBlock', label: 'Code block', title: 'Code block', icon: CodeBlock },
];

/** The two marks that have a keystroke everywhere else on the machine. */
const SHORTCUTS: Record<string, MarkName> = { b: 'bold', i: 'italic' };

/**
 * A picture of what is about to be sent, where there is one.
 *
 * An object URL rather than a data URL: it costs nothing to create, and it is
 * revoked when the chip goes away. Skipping this for non-images keeps a 40MB
 * video from being read into memory to draw a 32px square.
 */
function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file.type.startsWith('image/')) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
      setUrl(null);
    };
  }, [file]);

  if (url) {
    return <img alt="" className="size-8 shrink-0 rounded object-cover" src={url} />;
  }

  return (
    <span
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center rounded bg-hover font-black text-[9px] text-secondary"
    >
      {(file.name.split('.').pop() ?? 'file').slice(0, 4).toUpperCase()}
    </span>
  );
}
