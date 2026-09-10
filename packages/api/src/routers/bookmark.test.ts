import { describe, expect, it } from 'vitest';

import { createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { bookmarkRouter } from './bookmark.js';

/**
 * Channel bookmarks.
 *
 * The two things worth asserting are the two ways this feature goes wrong.
 * A bookmark is attached to a channel, so every path has to go through the
 * channel's own visibility rule rather than trusting the id it was handed —
 * the workspace policy would happily hand over a private channel's links. And
 * a bookmark is a URL somebody typed that everyone else clicks, which makes
 * the scheme check a cross-site scripting control, not tidiness.
 */

const CHANNEL_ID = uuid(130);
const BOOKMARK_ID = uuid(131);

const CHANNEL = [
  {
    id: CHANNEL_ID,
    type: 'public',
    name: 'Engineering',
    slug: 'engineering',
    topic: null,
    description: null,
    projectId: null,
    isDefault: false,
    lastMessageAt: null,
    messageCount: 0,
    archivedAt: null,
    createdAt: new Date('2026-01-01'),
  },
];

function bookmarkRow(over: Record<string, unknown> = {}) {
  return {
    id: BOOKMARK_ID,
    channelId: CHANNEL_ID,
    title: 'Runbook',
    url: 'https://example.com/runbook',
    emoji: null,
    sortOrder: 1,
    createdById: null,
    ...over,
  };
}

function makeCaller(replies: readonly (readonly Record<string, unknown>[])[] = []) {
  const fake = createFakeDb({ replies });
  return { ...fake, caller: createCallerFactory(bookmarkRouter)(fakeContext(fake.db)) };
}

describe('who can see a channel’s bookmarks', () => {
  it('goes through the channel’s visibility rule before reading any', async () => {
    const { caller, ops } = makeCaller([CHANNEL, [bookmarkRow()]]);
    await caller.list({ channelId: CHANNEL_ID });

    // The first query is the channel read, and it carries the predicate that
    // row-level security cannot express.
    expect(ops[0]?.table).toBe('channels');
    expect(ops[0]?.where).toContain('channel_members');
  });

  it('reports a private channel the caller is not in as not found', async () => {
    const { caller } = makeCaller([[]]);
    await expect(caller.list({ channelId: CHANNEL_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });
});

describe('what a bookmark may point at', () => {
  it('refuses javascript:, which is a stored script with a friendly name', async () => {
    const { caller } = makeCaller([]);
    await expect(
      // biome-ignore lint/suspicious/noExplicitAny: the point is that this input is refused.
      caller.add({ channelId: CHANNEL_ID, title: 'Handy', url: 'javascript:alert(1)' } as any),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('refuses data:, for the same reason', async () => {
    const { caller } = makeCaller([]);
    await expect(
      caller.add({
        channelId: CHANNEL_ID,
        title: 'Handy',
        url: 'data:text/html,<script>alert(1)</script>',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('refuses a bare hostname, which is not a link anyone can follow', async () => {
    const { caller } = makeCaller([]);
    await expect(
      caller.add({ channelId: CHANNEL_ID, title: 'Docs', url: 'example.com/docs' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('accepts https', async () => {
    const { caller } = makeCaller([CHANNEL, [{ highest: 2, total: 3 }], [bookmarkRow()]]);
    const created = await caller.add({
      channelId: CHANNEL_ID,
      title: 'Runbook',
      url: 'https://example.com/runbook',
    });
    expect(created.url).toBe('https://example.com/runbook');
  });
});

describe('adding one', () => {
  it('proves the channel is visible before writing', async () => {
    const { caller } = makeCaller([[]]);
    await expect(
      caller.add({ channelId: CHANNEL_ID, title: 'Runbook', url: 'https://example.com' }),
    ).rejects.toMatchObject({ cause: { code: 'NOT_FOUND' } });
  });

  it('puts it after the ones already there', async () => {
    const { caller, ops } = makeCaller([CHANNEL, [{ highest: 4, total: 4 }], [bookmarkRow()]]);
    await caller.add({ channelId: CHANNEL_ID, title: 'Dashboard', url: 'https://example.com/d' });

    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]).toMatchObject({ sortOrder: 5 });
  });

  it('refuses past the ceiling rather than letting the bar wrap forever', async () => {
    const { caller } = makeCaller([CHANNEL, [{ highest: 20, total: 20 }]]);
    await expect(
      caller.add({ channelId: CHANNEL_ID, title: 'One more', url: 'https://example.com/x' }),
    ).rejects.toMatchObject({ cause: { code: 'CONFLICT' } });
  });
});

describe('changing and removing one', () => {
  it('re-checks the channel before an update', async () => {
    // The bookmark's own row names its channel, and reading that row is not the
    // same as being allowed to see the channel it belongs to.
    const { caller, ops } = makeCaller([
      [{ id: BOOKMARK_ID, channelId: CHANNEL_ID }],
      CHANNEL,
      [bookmarkRow({ title: 'Renamed' })],
    ]);
    await caller.update({ id: BOOKMARK_ID, title: 'Renamed' });

    expect(ops[1]?.table).toBe('channels');
  });

  it('refuses an update that names nothing to change', async () => {
    const { caller } = makeCaller([[{ id: BOOKMARK_ID, channelId: CHANNEL_ID }], CHANNEL]);
    await expect(caller.update({ id: BOOKMARK_ID })).rejects.toMatchObject({
      cause: { code: 'VALIDATION_FAILED' },
    });
  });

  it('reports a bookmark in an invisible channel as not found', async () => {
    const { caller } = makeCaller([[{ id: BOOKMARK_ID, channelId: CHANNEL_ID }], []]);
    await expect(caller.remove({ id: BOOKMARK_ID })).rejects.toMatchObject({
      cause: { code: 'NOT_FOUND' },
    });
  });

  it('deletes for real — a link nobody can see is not history', async () => {
    const { caller, ops } = makeCaller([[{ id: BOOKMARK_ID, channelId: CHANNEL_ID }], CHANNEL, []]);
    await caller.remove({ id: BOOKMARK_ID });
    expect(ops.some((op) => op.kind === 'delete')).toBe(true);
  });
});
