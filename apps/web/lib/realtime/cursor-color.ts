/**
 * A stable colour per person, for their caret in a document and their pointer
 * on a board.
 *
 * Fixed hues rather than a random one: two random colours land next to each
 * other often enough to be confusing, and a caret that changes colour on every
 * reload reads as a different person. One function serves both places so a
 * person is the same colour wherever they show up.
 *
 * These are identity colours handed to the editor and to inline styles, not
 * theme colours — they do not change with light and dark, so they are not
 * tokens.
 */
const CURSOR_COLORS = ['#c2703f', '#3f7dc2', '#3fa06b', '#8b5cc7', '#c74d6b', '#b08a2e'] as const;

export function cursorColorFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return CURSOR_COLORS[hash % CURSOR_COLORS.length] ?? CURSOR_COLORS[0];
}
