/**
 * Slash commands: `/status`, `/dnd`, `/shrug`, `/topic`, `/mute`, `/unmute`, `/leave`.
 *
 * Every one of these wraps something the product can already do from a menu; the
 * command is only the faster way to say it, which is why they are all here and
 * none of them needs a server of its own. What is not here is `/remind`: a
 * reminder about free text needs somewhere to keep it, and a note that merely
 * looks like it worked is worse than no command.
 *
 * Kept pure — no React, no requests — so what a keystroke means can be pinned by
 * a test rather than discovered by typing into a channel.
 */

export interface SlashCommand {
  name: string;
  /** Shown after the name in the picker: `[:emoji:] [text]`. */
  args: string;
  description: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: 'status', args: '[:emoji:] [text]', description: 'Set your status — or `clear` it' },
  { name: 'dnd', args: '[30m | 2h | off]', description: 'Pause notifications for a while' },
  { name: 'shrug', args: '[message]', description: 'Append ¯\\_(ツ)_/¯ to your message' },
  { name: 'topic', args: '[new topic]', description: 'Set this channel’s topic' },
  { name: 'mute', args: '', description: 'Mute this channel' },
  { name: 'unmute', args: '', description: 'Unmute this channel' },
  { name: 'leave', args: '', description: 'Leave this channel' },
];

/**
 * Commands matching what has been typed so far, for the picker.
 *
 * Only while the *name* is being typed. Once there is a space the person is
 * writing arguments, and a list still hovering over them is in the way.
 */
export function matchCommands(value: string, available: readonly SlashCommand[]): SlashCommand[] {
  const typed = /^\/([a-z]*)$/i.exec(value);
  if (!typed) return [];
  const prefix = (typed[1] ?? '').toLowerCase();
  return available.filter((command) => command.name.startsWith(prefix));
}

/**
 * Is this message a command, and which?
 *
 * Only for names in `available`. A message that begins with a slash and is not a
 * command — a path, a fraction, `/usr/local/bin` — is a message, and swallowing
 * it as a failed command would lose what someone wrote.
 */
export function parseInvocation(
  value: string,
  available: readonly SlashCommand[],
): { command: SlashCommand; args: string } | null {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(value.trim());
  if (!match) return null;
  const command = available.find((entry) => entry.name === (match[1] ?? '').toLowerCase());
  return command ? { command, args: (match[2] ?? '').trim() } : null;
}

export interface ParsedStatus {
  clear: boolean;
  emoji: string | null;
  text: string | null;
}

/**
 * `/status :palm_tree: on leave` → an emoji and words.
 *
 * The emoji may be a shortcode, resolved by `glyphFor`, or the glyph itself. With
 * no emoji the words stand alone, and `clear` (or nothing at all) removes it.
 */
export function parseStatusArgs(
  args: string,
  glyphFor: (shortcode: string) => string | undefined,
): ParsedStatus {
  const trimmed = args.trim();
  if (!trimmed || /^(clear|off|none)$/i.test(trimmed))
    return { clear: true, emoji: null, text: null };

  const shortcode = /^:([a-z0-9_+-]+):\s*(.*)$/i.exec(trimmed);
  if (shortcode) {
    const emoji = glyphFor((shortcode[1] ?? '').toLowerCase()) ?? null;
    // An unknown shortcode is kept as words rather than dropped: "status: :foo:" is
    // still what they meant to say.
    return emoji
      ? { clear: false, emoji, text: shortcode[2]?.trim() || null }
      : { clear: false, emoji: null, text: trimmed };
  }

  // A leading glyph: anything that is not ASCII, up to the first space.
  const glyph = /^(\P{ASCII}\S*)\s*(.*)$/u.exec(trimmed);
  if (glyph) return { clear: false, emoji: glyph[1] ?? null, text: glyph[2]?.trim() || null };

  return { clear: false, emoji: null, text: trimmed };
}

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/**
 * `/dnd 30m` → a time to pause until; `/dnd off` → null.
 *
 * A bare number is minutes. Anything else is refused with the forms that work,
 * because "nothing happened" is the reply that makes a command feel broken.
 */
export function parseDndArgs(args: string, now: Date): { until: Date | null } | { error: string } {
  const trimmed = args.trim().toLowerCase();
  if (/^(off|clear|resume|stop)$/.test(trimmed)) return { until: null };
  if (!trimmed) return { until: new Date(now.getTime() + UNIT_MS.h) };

  const match = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)?$/.exec(trimmed);
  if (match) {
    const amount = Number(match[1]);
    const unit = (match[2] ?? 'm')[0] as keyof typeof UNIT_MS;
    const ms = amount * UNIT_MS[unit];
    // Capped at a week, like a status: a pause nobody remembers is a missed message.
    if (ms > 7 * UNIT_MS.d)
      return { error: 'You can pause for up to a week. Try /dnd 2h or /dnd off.' };
    if (ms >= 60_000) return { until: new Date(now.getTime() + ms) };
  }
  return { error: 'Try /dnd 30m, /dnd 2h, or /dnd off.' };
}
