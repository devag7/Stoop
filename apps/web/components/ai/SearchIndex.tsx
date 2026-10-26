'use client';

import { Button } from '@/components/ui/Button';
import { trpc } from '@/lib/trpc';
import { useRef, useState } from 'react';

/**
 * Indexing the workspace so search can find things by meaning.
 *
 * Started here, by a person, and only here. Every batch is a call to the
 * workspace's embedding provider, billed to its key, so nothing indexes in the
 * background: spending starts on the button and stops on Stop or on leaving the
 * page. What was indexed stays indexed, and an item whose text changes is
 * picked up again the next time this runs.
 */

const KINDS = [
  { kind: 'work_item', label: 'tasks' },
  { kind: 'project', label: 'projects' },
  { kind: 'document', label: 'documents' },
  { kind: 'message', label: 'messages' },
] as const;

type Kind = (typeof KINDS)[number]['kind'];

export function SearchIndex({ workspaceSlug }: { workspaceSlug: string }) {
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const indexBatch = trpc.ai.indexBatch.useMutation();

  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [counts, setCounts] = useState<Partial<Record<Kind, number>>>({});
  const [skippedAny, setSkippedAny] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const stopping = useRef(false);

  async function run() {
    if (!workspaceId || running) return;
    stopping.current = false;
    setRunning(true);
    setFinished(false);
    setFailure(null);
    setCounts({});
    setSkippedAny(false);

    try {
      for (const { kind } of KINDS) {
        let more = true;
        while (more && !stopping.current) {
          const batch = await indexBatch.mutateAsync({ workspaceId, kind, limit: 25 });
          setCounts((current) => ({ ...current, [kind]: (current[kind] ?? 0) + batch.indexed }));
          if (batch.skipped > 0) setSkippedAny(true);
          more = batch.more;
        }
        if (stopping.current) break;
      }
      if (!stopping.current) setFinished(true);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Indexing stopped.');
    } finally {
      setRunning(false);
    }
  }

  const total = Object.values(counts).reduce((sum, count) => sum + (count ?? 0), 0);

  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="font-semibold text-lg text-primary">Search by meaning</h2>
        <p className="text-muted text-sm">
          Lets search find a task by what it is about, not only by the words in it. Indexing sends
          the text of tasks, projects, documents and messages to your embedding provider — an
          OpenAI, OpenRouter or Azure OpenAI key, or an Ollama key with an embedding model — and
          each batch is billed to that key. Nothing is sent until you start it here.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {running ? (
          <Button
            onClick={() => {
              stopping.current = true;
            }}
            type="button"
            variant="ghost"
          >
            Stop
          </Button>
        ) : (
          <Button disabled={!workspaceId} onClick={() => void run()} type="button">
            {finished ? 'Index new and changed items' : 'Index for search'}
          </Button>
        )}

        <p aria-live="polite" className="text-muted text-xs">
          {running
            ? `Indexed ${total} so far…`
            : finished
              ? total === 0
                ? 'Everything is already indexed.'
                : `Indexed ${total} ${total === 1 ? 'item' : 'items'}.`
              : ''}
          {!running && skippedAny ? ' Items with no text were left out.' : ''}
        </p>
      </div>

      {running || finished ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted text-xs">
          {KINDS.map(({ kind, label }) => (
            <li key={kind}>
              <span className="font-mono text-secondary">{counts[kind] ?? 0}</span> {label}
            </li>
          ))}
        </ul>
      ) : null}

      {failure ? <p className="text-danger text-xs">{failure}</p> : null}
    </section>
  );
}
