'use client';

import { PresenceBar } from '@/components/realtime/PresenceBar';
import { usePresence, useTopic } from '@/components/realtime/RealtimeProvider';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Skeleton } from '@/components/ui/Skeleton';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { topics } from '@stoop/realtime';
import dynamic from 'next/dynamic';
import { useMemo, useState } from 'react';

// The editor is tiptap + ProseMirror + yjs + the collaboration provider — most of this
// route's JavaScript. Loading it after the page shell keeps the title, presence and
// backlinks interactive while it arrives. It touches the browser only, so no SSR.
const DocumentEditor = dynamic(
  () => import('@/components/documents/DocumentEditor').then((m) => m.DocumentEditor),
  { ssr: false, loading: () => <Skeleton className="h-64 w-full" /> },
);

/**
 * One document: its title, its body, and what it points at.
 *
 * The title and the body are edited by different mechanisms, and that is worth
 * being deliberate about rather than apologising for. The body is a CRDT —
 * every keystroke merges — while the title is a column, saved on blur through
 * an ordinary mutation. Putting the title in the CRDT too would mean the
 * document list could not read it without loading and merging every document
 * it lists.
 */

export interface DocumentViewProps {
  workspaceSlug: string;
  documentId: string;
}

export function DocumentView({ workspaceSlug, documentId }: DocumentViewProps) {
  const utils = trpc.useUtils();

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  const document = trpc.document.byId.useQuery({ workspaceId, id: documentId }, { enabled: ready });

  // Renames and links from anyone else. The body does not come through here —
  // it arrives over the collaboration socket, already merged.
  const readDocument = () => {
    void utils.document.byId.invalidate({ workspaceId, id: documentId });
  };
  useTopic(
    workspaceId ? topics.document(workspaceId, documentId) : undefined,
    readDocument,
    readDocument,
  );

  const present = usePresence(
    workspaceId,
    useMemo(() => ({ surface: 'document', id: documentId }), [documentId]),
  );

  // The failure first: when the workspace lookup fails, the document query
  // never runs and stays "pending", and the skeleton used to stay for ever.
  const state = listState(workspace, document);
  if (state.status === 'error') {
    return (
      <Shell>
        <LoadFailed error={state.error} onRetry={state.retry} what="this document" />
      </Shell>
    );
  }

  if (state.status === 'loading') {
    return (
      <Shell>
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-64 w-full" />
      </Shell>
    );
  }

  if (!workspaceId || !document.data) return null;

  return (
    <Shell>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <DocumentTitle
          workspaceId={workspaceId}
          documentId={documentId}
          title={document.data.title}
        />
        <PresenceBar users={present} />
      </header>

      <div className="rounded-lg border border-border-subtle bg-surface">
        <DocumentEditor workspaceId={workspaceId} documentId={documentId} />
      </div>

      <Backlinks links={document.data.links} empty="Nothing is linked from this document yet." />
    </Shell>
  );
}

/**
 * The title, edited in place.
 *
 * Saved on blur rather than on every keystroke: a mutation per character would
 * be a write per character, and the last one is the only one anybody wants.
 * Local state while focused, so a rename arriving from someone else does not
 * rewrite the field under the cursor of whoever is typing in it.
 */
function DocumentTitle({
  workspaceId,
  documentId,
  title,
}: {
  workspaceId: string;
  documentId: string;
  title: string;
}) {
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState<string | null>(null);

  const rename = trpc.document.update.useMutation({
    onSettled: () => {
      void utils.document.byId.invalidate({ workspaceId, id: documentId });
      void utils.document.list.invalidate();
    },
  });

  const value = draft ?? title;

  return (
    <input
      aria-label="Document title"
      value={value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const next = (draft ?? '').trim();
        setDraft(null);
        if (!next || next === title) return;
        rename.mutate({ workspaceId, id: documentId, title: next });
      }}
      className="min-w-0 flex-1 border-none bg-transparent font-display font-semibold text-2xl text-primary outline-none placeholder:text-tertiary"
      placeholder="Untitled"
    />
  );
}

/**
 * What this document points at.
 *
 * The row is written once, from the document, and read from both ends — this is
 * the near end. The far end is `document.backlinks`, which is what can put
 * "three documents mention this" on a channel or a message.
 */
function Backlinks({
  links,
  empty,
}: {
  links: { id: string; targetType: string; targetId: string; context: string | null }[];
  empty: string;
}) {
  return (
    <section aria-label="Links" className="flex flex-col gap-2">
      <h2 className="label-caps">Links</h2>
      {links.length === 0 ? (
        <p className="text-secondary text-sm">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {links.map((link) => (
            <li
              key={link.id}
              className="flex items-baseline gap-2 rounded-md border border-border-subtle bg-surface px-3 py-2"
            >
              <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-2xs text-tertiary">
                {link.targetType.replace('_', ' ')}
              </span>
              <span className="truncate text-primary text-sm">{link.context ?? link.targetId}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10">{children}</div>;
}
