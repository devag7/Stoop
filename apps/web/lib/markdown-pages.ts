/**
 * The public pages that have a Markdown version for AI agents.
 *
 * A module with no imports on purpose: `next.config.ts` reads it to build the
 * `/<page>.md` and `Accept: text/markdown` rewrites, and a config file that
 * pulled in the plan catalogue would drag workspace packages into Next's
 * config loader. `lib/site.ts` reads it too, so there is one list.
 */
export const MARKDOWN_PAGES = ['/', '/slack-alternative', '/pricing', '/self-host', '/contact'];

/** `/pricing` → `pricing`; `/` → `index`. The name in `/<name>.md`. */
export function markdownName(path: string): string {
  return path === '/' ? 'index' : path.slice(1);
}
