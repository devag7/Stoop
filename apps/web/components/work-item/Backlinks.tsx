'use client';

import { trpc } from '@/lib/trpc';
import Link from 'next/link';

/**
 * The documents that link to this task — by title, and nothing else.
 *
 * `document.backlinks` also returns `context`, the sentence around the link. It
 * is deliberately not shown. That is an excerpt of a document, placed on a page
 * whose audience is whoever can see the task, and documents are never previewed
 * outside themselves: you open the page or you learn nothing (see
 * `DocumentList`).
 *
 * Renders nothing when no document mentions the task, which is most of them.
 */
export function Backlinks({
  workspaceId,
  workspaceSlug,
  workItemId,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  workItemId: string;
}) {
  const backlinks = trpc.document.backlinks.useQuery(
    { workspaceId, targetType: 'work_item', targetId: workItemId, limit: 50 },
    { enabled: Boolean(workspaceId) },
  );

  // A document that links to the task twice is still one document.
  const seen = new Set<string>();
  const documents = (backlinks.data?.backlinks ?? []).filter((row) => {
    if (seen.has(row.documentId)) return false;
    seen.add(row.documentId);
    return true;
  });

  if (documents.length === 0) return null;

  return (
    <section className="border-border-subtle border-b px-4 py-3">
      <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">Mentioned in</h2>
      <ul className="mt-2 flex flex-col gap-0.5">
        {documents.map((row) => (
          <li key={row.documentId}>
            <Link
              className="flex items-center gap-2 rounded-md px-1.5 py-1 text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
              href={`/w/${workspaceSlug}/d/${row.documentId}`}
            >
              <span aria-hidden="true" className="text-tertiary">
                {row.icon ?? '¶'}
              </span>
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
