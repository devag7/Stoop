'use client';

import { useRealtime } from '@/components/realtime/RealtimeProvider';
import { useSession } from '@/lib/auth-client';
import { socketOrigin } from '@/lib/realtime/config';
import { cursorColorFor } from '@/lib/realtime/cursor-color';
import { trpc } from '@/lib/trpc';
import { HocuspocusProvider } from '@hocuspocus/provider';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { Placeholder } from '@tiptap/extensions';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';

/**
 * The collaborative editor.
 *
 * The document lives in a Yjs type, not in React state. That inversion is the
 * whole point: two people typing in the same paragraph produce two sets of
 * operations that merge to the same result regardless of which arrives first,
 * and no component has to decide whose keystroke wins. What React holds is a
 * view of a document it does not own.
 */

/** Both ends have to agree on this, and neither can discover it. See `collab.ts`. */
const FRAGMENT = 'default';

export interface DocumentEditorProps {
  workspaceId: string;
  documentId: string;
  /** Read-only until the caller knows the document exists and is theirs. */
  enabled?: boolean;
}

type Status = 'connecting' | 'connected' | 'disconnected' | 'refused';

/**
 * Hosted: how many times a refused ticket is retried before the editor says
 * it cannot connect. A ticket lasts a minute, so one refusal is usually a
 * stale one and the next works; five in a row is not going to.
 */
const MAX_TICKET_RETRIES = 5;

export function DocumentEditor({ workspaceId, documentId, enabled = true }: DocumentEditorProps) {
  const { data: session } = useSession();
  const [status, setStatus] = useState<Status>('connecting');

  /**
   * One document and one provider per room, torn down when the room changes.
   *
   * Recreating either on a re-render would drop every unsynced local change and
   * open a second connection to the same room — two editors from one tab,
   * fighting.
   */
  /*
   * The room is the dependency, even though the factory does not read it.
   *
   * A new `Y.Doc` per render would drop every unsynced local change, so this
   * has to be memoised — and it has to be recreated when the ids change, or
   * navigating between two documents would edit the second one into the first
   * one's state. The ids are the cache key rather than an input, which is why
   * the rule cannot see them.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ids are the cache key, not an input.
  const ydoc = useMemo(() => new Y.Doc(), [workspaceId, documentId]);

  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);

  const { edgeUrl } = useRealtime();
  const utils = trpc.useUtils();
  const collabTicketRef = useRef(utils.client.realtime.collabTicket);
  collabTicketRef.current = utils.client.realtime.collabTicket;
  /** Bumped to build a fresh provider after the edge refused a ticket. */
  const [attempt, setAttempt] = useState(0);
  const refusals = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the rebuild.
  useEffect(() => {
    if (!enabled) return;

    const room = `${workspaceId}:${documentId}`;
    let retry: ReturnType<typeof setTimeout> | undefined;

    /**
     * Hosted: the room is on the edge, another host that never sees the
     * session cookie, so the token is a real one, a short ticket for this one
     * document, fetched fresh for every connection. When the edge refuses it,
     * the provider gives up for good, so a new one is built instead.
     */
    const hosted = edgeUrl
      ? {
          url: `${socketOrigin(edgeUrl)}/collab?room=${encodeURIComponent(room)}`,
          token: async () =>
            (await collabTicketRef.current.mutate({ workspaceId, id: documentId })).ticket,
          onAuthenticationFailed: () => {
            refusals.current += 1;
            if (refusals.current > MAX_TICKET_RETRIES) {
              setStatus('refused');
              return;
            }
            retry = setTimeout(
              () => setAttempt((n) => n + 1),
              Math.min(10_000, 500 * 2 ** refusals.current),
            );
          },
        }
      : null;

    const socket = new HocuspocusProvider({
      url: hosted?.url ?? collabUrl(),
      // The server parses this and authorizes against the workspace half. A
      // document id alone would leave it to look the workspace up outside any
      // scope. See `parseRoom`.
      name: room,
      document: ydoc,
      /**
       * Not a credential.
       *
       * The session is a cookie, and the cookie rides along with the upgrade
       * request, which is where the server reads it — see `onAuthenticate`.
       * But Hocuspocus only *waits* for an authentication message, and the
       * provider only sends one when a token is set, so a server with an
       * `onAuthenticate` hook and a client with no token sit looking at each
       * other until the connection times out.
       *
       * So this is a marker that makes the handshake happen. Putting the real
       * session token here instead would move a credential out of an
       * httpOnly cookie and into a message body, which is a downgrade.
       */
      token: hosted?.token ?? 'cookie',
      ...(hosted ? { onAuthenticationFailed: hosted.onAuthenticationFailed } : {}),
      onStatus: ({ status: next }) => {
        setStatus(next === 'connected' ? 'connected' : 'connecting');
      },
      // Synced only after the server accepted the token. `connected` comes
      // earlier, on the bare socket, so counting from it would never stop.
      onSynced: () => {
        refusals.current = 0;
      },
      onDisconnect: () => setStatus('disconnected'),
    });

    setProvider(socket);

    return () => {
      // `destroy` and not just `disconnect`: the provider holds observers on the
      // Y.Doc, and leaving them attached keeps the whole document alive for as
      // long as the tab is open, once per room ever visited.
      if (retry) clearTimeout(retry);
      socket.destroy();
      setProvider(null);
    };
  }, [workspaceId, documentId, ydoc, enabled, edgeUrl, attempt]);

  const editor = useEditor(
    {
      // Server-side rendering is off: the editor is a DOM component and Next
      // would otherwise render one on the server and hydrate a different one.
      immediatelyRender: false,
      extensions: [
        StarterKit.configure({
          /**
           * Off, and this is not optional.
           *
           * StarterKit's undo stack is local. Yjs keeps its own, which
           * understands that someone else's paragraph is not yours to undo. Two
           * stacks racing means ctrl-Z reverts a colleague's sentence, which is
           * the kind of bug people do not report — they just stop trusting the
           * editor.
           *
           * Called `history` until Tiptap 3 renamed it. The old name is
           * silently ignored rather than rejected, so this is one of the
           * upgrade's quieter hazards: the editor keeps working and undo starts
           * eating other people's text.
           */
          undoRedo: false,
        }),
        Placeholder.configure({ placeholder: 'Write something…' }),
        ...(provider
          ? [
              Collaboration.configure({ document: ydoc, field: FRAGMENT }),
              CollaborationCaret.configure({
                provider,
                user: {
                  name: session?.user?.name ?? 'Someone',
                  // Derived from the id rather than assigned at random, so a
                  // person keeps the same colour across a reload and everyone
                  // else sees the same one for them.
                  color: cursorColorFor(session?.user?.id ?? 'anonymous'),
                },
              }),
            ]
          : []),
      ],
      editorProps: {
        attributes: {
          /**
           * Named and typed for assistive technology.
           *
           * A `contenteditable` div is not reliably announced as an editable
           * region, and an unlabelled one is announced as nothing useful —
           * someone arriving by keyboard is told they have landed in a group.
           * Saying so explicitly is also what lets anything else address the
           * body rather than guessing which of the two text fields on this page
           * it meant.
           */
          role: 'textbox',
          'aria-label': 'Document body',
          'aria-multiline': 'true',
          class: 'prose-editor min-h-[24rem] w-full max-w-none px-4 py-3 text-primary outline-none',
        },
      },
    },
    // Rebuilt when the provider arrives, because the collaboration extensions
    // cannot be added to a live editor.
    [provider, ydoc],
  );

  useEffect(() => () => editor?.destroy(), [editor]);

  return (
    <div className="flex min-w-0 flex-col">
      <ConnectionNotice status={status} />
      <EditorContent editor={editor} />
    </div>
  );
}

/**
 * Say something only when there is something to say.
 *
 * A permanent "connected" badge is noise; an editor that has quietly stopped
 * saving is the failure people need to know about, because everything still
 * looks like it is working — the text goes in, it just goes nowhere.
 */
function ConnectionNotice({ status }: { status: Status }) {
  if (status === 'connected') return null;

  return (
    <p
      // Polite, not assertive: this must not interrupt someone mid-sentence.
      aria-live="polite"
      className="border-border-subtle border-b bg-subtle px-4 py-2 text-secondary text-sm"
    >
      {status === 'connecting'
        ? 'Connecting to the document…'
        : status === 'refused'
          ? "Can't connect to this document. Reload the page to try again; if it keeps happening, you may no longer have access to it."
          : 'Disconnected. Your changes are kept here and will sync when the connection is back.'}
    </p>
  );
}

/**
 * Where the collaboration server is.
 *
 * Same reasoning as the realtime gateway's: the page's own origin in
 * production, and the API origin in the split-origin development topology,
 * because a Next rewrite cannot forward a WebSocket upgrade.
 */
function collabUrl(): string {
  const configured = process.env.NEXT_PUBLIC_STOOP_API_ORIGIN;
  const base = configured && configured.length > 0 ? configured : window.location.origin;
  return `${base.replace(/^http/, 'ws')}/api/collab`;
}
