'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { useRef, useState } from 'react';

/**
 * Files attached to a task.
 *
 * The API has accepted attachments on work items since chat got them, and
 * nothing on the task page could add one or list them — so a spec or a
 * screenshot ended up posted in a channel, detached from the work it was for.
 *
 * Names and sizes only, with a link that opens the file itself. Nothing is
 * previewed inline, for the same reason documents are not: the file is opened
 * on purpose or not at all.
 *
 * Bytes go straight to storage with a signed URL, exactly as in chat, so a
 * large upload never passes through the API process.
 */

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function TaskFiles({
  workspaceId,
  workItemId,
}: {
  workspaceId: string | undefined;
  workItemId: string;
}) {
  const utils = trpc.useUtils();
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const files = trpc.attachment.list.useQuery(
    { workspaceId, entityType: 'work_item', entityId: workItemId },
    { enabled: Boolean(workspaceId), retry: false },
  );
  const createUpload = trpc.attachment.createUpload.useMutation();
  const confirmUpload = trpc.attachment.confirm.useMutation();

  // A deployment without object storage refuses the list outright. There is
  // nothing to show and nowhere to upload to, so the section stays out of the
  // way instead of printing a server error on every task.
  if (files.error) return null;

  async function upload(chosen: FileList | null) {
    if (!workspaceId || !chosen || chosen.length === 0) return;
    setUploading(true);
    setFailure(null);

    try {
      for (const file of Array.from(chosen)) {
        const mimeType = file.type || 'application/octet-stream';
        const target = await createUpload.mutateAsync({
          workspaceId,
          entityType: 'work_item',
          entityId: workItemId,
          fileName: file.name,
          mimeType,
          sizeBytes: file.size,
        });

        const response = await fetch(target.url, {
          method: 'PUT',
          body: file,
          headers: { 'content-type': mimeType },
        });
        if (!response.ok) throw new Error(`${file.name} did not upload (${response.status}).`);

        await confirmUpload.mutateAsync({
          workspaceId,
          entityType: 'work_item',
          entityId: workItemId,
          key: target.key,
          fileName: file.name,
          mimeType,
          sizeBytes: file.size,
        });
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'The upload did not finish.');
    } finally {
      setUploading(false);
      if (picker.current) picker.current.value = '';
      await utils.attachment.list.invalidate({ entityType: 'work_item', entityId: workItemId });
    }
  }

  const list = files.data?.attachments ?? [];

  return (
    <section className="border-border-subtle border-b px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">Files</h2>
        <button
          className={cn(
            'text-2xs text-tertiary transition-colors duration-fast ease-out hover:text-secondary',
            'disabled:opacity-50',
          )}
          disabled={!workspaceId || uploading}
          onClick={() => picker.current?.click()}
          type="button"
        >
          {uploading ? 'Uploading…' : 'Attach a file'}
        </button>
        <input
          aria-label="Files to attach"
          className="hidden"
          multiple
          onChange={(event) => void upload(event.target.files)}
          ref={picker}
          type="file"
        />
      </div>

      {list.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-0.5">
          {list.map((file) => (
            <li key={file.id}>
              <a
                className="flex items-center gap-2 rounded-md px-1.5 py-1 text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
                href={file.url}
                rel="noreferrer"
                target="_blank"
              >
                <span className="min-w-0 flex-1 truncate">{file.fileName}</span>
                <span className="font-mono text-2xs text-tertiary">{size(file.sizeBytes)}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : files.isPending ? null : (
        <p className="mt-1 text-tertiary text-xs">Nothing attached.</p>
      )}

      {failure ? <p className="mt-1 text-danger text-xs">{failure}</p> : null}
    </section>
  );
}
