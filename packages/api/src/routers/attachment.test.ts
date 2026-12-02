import { type RealtimeEvent, createInMemoryBus, topics } from '@stoop/realtime';
import { describe, expect, it } from 'vitest';
import { WORKSPACE_ID, createFakeDb, fakeContext } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { attachmentRouter } from './attachment.js';

/**
 * A message is written first and its files uploaded after it, so the
 * `message.created` event goes out before any file exists. Found on the first
 * live deploy (Dec 2): the person who sent a file saw it, everyone else saw
 * only the text until they reloaded.
 */

const MESSAGE_ID = '33333333-3333-4333-8333-333333333333';
const CHANNEL_ID = '44444444-4444-4444-8444-444444444444';
const THREAD_ID = '55555555-5555-4555-8555-555555555555';

const storage = {
  bucket: 'stoop',
  presignPut: async () => 'https://storage.test/put',
  presignGet: async () => 'https://storage.test/get',
};

const upload = {
  entityType: 'message' as const,
  entityId: MESSAGE_ID,
  key: `${WORKSPACE_ID}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
  fileName: 'hello.txt',
  mimeType: 'text/plain',
  sizeBytes: 16,
};

/** Every column `readVisibleChannel` projects. A short row would be a fixture bug. */
function channelRow(id: string) {
  return {
    id,
    type: 'public',
    name: 'general',
    slug: 'general',
    topic: null,
    description: null,
    isDefault: true,
    lastMessageAt: null,
    messageCount: 1,
    archivedAt: null,
    createdAt: new Date('2026-12-01'),
  };
}

async function confirmWith(message: { channelId: string | null; threadId: string | null }) {
  const fake = createFakeDb({
    replies: [
      [{ id: MESSAGE_ID, ...message }], // the message, for the attach check
      ...(message.channelId ? [[channelRow(message.channelId)]] : []), // its channel is visible
      [{ id: 'att', fileName: 'hello.txt', mimeType: 'text/plain', sizeBytes: 16 }], // insert
    ],
  });
  const bus = createInMemoryBus();
  const announced: RealtimeEvent[] = [];
  if (message.channelId) {
    await bus.subscribe(topics.channel(WORKSPACE_ID, message.channelId), (event) =>
      announced.push(event),
    );
  }
  const caller = createCallerFactory(attachmentRouter)(fakeContext(fake.db, { bus, storage }));
  const result = await caller.confirm(upload);
  return { result, announced };
}

describe('attachment.confirm', () => {
  it('tells everyone in the channel, so the file appears without a reload', async () => {
    const { result, announced } = await confirmWith({ channelId: CHANNEL_ID, threadId: THREAD_ID });

    expect(result).toMatchObject({ fileName: 'hello.txt', sizeBytes: 16 });
    expect(announced).toHaveLength(1);
    expect(announced[0]).toMatchObject({
      type: 'message.attached',
      payload: { id: MESSAGE_ID, threadId: THREAD_ID },
    });
  });

  it('announces nothing for a message that is in no channel', async () => {
    const { announced } = await confirmWith({ channelId: null, threadId: null });
    expect(announced).toHaveLength(0);
  });
});
