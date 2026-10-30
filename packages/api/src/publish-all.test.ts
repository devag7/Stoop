import { createEvent, topics } from '@stoop/realtime';
import type { RealtimeBus, RealtimeEvent } from '@stoop/realtime';
import { describe, expect, it } from 'vitest';

import { publishAll } from './events.js';

/**
 * Handing a transaction's events to the bus. On hosted Stoop the bus is an HTTP
 * call to the edge, so a transaction that emitted five events must be one
 * request, not five.
 */

const WORKSPACE = 'a0000000-0000-4000-8000-000000000001';

function events(n: number): RealtimeEvent[] {
  return Array.from({ length: n }, (_, i) =>
    createEvent({
      topic: topics.workspace(WORKSPACE),
      type: 'message.created',
      workspaceId: WORKSPACE,
      seq: i + 1,
      payload: { i },
    }),
  );
}

function bus(overrides: Partial<RealtimeBus>): RealtimeBus {
  return {
    publish: async () => undefined,
    subscribe: async () => ({ unsubscribe: async () => undefined }),
    size: () => 0,
    close: async () => undefined,
    ...overrides,
  } as RealtimeBus;
}

describe('publishAll', () => {
  it('sends everything in one batch when the bus can take one', async () => {
    const batches: number[] = [];
    let singles = 0;
    await publishAll(
      bus({
        publish: async () => {
          singles += 1;
        },
        publishMany: async (sent) => {
          batches.push(sent.length);
        },
      }),
      events(5),
    );
    expect(batches).toEqual([5]);
    expect(singles).toBe(0);
  });

  it('reports a failed batch against every event in it, and does not throw', async () => {
    const failed: unknown[] = [];
    await publishAll(
      bus({
        publishMany: async () => {
          throw new Error('the edge refused a publish (503)');
        },
      }),
      events(3),
      (_error, event) => failed.push(event),
    );
    expect(failed).toHaveLength(3);
  });

  it('publishes one at a time on a bus without batches', async () => {
    let singles = 0;
    await publishAll(
      bus({
        publish: async () => {
          singles += 1;
        },
      }),
      events(4),
    );
    expect(singles).toBe(4);
  });
});
