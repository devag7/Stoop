import * as Y from 'yjs';

/**
 * The Yjs field TipTap keeps a document in.
 *
 * Both ends have to agree, and neither can discover it: an editor bound to
 * `default` and a server reading `content` see two empty documents and no error.
 */
export const COLLAB_FRAGMENT = 'default';

/**
 * The document as plain text, for search and embeddings.
 *
 * Walks the shared fragment rather than calling `toString()`, which returns the
 * XML serialisation — tags and all — and would put `<paragraph>` into the search
 * index. Block boundaries become newlines so that two paragraphs do not
 * concatenate into a word that was never written.
 *
 * Lossy on purpose. Nothing reconstructs a document from this.
 */
export function extractText(doc: Y.Doc): string {
  const fragment = doc.getXmlFragment(COLLAB_FRAGMENT);
  const lines: string[] = [];

  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlText) {
      const current = lines.length > 0 ? lines[lines.length - 1] : undefined;
      lines[lines.length > 0 ? lines.length - 1 : 0] = `${current ?? ''}${node.toString()}`;
      return;
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      // A new block starts a new line. Inline marks are elements too, so only
      // the ones that are actually blocks should break — but erring towards more
      // newlines costs a search index nothing and a wrong join costs it a word.
      if (node instanceof Y.XmlElement) lines.push('');
      for (const child of node.toArray()) walk(child as Y.XmlElement | Y.XmlText);
    }
  };

  walk(fragment);

  return lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}
