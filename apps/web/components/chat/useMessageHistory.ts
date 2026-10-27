'use client';

import { trpc } from '@/lib/trpc';
import type { RouterOutputs } from '@/lib/trpc';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

type Page = RouterOutputs['message']['list'];

const PAGE = 50;
/** How far back a link may reach: twenty pages is a thousand messages. */
const MAX_REVEAL_PAGES = 20;

/**
 * A channel's history, newest page live and older pages on demand.
 *
 * `message.list` returns the latest page and a `before` cursor for the one
 * behind it. The view only ever asked for the first, so a channel with more than
 * fifty messages simply stopped there — no way to scroll into what was said last
 * week, and nothing a link to an old message could land on.
 *
 * The first page stays a normal query, because that is the one live events
 * refetch. Older pages are fetched once and held here; they change only when an
 * edit or reaction touches one, which `reload` covers. Keeping them out of the
 * query cache is what stops a refetch from discarding history the reader has
 * scrolled up into.
 */
export function useMessageHistory(
  input: { workspaceId: string | undefined; channelId: string },
  enabled: boolean,
) {
  const utils = trpc.useUtils();
  const first = trpc.message.list.useQuery(input, { enabled });
  const [older, setOlder] = useState<Page[]>([]);
  const [exhausted, setExhausted] = useState(false);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);
  const key = `${input.workspaceId ?? ''}:${input.channelId}`;

  // A different channel is a different history.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the trigger; the effect only resets.
  useEffect(() => {
    setOlder([]);
    setExhausted(false);
  }, [key]);

  const firstPage = first.data;
  const merged = useMemo(() => {
    if (!firstPage) return undefined;
    const pages = [firstPage, ...older];
    return {
      ...firstPage,
      messages: pages.flatMap((page) => page.messages),
      reactions: pages.flatMap((page) => page.reactions),
      attachments: pages.flatMap((page) => page.attachments),
      threads: pages.flatMap((page) => page.threads ?? []),
    };
  }, [firstPage, older]);

  const oldest = merged?.messages.at(-1)?.createdAt;
  const hasOlder = !exhausted && (merged?.messages.length ?? 0) >= PAGE;

  const loadOlder = useCallback(async (): Promise<boolean> => {
    if (inFlight.current || !oldest || exhausted) return false;
    inFlight.current = true;
    setLoading(true);
    try {
      const page = await utils.message.list.fetch({
        ...input,
        before: new Date(oldest),
        limit: PAGE,
      });
      setOlder((current) => [...current, page]);
      if (page.messages.length < PAGE) setExhausted(true);
      return page.messages.length > 0;
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [utils, input, oldest, exhausted]);

  /** Re-fetch what is already loaded behind the first page — after an edit, pin or reaction. */
  const reload = useCallback(async () => {
    if (older.length === 0) return;
    const pages: Page[] = [];
    let cursor = firstPage?.messages.at(-1)?.createdAt;
    for (let index = 0; index < older.length && cursor; index++) {
      const page = await utils.message.list.fetch(
        { ...input, before: new Date(cursor), limit: PAGE },
        { staleTime: 0 },
      );
      pages.push(page);
      cursor = page.messages.at(-1)?.createdAt;
    }
    setOlder(pages);
  }, [utils, input, older.length, firstPage]);

  /**
   * Walk back until a message is on screen, for a link to something old.
   * Bounded: a stale or foreign id must not page through a year of history.
   */
  const reveal = useCallback(
    async (messageId: string): Promise<boolean> => {
      if (!firstPage) return false;
      const holds = (page: Page) => page.messages.some((message) => message.id === messageId);
      if ([firstPage, ...older].some(holds)) return true;

      const added: Page[] = [];
      let cursor = [firstPage, ...older].at(-1)?.messages.at(-1)?.createdAt;
      let found = false;
      for (let step = 0; step < MAX_REVEAL_PAGES && cursor && !found; step++) {
        const page = await utils.message.list.fetch({
          ...input,
          before: new Date(cursor),
          limit: PAGE,
        });
        added.push(page);
        found = holds(page);
        if (page.messages.length < PAGE) setExhausted(true);
        if (page.messages.length < PAGE) break;
        cursor = page.messages.at(-1)?.createdAt;
      }
      if (added.length > 0) setOlder((current) => [...current, ...added]);
      return found;
    },
    [utils, input, firstPage, older],
  );

  return { ...first, data: merged, hasOlder, loadingOlder: loading, loadOlder, reload, reveal };
}

/**
 * Loading history without moving the reader.
 *
 * Older messages are added *above* the ones being read. Without holding the
 * reader's place the list stays scrolled to the same offset, which is now a
 * different, earlier message — a jump every time history loads. The height
 * before is remembered, and the difference is scrolled back once the messages
 * have rendered.
 */
export function useHistoryAnchor(messages: ReturnType<typeof useMessageHistory>) {
  const scroller = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const { loadOlder } = messages;

  const loadEarlier = useCallback(async () => {
    const element = scroller.current;
    if (element) anchor.current = { height: element.scrollHeight, top: element.scrollTop };
    await loadOlder();
  }, [loadOlder]);

  const loadedCount = messages.data?.messages.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the count is the trigger; the anchor is what it applies.
  useLayoutEffect(() => {
    const held = anchor.current;
    const element = scroller.current;
    if (!held || !element) return;
    element.scrollTop = held.top + (element.scrollHeight - held.height);
    anchor.current = null;
  }, [loadedCount]);

  return { scroller, loadEarlier };
}
