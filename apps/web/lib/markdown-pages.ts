/**
 * The public pages that have a Markdown version for AI agents.
 *
 * `lib/site.ts` reads it. `next.config.ts` keeps its own copy for the
 * `/<page>.md` and `Accept: text/markdown` rewrites, because the config may
 * import nothing local (see the note there); `next-config.test.ts` keeps the
 * two equal.
 */
export const MARKDOWN_PAGES = ['/', '/slack-alternative', '/pricing', '/self-host', '/contact'];

/** `/pricing` → `pricing`; `/` → `index`. The name in `/<name>.md`. */
export function markdownName(path: string): string {
  return path === '/' ? 'index' : path.slice(1);
}
