import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { COLLAB_FRAGMENT, extractText, parseRoom } from './collab.js';

/**
 * The two pieces of the collaboration server that are ours.
 *
 * Hocuspocus does the syncing, and testing it here would be testing somebody
 * else's library. What is ours is the room name — which decides *whose*
 * workspace a connection is authorized against — and the text mirror, which is
 * what search and the AI read instead of the CRDT.
 */

const WORKSPACE = 'a0000000-0000-4000-8000-000000000ff1';
const DOCUMENT = 'b0000000-0000-4000-8000-000000000ff2';

describe('room names', () => {
  it('reads a workspace and a document out of one', () => {
    expect(parseRoom(`${WORKSPACE}:${DOCUMENT}`)).toEqual({
      workspaceId: WORKSPACE,
      documentId: DOCUMENT,
    });
  });

  it('refuses anything it cannot attribute to one workspace', () => {
    // A room name is chosen by the client. One that parses loosely means
    // something else decides which tenant this connection belongs to, and that
    // decision would happen outside any scope.
    for (const name of [
      '',
      DOCUMENT,
      `${WORKSPACE}:`,
      `:${DOCUMENT}`,
      `${WORKSPACE}:${DOCUMENT}:extra`,
      `not-a-uuid:${DOCUMENT}`,
      `${WORKSPACE}:not-a-uuid`,
      `${WORKSPACE}/${DOCUMENT}`,
    ]) {
      expect(parseRoom(name), name).toBeNull();
    }
  });
});

/** Build a document the way TipTap would, so the mirror is tested on real shape. */
function documentWith(paragraphs: string[]): Y.Doc {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(COLLAB_FRAGMENT);

  for (const text of paragraphs) {
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText(text)]);
    fragment.push([paragraph]);
  }

  return doc;
}

describe('the text mirror', () => {
  it('reads the words out of a document', () => {
    const doc = documentWith(['The gateway holds a capability, not a scope.']);
    expect(extractText(doc)).toBe('The gateway holds a capability, not a scope.');
  });

  it('keeps blocks apart', () => {
    // `toString()` on the fragment would concatenate these, and search would
    // then match a word that spans the join and was never written.
    const doc = documentWith(['first paragraph', 'second paragraph']);
    expect(extractText(doc)).toBe('first paragraph\nsecond paragraph');
  });

  it('carries no markup', () => {
    // The serialisation Yjs gives back is XML. Indexing `<paragraph>` would make
    // every document match a search for it.
    const doc = documentWith(['plain words']);
    const text = extractText(doc);

    expect(text).not.toContain('<');
    expect(text).not.toContain('paragraph>');
  });

  it('gives an empty string for a document nobody has typed in', () => {
    expect(extractText(new Y.Doc())).toBe('');
  });

  it('survives an update applied from stored bytes', () => {
    // The round trip the collaboration server actually performs: bytes out of
    // Postgres, into a fresh document, text back out.
    const original = documentWith(['persisted content']);
    const encoded = Y.encodeStateAsUpdate(original);

    const restored = new Y.Doc();
    Y.applyUpdate(restored, encoded);

    expect(extractText(restored)).toBe('persisted content');
  });

  it('merges two editors before reading', () => {
    // The property a CRDT buys: two people typing without seeing each other
    // converge, and the mirror is taken from the converged document rather than
    // from either half.
    const a = documentWith(['from Ada']);
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

    const fragmentB = b.getXmlFragment(COLLAB_FRAGMENT);
    const second = new Y.XmlElement('paragraph');
    second.insert(0, [new Y.XmlText('from Grace')]);
    fragmentB.push([second]);

    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));

    expect(extractText(a)).toBe('from Ada\nfrom Grace');
  });
});
