/**
 * Which section of the app a path belongs to.
 *
 * Lifted out of the shell so it can be tested: it is pure, it decides which
 * rail item lights up, and it had a bug that no amount of looking at the
 * component would have shown.
 */

export type ModeKey = 'home' | 'dms' | 'activity' | 'agents';

/**
 * The first path segment after the workspace, matched whole.
 *
 * A `startsWith(`${base}/i`)` test once matched `/inbox` as well as the route
 * it was written for, and because that branch was tested first the Inbox rail
 * item could never light up. A prefix test on a path is a prefix test on every
 * longer path that shares it, and every route added afterwards is another
 * chance for two of them to collide in silence.
 */
export function sectionOf(pathname: string, base: string): string {
  if (!pathname.startsWith(`${base}/`)) return '';
  return pathname.slice(base.length + 1).split(/[/?#]/)[0] ?? '';
}

export function modeFor(pathname: string, base: string): ModeKey {
  switch (sectionOf(pathname, base)) {
    // Channels live under Home, as in Slack. A direct conversation is also a
    // `/c/` route; the shell knows which channels are direct and lights DMs for
    // those, because the path alone cannot tell them apart.
    case 'c':
      return 'home';
    case 'dms':
      return 'dms';
    case 'inbox':
      return 'activity';
    case 'settings':
      // Your profile, and Teams, are not agent settings. It lives under
      // `/settings` because that is where the route belongs, and under Home in
      // the rail because that is where a person looks for it — the two do not
      // have to agree, and making them agree would mean either a worse address
      // or a worse menu.
      return pathname.startsWith(`${base}/settings/profile`) ||
        pathname.startsWith(`${base}/settings/teams`) ||
        pathname.startsWith(`${base}/settings/people`) ||
        pathname.startsWith(`${base}/settings/workspace`) ||
        pathname.startsWith(`${base}/settings/new-workspace`)
        ? 'home'
        : 'agents';
    case 'assistant':
      return 'agents';
    default:
      return 'home';
  }
}
