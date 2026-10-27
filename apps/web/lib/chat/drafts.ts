/**
 * Unsent message drafts, kept in this browser.
 *
 * `localStorage` rather than the server, deliberately: an unsent draft is
 * private, half-finished and frequently abandoned, and putting it in the database
 * would make it visible to backups and admins and turn every keystroke into a
 * write. The cost of the choice is that a draft does not follow you between
 * devices — which the "Drafts" list says out loud instead of pretending.
 *
 * All access is guarded: a private window, cleared site data or a browser set to
 * block storage all make `localStorage` throw, and a composer or a page that
 * will not render because it could not read a draft is worse than one with none.
 */

const PREFIX = 'stp:draft:';

/** The storage key for one composer's draft — `channel:<id>` or `thread:<id>`. */
export function draftStorageKey(key: string): string {
  return `${PREFIX}${key}`;
}

export interface Draft {
  /** `channel:<id>` or `thread:<id>`, as the composer names it. */
  key: string;
  kind: 'channel' | 'thread';
  id: string;
  body: string;
}

/** Every draft with something in it. Empty when storage is unavailable. */
export function listDrafts(): Draft[] {
  try {
    const drafts: Draft[] = [];
    for (let index = 0; index < window.localStorage.length; index++) {
      const storageKey = window.localStorage.key(index);
      if (!storageKey?.startsWith(PREFIX)) continue;
      const key = storageKey.slice(PREFIX.length);
      const [kind, ...rest] = key.split(':');
      const body = window.localStorage.getItem(storageKey) ?? '';
      if ((kind !== 'channel' && kind !== 'thread') || !body.trim()) continue;
      drafts.push({ key, kind, id: rest.join(':'), body });
    }
    return drafts;
  } catch {
    return [];
  }
}

export function removeDraft(key: string): void {
  try {
    window.localStorage.removeItem(draftStorageKey(key));
    // `storage` events fire only in *other* tabs; tell this one's listeners too.
    window.dispatchEvent(new Event('stp:drafts-changed'));
  } catch {
    // Nothing to remove, or nowhere to remove it from.
  }
}

/** Subscribe to drafts changing, here or in another tab. Returns the unsubscribe. */
export function onDraftsChanged(listener: () => void): () => void {
  window.addEventListener('storage', listener);
  window.addEventListener('stp:drafts-changed', listener);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener('stp:drafts-changed', listener);
  };
}
