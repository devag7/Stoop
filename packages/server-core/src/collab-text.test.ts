import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { COLLAB_FRAGMENT, extractText } from './collab-text.js';

/**
 * The text mirror: what search and the AI read instead of the CRDT. Used by the
 * in-process collaboration server (self-host) and by the endpoint the edge
 * saves documents through (hosted), so both index the same words.
 */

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
