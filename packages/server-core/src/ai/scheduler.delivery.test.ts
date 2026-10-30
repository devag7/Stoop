import type { Context } from '@stoop/api';
import type { RealtimeBus } from '@stoop/realtime';
import { describe, expect, it, vi } from 'vitest';

import type { AgentDriver } from './driver.js';

/**
 * Where a scheduled agent's summary goes, and who hears about it.
 *
 * The delivery is a `message.send` through the procedure layer, and that layer
 * announces a committed write only through the bus in its context. A context
 * built without one posts the message silently: it is in the channel, and
 * nobody looking at the channel sees it until they reload. That is what
 * happened until Oct 30. The procedure layer is stubbed here so the context it
 * is handed can be inspected.
 */

const sent: Context[] = [];

vi.mock('@stoop/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stoop/api')>();
  return {
    ...actual,
    createCallerFactory: () => (context: Context) => ({
      message: {
        send: async () => {
          sent.push(context);
          return {};
        },
      },
    }),
  };
});

const { createScheduler } = await import('./scheduler.js');

const NOW = new Date('2026-09-04T12:00:00.000Z');

function fakeDb() {
  return {
    execute: async (statement: unknown) => {
      const chunks = (statement as { queryChunks?: Array<{ value?: unknown }> }).queryChunks ?? [];
      const text = chunks
        .map((chunk) => (Array.isArray(chunk?.value) ? chunk.value.join('') : ''))
        .join('');
      if (!text.includes('claim_due_agents')) return [];
      return [
        {
          id: '00000000-0000-4000-8000-000000000001',
          workspace_id: '00000000-0000-4000-8000-0000000000a1',
          name: 'Standup',
          prompt: 'Summarise what moved.',
          provider: 'anthropic',
          model: 'claude-x',
          max_steps: 8,
          cron_expression: '0 9 * * 1',
          timezone: 'Europe/London',
          tool_allowlist: [],
          auto_approve_tools: [],
          delivery_target: 'channel',
          delivery_channel_id: '00000000-0000-4000-8000-0000000000c1',
          run_as_user_id: '00000000-0000-4000-8000-0000000000b1',
        },
      ];
    },
  } as never;
}

const agent: AgentDriver = {
  toolsFor: () => [],
  run: async () => ({
    messages: [],
    text: 'Two items moved.',
    toolsCalled: [],
    usage: { inputTokens: 1, outputTokens: 1 },
    steps: 1,
    stop: 'end' as const,
    pendingApprovals: [],
  }),
};

const log = { info: () => undefined, warn: () => undefined, error: () => undefined } as never;

describe('delivering a scheduled agent’s summary', () => {
  it('posts with the bus, so the channel sees it live', async () => {
    sent.length = 0;
    const bus = { publish: async () => undefined } as unknown as RealtimeBus;

    await createScheduler({ db: fakeDb(), agent, bus, log, enabled: false }).tick(NOW);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.bus).toBe(bus);
  });

  it('still posts when the process has no bus at all', async () => {
    sent.length = 0;

    await createScheduler({ db: fakeDb(), agent, log, enabled: false }).tick(NOW);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.bus).toBeUndefined();
  });
});
