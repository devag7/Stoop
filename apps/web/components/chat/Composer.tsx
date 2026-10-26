'use client';

import { type MentionCandidate, MentionPicker } from '@/components/chat/MentionPicker';
import { SendLaterMenu } from '@/components/chat/SendLaterMenu';
import { SlashPicker } from '@/components/chat/SlashPicker';
import { draftStorageKey } from '@/lib/chat/drafts';
import { type SlashCommand, matchCommands, parseInvocation } from '@/lib/chat/slash-commands';
import { formatBytes } from '@/lib/files';
import { type MarkName, applyMark } from '@/lib/rich-text';
import { cn } from '@sprintwire/ui';
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/** A mention, resolved at send time so the inbox never re-parses a body. */
export interface ComposedMention {
  type: 'user' | 'team' | 'work_item';
  id: string;
  offset: number;
  length: number;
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
  onSchedule,
  onEditLast,
  slashCommands,
  onCommand,
  onTyping,
  mentionCandidates = [],
  onMentionQuery,
}: {
  channelName: string;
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
  const [picked, setPicked] = useState<MentionCandidate[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [mentionAt, setMentionAt] = useState<number | null>(null);
  // Depth rather than a boolean: dragging over a child fires `dragleave` on the
  // parent, and a boolean flickers the overlay off halfway across the box.
  const [dragDepth, setDragDepth] = useState(0);
  const [activeCandidate, setActiveCandidate] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);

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
      window.dispatchEvent(new Event('sw:drafts-changed'));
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

  async function send() {
    const body = value.trim();
    // A file with no words is still a message worth sending — dropping a
    // screenshot into a channel is the common case, not an edge one.
    if ((!body && files.length === 0) || sending || disabled) return;

    // A command is not a message. Only without files: a screenshot with a slash in
    // its caption is a message.
    const invocation =
      slashCommands && onCommand && files.length === 0
        ? parseInvocation(body, slashCommands)
        : null;
    if (invocation && onCommand) {
      setValue('');
      setSending(true);
      try {
        const result = await onCommand(invocation.command.name, invocation.args);
        if (result?.send) await onSend(result.send, [], []);
      } catch {
        // Put it back rather than losing what someone typed.
        setValue(body);
      } finally {
        setSending(false);
        field.current?.focus();
      }
      return;
    }

    const mentions = resolveMentions(body);

    // Cleared before the await, not after. The optimistic write puts the
    // message on screen immediately, and a field that still held the text
    // would read as though nothing had happened.
    const attaching = files;
    setValue('');
    setPicked([]);
    setFiles([]);
    setMentionAt(null);
    setSending(true);
    try {
      await onSend(body || attaching.map((file) => file.name).join(', '), mentions, attaching);
    } catch {
      // Put it back rather than losing what someone typed.
      setValue(body);
      setFiles(attaching);
    } finally {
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

  function completeCommand(command: SlashCommand) {
    setValue(`/${command.name} `);
    field.current?.focus();
  }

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

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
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
      className="relative shrink-0 bg-surface px-5 pt-1 pb-5"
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
      {dragDepth > 0 && !disabled ? (
        <div className="pointer-events-none absolute inset-x-5 inset-y-0 z-20 flex items-center justify-center rounded-xl border-2 border-accent border-dashed bg-accent-subtle/90">
          <span className="font-bold text-accent-subtle-text text-sm">
            Drop to attach to this message
          </span>
        </div>
      ) : null}
      {slashOpen ? (
        <SlashPicker
          active={slashActive}
          commands={slashMatches}
          onHover={setSlashActive}
          onPick={completeCommand}
        />
      ) : null}
      {picking ? (
        <MentionPicker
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
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div
        className={cn(
          'flex flex-col overflow-hidden rounded-lg border border-border-strong bg-surface',
          'transition-colors duration-fast ease-out focus-within:border-secondary',
          disabled && 'opacity-60',
        )}
      >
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
          placeholder={disabled ? 'Join the channel to post' : `Message #${channelName}`}
          aria-label={`Message ${channelName}`}
          className={cn(
            'max-h-40 min-h-6 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[15px] text-primary',
            'placeholder:text-tertiary focus:outline-none',
          )}
        />

        {/* The toolbar under the text, as in Slack: formatting and attach on the
            left, send on the right. */}
        <div className="flex items-center gap-1 px-2 pb-2">
          <div className="flex items-center gap-0.5 pr-1">
            {FORMATS.map((format) => (
              <button
                aria-label={format.label}
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-md text-tertiary',
                  'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
                  disabled && 'pointer-events-none opacity-40',
                )}
                key={format.mark}
                onClick={() => mark(format.mark)}
                // Without this the button takes focus on mousedown, the
                // textarea's selection collapses to its start, and pressing
                // Bold with a word selected wraps nothing — it inserts `**` at
                // the beginning of the message instead.
                onMouseDown={(event) => event.preventDefault()}
                title={format.title}
                type="button"
              >
                {format.glyph}
              </button>
            ))}
          </div>
          <span aria-hidden="true" className="mr-0.5 h-4 w-px bg-border-subtle" />

          <label
            className={cn(
              'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md',
              'text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-secondary',
              disabled && 'pointer-events-none opacity-40',
            )}
          >
            <span className="sr-only">Attach a file</span>
            <input
              type="file"
              multiple
              className="sr-only"
              disabled={disabled}
              onChange={(event) => {
                // Read out *before* the input is cleared. The state updater is a
                // closure that runs during a later render, and reading
                // `event.target.files` inside it would read the input after the
                // line below has emptied it — the chip never appears and the file
                // is silently dropped.
                const chosen = Array.from(event.target.files ?? []);
                // Cleared so picking the same file twice in a row still fires a
                // change event.
                event.target.value = '';
                setFiles((current) => [...current, ...chosen]);
              }}
            />
            <ClipIcon />
          </label>

          <span className="flex-1" />

          <div className="flex shrink-0 items-center">
            <button
              type="button"
              onClick={() => void send()}
              disabled={disabled || sending || (value.trim().length === 0 && files.length === 0)}
              aria-label="Send message"
              className={cn(
                'flex h-7 shrink-0 items-center justify-center',
                onSchedule ? 'w-7 rounded-l-md' : 'w-7 rounded-md',
                'bg-accent text-on-accent transition-colors duration-fast ease-out',
                // Green only when there is something to send; otherwise a quiet
                // outline of the button, the way Slack's send arrow sits greyed out.
                'disabled:cursor-not-allowed disabled:bg-transparent disabled:text-tertiary',
              )}
            >
              <SendIcon />
            </button>
            {onSchedule ? (
              <SendLaterMenu
                disabled={disabled || sending || value.trim().length === 0 || files.length > 0}
                disabledReason={
                  files.length > 0
                    ? 'A scheduled message cannot carry files yet'
                    : 'Write a message to schedule it'
                }
                onPick={(at) => void schedule(at)}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** What the toolbar offers, in the order a hand reaches for it. */
const FORMATS: Array<{ mark: MarkName; label: string; title: string; glyph: React.ReactNode }> = [
  {
    mark: 'bold',
    label: 'Bold',
    title: 'Bold  ⌘B',
    glyph: <span className="font-black text-xs">B</span>,
  },
  {
    mark: 'italic',
    label: 'Italic',
    title: 'Italic  ⌘I',
    glyph: <span className="font-serif text-xs italic">I</span>,
  },
  {
    mark: 'strike',
    label: 'Strikethrough',
    title: 'Strikethrough',
    glyph: <span className="text-xs line-through">S</span>,
  },
  {
    mark: 'code',
    label: 'Code',
    title: 'Code',
    glyph: <span className="font-mono text-[11px]">{'<>'}</span>,
  },
  {
    mark: 'codeBlock',
    label: 'Code block',
    title: 'Code block',
    glyph: <span className="font-mono text-[11px]">{'{ }'}</span>,
  },
  {
    mark: 'quote',
    label: 'Quote',
    title: 'Quote',
    glyph: <span className="font-black text-xs">&rdquo;</span>,
  },
  {
    mark: 'bullet',
    label: 'Bulleted list',
    title: 'Bulleted list',
    glyph: <span className="text-xs">&bull;</span>,
  },
];

/** The two marks that have a keystroke everywhere else on the machine. */
const SHORTCUTS: Record<string, MarkName> = { b: 'bold', i: 'italic' };

function ClipIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M11 6.5 6.6 10.9a2.4 2.4 0 0 1-3.4-3.4l4.6-4.6a1.6 1.6 0 0 1 2.3 2.3L5.5 9.8a.8.8 0 0 1-1.1-1.1l4-4" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 7h9M7.5 3.5 11 7l-3.5 3.5" />
    </svg>
  );
}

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
