/**
 * Shared pieces of the keyboard story.
 *
 * The sheet that lists every shortcut can be opened from the keyboard (⌘/ or
 * `?`) and from the user menu. The menu lives in another component tree, so it
 * asks through a window event rather than threading a setter through the shell.
 */

export const OPEN_SHORTCUTS = 'stoop:open-shortcuts';

export function openShortcuts(): void {
  window.dispatchEvent(new Event(OPEN_SHORTCUTS));
}

/**
 * Whether a key press is someone typing rather than commanding.
 *
 * `?` is a shortcut only outside text: in the composer it is a question mark.
 */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = (target as HTMLInputElement).type;
  return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(
    type,
  );
}

/**
 * The next conversation in the sidebar's order for Alt+↑/↓, wrapping at the
 * ends. With `unreadOnly`, only conversations with something new count
 * (Alt+Shift+↑/↓), and there may be none.
 */
export function stepConversation<T extends { id: string; hasUnread: boolean }>(
  order: readonly T[],
  currentId: string | undefined,
  direction: 1 | -1,
  unreadOnly = false,
): T | undefined {
  const candidates = unreadOnly
    ? order.filter((item) => item.hasUnread && item.id !== currentId)
    : order;
  if (candidates.length === 0) return undefined;
  const here = order.findIndex((item) => item.id === currentId);
  if (!unreadOnly) {
    if (here === -1) return direction === 1 ? candidates[0] : candidates[candidates.length - 1];
    return candidates[(here + direction + candidates.length) % candidates.length];
  }
  // Unread: the first one after (or before) where you are, in sidebar order.
  const ranked = candidates
    .map((item) => ({ item, at: order.indexOf(item) }))
    .sort((a, b) => a.at - b.at);
  if (direction === 1) {
    return (ranked.find((entry) => entry.at > here) ?? ranked[0])?.item;
  }
  return ([...ranked].reverse().find((entry) => entry.at < here) ?? ranked[ranked.length - 1])
    ?.item;
}
