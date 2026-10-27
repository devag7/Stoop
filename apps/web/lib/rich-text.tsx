import { Fragment, type ReactNode } from 'react';

/**
 * The small amount of formatting a chat message is allowed to carry.
 *
 * Written here rather than taken from a markdown library, for two reasons. The
 * first is the obvious one: a full markdown renderer turns a message into a
 * document — headings, tables, images by URL — and a channel where one person
 * can post an `<h1>` is a channel where somebody does.
 *
 * The second is safety. This never produces HTML. It walks the text and returns
 * React elements, so there is no `dangerouslySetInnerHTML` anywhere on the path
 * from what somebody typed to what everybody else sees, and a message
 * containing `<script>` is a message containing the characters `<script>`.
 *
 * The marks are the ones Slack uses, because that is what people's hands
 * already do:
 *
 *   *bold*   _italic_   ~strike~   `code`   ```block```
 *   > quote     - bullet     1. numbered
 *
 * Anything unmatched stays as the characters that were typed. A stray asterisk
 * is far more common than an unclosed bold, and eating it would be the tool
 * corrupting what somebody wrote.
 */

/**
 * Someone a message mentions, as the reader should see them highlighted.
 *
 * `labels` are the spellings to recognise after an `@`: the full name and the
 * first name, because people type "@Ada" as often as "@Ada Lovelace". `self`
 * marks the reader, whose mentions get the warm pill.
 */
export interface Mentioned {
  labels: string[];
  self?: boolean;
}

export interface RichTextProps {
  body: string;
  className?: string;
  /** Who this message mentions. Only these are highlighted, never a bare `@word`. */
  mentions?: Mentioned[];
}

export function RichText({ body, className, mentions }: RichTextProps) {
  return <div className={className}>{renderBlocks(body, mentionMatcher(mentions))}</div>;
}

interface Matcher {
  pattern: RegExp;
  self: Set<string>;
}

/**
 * One regex for every spelling of every mentioned person, longest first so
 * "@Ada Lovelace" wins over "@Ada". Built from the message's own resolved
 * mentions, so an `@` in front of a word that was not a mention stays text.
 */
function mentionMatcher(mentions: Mentioned[] | undefined): Matcher | null {
  if (!mentions || mentions.length === 0) return null;
  const self = new Set<string>();
  const labels: string[] = [];
  for (const mention of mentions) {
    for (const label of mention.labels) {
      const clean = label.trim();
      if (!clean) continue;
      labels.push(clean);
      if (mention.self) self.add(clean.toLowerCase());
    }
  }
  if (labels.length === 0) return null;
  const alternatives = [...new Set(labels)]
    .sort((a, b) => b.length - a.length)
    .map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return {
    pattern: new RegExp(
      `@(${alternatives.join('|')}|everyone|channel|here)(?![\\p{L}\\p{N}])`,
      'giu',
    ),
    self,
  };
}

/* -------------------------------------------------------------------------- */
/*  Blocks                                                                     */
/* -------------------------------------------------------------------------- */

type Block =
  | { kind: 'code'; text: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'bullets'; items: string[] }
  | { kind: 'numbers'; items: string[] }
  | { kind: 'text'; lines: string[] };

/** Split a body into blocks, then render each one. */
function renderBlocks(body: string, mentions: Matcher | null): ReactNode {
  const blocks = readBlocks(body);

  return blocks.map((block, index) => {
    const key = `${block.kind}:${index}`;

    if (block.kind === 'code') {
      return (
        <pre
          className="my-1 overflow-x-auto rounded-md border border-border-subtle bg-sunken p-2.5 font-mono text-[12.5px] text-primary leading-relaxed"
          key={key}
        >
          <code>{block.text}</code>
        </pre>
      );
    }

    if (block.kind === 'quote') {
      return (
        <blockquote
          className="my-1 border-border-default border-l-2 pl-2.5 text-secondary"
          key={key}
        >
          {block.lines.map((line, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: these lists are derived fresh from one immutable string on every render and never reorder or splice, and their items are lines of prose with no id and no uniqueness — two identical bullets are ordinary.
            <p key={`${key}:${at}`}>{renderInline(line, mentions)}</p>
          ))}
        </blockquote>
      );
    }

    if (block.kind === 'bullets') {
      return (
        <ul className="my-1 list-disc pl-5" key={key}>
          {block.items.map((item, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: these lists are derived fresh from one immutable string on every render and never reorder or splice, and their items are lines of prose with no id and no uniqueness — two identical bullets are ordinary.
            <li key={`${key}:${at}`}>{renderInline(item, mentions)}</li>
          ))}
        </ul>
      );
    }

    if (block.kind === 'numbers') {
      return (
        <ol className="my-1 list-decimal pl-5" key={key}>
          {block.items.map((item, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: these lists are derived fresh from one immutable string on every render and never reorder or splice, and their items are lines of prose with no id and no uniqueness — two identical bullets are ordinary.
            <li key={`${key}:${at}`}>{renderInline(item, mentions)}</li>
          ))}
        </ol>
      );
    }

    // Plain text keeps its own line breaks — a message written as three lines
    // is read as three lines.
    return (
      <p className="whitespace-pre-wrap break-words" key={key}>
        {block.lines.map((line, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: these lists are derived fresh from one immutable string on every render and never reorder or splice, and their items are lines of prose with no id and no uniqueness — two identical bullets are ordinary.
          <Fragment key={`${key}:${at}`}>
            {at > 0 ? '\n' : null}
            {renderInline(line, mentions)}
          </Fragment>
        ))}
      </p>
    );
  });
}

function readBlocks(body: string): Block[] {
  const out: Block[] = [];
  const lines = body.split('\n');
  let at = 0;

  while (at < lines.length) {
    const line = lines[at] ?? '';

    // A fenced block runs to its closing fence, or to the end of the message
    // when somebody never closed it.
    if (line.trimStart().startsWith('```')) {
      const collected: string[] = [];
      at += 1;
      while (at < lines.length && !(lines[at] ?? '').trimStart().startsWith('```')) {
        collected.push(lines[at] ?? '');
        at += 1;
      }
      at += 1;
      out.push({ kind: 'code', text: collected.join('\n') });
      continue;
    }

    if (line.startsWith('> ')) {
      const collected: string[] = [];
      while (at < lines.length && (lines[at] ?? '').startsWith('> ')) {
        collected.push((lines[at] ?? '').slice(2));
        at += 1;
      }
      out.push({ kind: 'quote', lines: collected });
      continue;
    }

    if (/^[-*•]\s+/.test(line)) {
      const collected: string[] = [];
      while (at < lines.length && /^[-*•]\s+/.test(lines[at] ?? '')) {
        collected.push((lines[at] ?? '').replace(/^[-*•]\s+/, ''));
        at += 1;
      }
      out.push({ kind: 'bullets', items: collected });
      continue;
    }

    if (/^\d+[.)]\s+/.test(line)) {
      const collected: string[] = [];
      while (at < lines.length && /^\d+[.)]\s+/.test(lines[at] ?? '')) {
        collected.push((lines[at] ?? '').replace(/^\d+[.)]\s+/, ''));
        at += 1;
      }
      out.push({ kind: 'numbers', items: collected });
      continue;
    }

    const collected: string[] = [];
    while (at < lines.length) {
      const next = lines[at] ?? '';
      if (
        next.trimStart().startsWith('```') ||
        next.startsWith('> ') ||
        /^[-*•]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next)
      ) {
        break;
      }
      collected.push(next);
      at += 1;
    }
    out.push({ kind: 'text', lines: collected });
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/*  Inline                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Code first, deliberately.
 *
 * Inside backticks nothing else is a mark — `*not bold*` is how somebody shows
 * what an asterisk does, and a renderer that formats it has destroyed the one
 * message that was about formatting.
 *
 * Italics need a word boundary on both sides, as they do in Slack. Without it
 * every pair of underscores is a mark, and `snake_case_name` renders as
 * "snake" + *case* + "name" with the underscores gone — the one kind of text a
 * work tool is full of. A backslash before the first underscore also opts out,
 * which is how `¯\_(ツ)_/¯` survives.
 */
const INLINE =
  /(`[^`\n]+`)|(\*[^*\n]+\*)|((?<![\p{L}\p{N}_\\])_[^_\n]+_(?![\p{L}\p{N}_]))|(~[^~\n]+~)|(https?:\/\/[^\s<>]+)/gu;

function renderInline(text: string, mentions: Matcher | null = null): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  let index = 0;
  const plain = (chunk: string) => {
    if (!mentions) {
      parts.push(chunk);
      return;
    }
    parts.push(...highlightMentions(chunk, mentions, `m${index++}`));
  };

  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > last) plain(text.slice(last, start));
    const token = match[0];
    const key = `i${index++}`;

    if (token.startsWith('`')) {
      parts.push(
        <code
          className="rounded border border-border-subtle bg-sunken px-1 py-px font-mono text-[12.5px] text-primary"
          key={key}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*')) {
      parts.push(<strong key={key}>{token.slice(1, -1)}</strong>);
    } else if (token.startsWith('_')) {
      parts.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('~')) {
      parts.push(
        <s className="text-secondary" key={key}>
          {token.slice(1, -1)}
        </s>,
      );
    } else {
      // `noreferrer` because a link in a message came from a person, and the
      // page it opens has no business knowing which conversation sent them.
      parts.push(
        <a
          className="text-link hover:underline"
          href={token}
          key={key}
          rel="noreferrer noopener"
          target="_blank"
        >
          {token}
        </a>,
      );
    }

    last = start + token.length;
  }

  if (last < text.length) plain(text.slice(last));
  return parts;
}

/**
 * Mentions inside a run of plain text, as pills: blue for anyone, warm for the
 * reader. Never inside code, a link or a mark — `highlightMentions` only ever
 * sees the text between them.
 */
function highlightMentions(text: string, mentions: Matcher, prefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(mentions.pattern)) {
    const start = match.index ?? 0;
    if (start > last) out.push(text.slice(last, start));
    const label = match[1] ?? '';
    const broadcast = /^(everyone|channel|here)$/i.test(label);
    const self = broadcast || mentions.self.has(label.toLowerCase());
    out.push(
      <span
        className={
          self
            ? 'rounded-sm bg-mention-self-bg px-0.5 font-medium text-mention-self'
            : 'rounded-sm bg-mention-bg px-0.5 font-medium text-mention'
        }
        key={`${prefix}:${index++}`}
      >
        {match[0]}
      </span>,
    );
    last = start + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/* -------------------------------------------------------------------------- */
/*  Writing it                                                                 */
/* -------------------------------------------------------------------------- */

export type MarkName =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'codeBlock'
  | 'quote'
  | 'bullet'
  | 'number'
  | 'link';

const WRAPPERS: Record<'bold' | 'italic' | 'strike' | 'code', string> = {
  bold: '*',
  italic: '_',
  strike: '~',
  code: '`',
};

export interface Edit {
  value: string;
  /** Where the caret goes afterwards, so typing can continue uninterrupted. */
  selectionStart: number;
  selectionEnd: number;
}

/**
 * Apply a mark to a selection, the way a toolbar button does.
 *
 * Toggling: a selection that is already wrapped in the mark has it removed,
 * because the second press of a bold button is how anybody undoes the first.
 */
export function applyMark(value: string, start: number, end: number, mark: MarkName): Edit {
  const selected = value.slice(start, end);

  if (mark === 'codeBlock') {
    const body = selected || 'code';
    const next = `${value.slice(0, start)}\`\`\`\n${body}\n\`\`\`${value.slice(end)}`;
    return { value: next, selectionStart: start + 4, selectionEnd: start + 4 + body.length };
  }

  if (mark === 'quote' || mark === 'bullet') {
    const prefix = mark === 'quote' ? '> ' : '- ';
    // From the start of the line, so the marker lands where the line begins
    // rather than in the middle of a word.
    const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const body = value.slice(lineStart, end) || '';
    const marked = body
      .split('\n')
      .map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : `${prefix}${line}`))
      .join('\n');
    const next = value.slice(0, lineStart) + marked + value.slice(end);
    return {
      value: next,
      selectionStart: lineStart,
      selectionEnd: lineStart + marked.length,
    };
  }

  if (mark === 'number') {
    // Numbered from 1 on each line of the selection; pressing it again on a
    // numbered list takes the numbers off.
    const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const lines = (value.slice(lineStart, end) || '').split('\n');
    const numbered = lines.every((line) => /^\d+[.)]\s/.test(line));
    const marked = lines
      .map((line, index) => (numbered ? line.replace(/^\d+[.)]\s/, '') : `${index + 1}. ${line}`))
      .join('\n');
    const next = value.slice(0, lineStart) + marked + value.slice(end);
    return { value: next, selectionStart: lineStart, selectionEnd: lineStart + marked.length };
  }

  if (mark === 'link') {
    const body = selected || 'https://';
    const next = value.slice(0, start) + body + value.slice(end);
    return { value: next, selectionStart: start, selectionEnd: start + body.length };
  }

  const wrapper = WRAPPERS[mark];
  const already = selected.length > 1 && selected.startsWith(wrapper) && selected.endsWith(wrapper);

  if (already) {
    const stripped = selected.slice(wrapper.length, -wrapper.length);
    const next = value.slice(0, start) + stripped + value.slice(end);
    return { value: next, selectionStart: start, selectionEnd: start + stripped.length };
  }

  const body = selected || '';
  const next = `${value.slice(0, start)}${wrapper}${body}${wrapper}${value.slice(end)}`;
  return {
    value: next,
    selectionStart: start + wrapper.length,
    selectionEnd: start + wrapper.length + body.length,
  };
}
