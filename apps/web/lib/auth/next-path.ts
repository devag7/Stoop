/**
 * Where to send someone after they sign in, confirm their address or come
 * back from GitHub or Google: the path they asked for, if it is one of ours.
 *
 * Only a same-site path is accepted. An open redirect on a sign-in page is how
 * credentials end up posted to somebody else's server, so anything that could
 * leave the site (`//host`, `/\host`, a scheme, a control character) falls
 * back to the default.
 */
export function safeNextPath(raw: string | null | undefined, fallback = '/w'): string {
  if (!raw) return fallback;
  if (!raw.startsWith('/')) return fallback;
  // Browsers treat `//` and `/\` as the start of another host.
  if (raw.startsWith('//') || raw.startsWith('/\\')) return fallback;
  // Tabs and newlines are stripped by URL parsers, turning `/\t/evil` into `//evil`.
  for (let index = 0; index < raw.length; index++) {
    const code = raw.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return fallback;
  }
  return raw;
}
