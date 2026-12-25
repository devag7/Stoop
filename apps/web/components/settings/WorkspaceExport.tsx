'use client';

import { Button } from '@/components/ui/Button';
import { PageSection } from '@/components/ui/Page';
import { trpc } from '@/lib/trpc';
import { useState } from 'react';

/** The newest this many messages go in the file. */
const MESSAGE_CAP = 50_000;

/**
 * "Download a copy": the workspace as one JSON file, for owners and admins.
 *
 * The API sends messages a page at a time so no response is too large for the
 * host; this stitches the pages together and stops at the cap. Nothing is
 * uploaded or kept: the file is built in the browser and saved from there.
 */
export function WorkspaceExport({
  workspaceId,
  workspaceSlug,
}: {
  workspaceId: string;
  workspaceSlug: string;
}) {
  const utils = trpc.useUtils();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setFailure(null);
    try {
      const data = await utils.workspace.exportData.fetch({ workspaceId });
      const messages: Awaited<ReturnType<typeof utils.workspace.exportMessages.fetch>>['messages'] =
        [];
      let cursor: { at: string; id: string } | undefined;
      do {
        const page = await utils.workspace.exportMessages.fetch({ workspaceId, cursor });
        messages.push(...page.messages);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && messages.length < MESSAGE_CAP);

      const notes = [...data.notes];
      if (cursor || messages.length > MESSAGE_CAP) {
        notes.push(`Only the newest ${MESSAGE_CAP.toLocaleString('en')} messages are included.`);
      }

      const file = {
        exportedAt: new Date().toISOString(),
        ...data,
        messages: messages.slice(0, MESSAGE_CAP),
        notes,
      };
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `stoop-${workspaceSlug}-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      // Released a moment later: some browsers start the save after the click returns.
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'The copy could not be made.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageSection
      description="One JSON file with members, public channels and their messages, documents, and a list of files. Private channels and direct messages are left out."
      title="Download a copy"
    >
      <div className="flex items-center gap-3">
        <Button loading={busy} onClick={() => void download()} size="sm" variant="secondary">
          {busy ? 'Preparing…' : 'Download a copy'}
        </Button>
        {failure ? <span className="text-danger text-sm">{failure}</span> : null}
      </div>
    </PageSection>
  );
}
