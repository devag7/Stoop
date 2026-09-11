'use client';

import { trpc } from '@/lib/trpc';
import Link from 'next/link';
import { useState } from 'react';

/**
 * The documents linked to this task — by title, and nothing else.
 *
 * `document.backlinks` also returns `context`, the sentence around the link. It
 * is deliberately not shown. That is an excerpt of a document, placed on a page
 * whose audience is whoever can see the task, and documents are never previewed
 * outside themselves: you open the page or you learn nothing (see
 * `DocumentList`).
 *
 * A link can be made from here too. Until now the only way to connect a spec
 * to the task it specifies was to mention the task inside the document, which
 * nobody reading the task could do. The picker lists titles only, for the same
 * reason as above.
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
  const utils = trpc.useUtils();
  const enabled = Boolean(workspaceId);
  const [picking, setPicking] = useState(false);

  const backlinks = trpc.document.backlinks.useQuery(
    { workspaceId, targetType: 'work_item', targetId: workItemId, limit: 50 },
    { enabled },
  );
  // Only fetched once somebody asks to link one; most task pages never do.
  const all = trpc.document.list.useQuery({ workspaceId }, { enabled: enabled && picking });

  const refresh = () =>
    utils.document.backlinks.invalidate({ targetType: 'work_item', targetId: workItemId });
  const link = trpc.document.link.useMutation({
    onSuccess: async () => {
      setPicking(false);
      await refresh();
    },
  });
  const unlink = trpc.document.unlink.useMutation({ onSuccess: refresh });
  const error = link.error ?? unlink.error;

  // A document that links to the task twice is still one document.
  const seen = new Set<string>();
  const documents = (backlinks.data?.backlinks ?? []).filter((row) => {
    if (seen.has(row.documentId)) return false;
    seen.add(row.documentId);
    return true;
  });
  const linkable = (all.data?.documents ?? []).filter((document) => !seen.has(document.id));

  return (
    <section className="border-border-subtle border-b px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">Documents</h2>
        <button
          aria-expanded={picking}
          className="text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-secondary"
          onClick={() => setPicking((open) => !open)}
          type="button"
        >
          {picking ? 'Cancel' : 'Link a document'}
        </button>
      </div>

      {picking ? (
        all.isPending ? (
          <p className="mt-2 text-tertiary text-xs">Loading documents…</p>
        ) : linkable.length === 0 ? (
          <p className="mt-2 text-tertiary text-xs">There are no other documents to link.</p>
        ) : (
          <select
            aria-label="Document to link"
            className="mt-2 w-full rounded-md border border-border-subtle bg-surface px-2 py-1 text-primary text-xs outline-none focus:border-border-accent"
            defaultValue=""
            disabled={!workspaceId || link.isPending}
            onChange={(event) => {
              const documentId = event.target.value;
              if (workspaceId && documentId) {
                link.mutate({
                  workspaceId,
                  documentId,
                  targetType: 'work_item',
                  targetId: workItemId,
                });
              }
            }}
          >
            <option disabled value="">
              Choose a document…
            </option>
            {linkable.map((document) => (
              <option key={document.id} value={document.id}>
                {document.title}
              </option>
            ))}
          </select>
        )
      ) : null}

      {documents.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-0.5">
          {documents.map((row) => (
            <li className="group flex items-center gap-1" key={row.documentId}>
              <Link
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                href={`/w/${workspaceSlug}/d/${row.documentId}`}
              >
                <span aria-hidden="true" className="text-tertiary">
                  {row.icon ?? '¶'}
                </span>
                <span className="min-w-0 flex-1 truncate">{row.title}</span>
              </Link>
              <button
                aria-label={`Unlink ${row.title}`}
                className="rounded px-1.5 py-0.5 text-2xs text-tertiary opacity-0 transition-opacity duration-fast ease-out hover:text-danger focus:opacity-100 group-hover:opacity-100 disabled:opacity-40"
                disabled={unlink.isPending}
                onClick={() =>
                  workspaceId &&
                  unlink.mutate({
                    workspaceId,
                    documentId: row.documentId,
                    targetType: 'work_item',
                    targetId: workItemId,
                  })
                }
                type="button"
              >
                Unlink
              </button>
            </li>
          ))}
        </ul>
      ) : picking ? null : (
        <p className="mt-1 text-tertiary text-xs">No documents linked.</p>
      )}

      {error ? <p className="mt-1 text-danger text-xs">{error.message}</p> : null}
    </section>
  );
}
