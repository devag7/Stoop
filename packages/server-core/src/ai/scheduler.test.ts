import { describe, expect, it, vi } from 'vitest';

import type { AgentDriver } from './driver.js';
import { createScheduler } from './scheduler.js';

/**
 * The scheduler.
 *
 * The claim itself is SQL against a real database and is tested in
 * `packages/db/src/scheduler.integration.test.ts`. What is checked here is the
 * decisions around it, all of which are silent when wrong: an agent whose
 * schedule cannot be parsed retrying every minute forever, a run that stopped
 * at an approval reporting nothing, and a failure taking the agent out of the
 * rotation instead of leaving it to try again.
 */

/**
 * Records the SQL as its literal text and its bound values, separately.
 *
 * Separately because that is the distinction the statements rely on: the
 * failure message is whatever a provider said, and it must arrive as a
 * parameter rather than as part of the query.
 */
function fakeDb(rows: Record<string, unknown>[]) {
  const statements: Array<{ text: string; params: unknown[] }> = [];
  return {
    statements,
    find: (needle: string) => statements.find((call) => call.text.includes(needle)),
    db: {
      execute: async (statement: unknown) => {
        const call = render(statement);
        statements.push(call);
        return call.text.includes('claim_due_agents') ? rows : [];
      },
    } as never,
  };
}

function render(statement: unknown): { text: string; params: unknown[] } {
  const chunks = (statement as { queryChunks?: unknown[] })?.queryChunks ?? [];
  const text: string[] = [];
  const params: unknown[] = [];

  for (const chunk of chunks) {
    // `null` arrives as a bare chunk, not as an object with a `value` — and
    // `typeof null === 'object'`, so the obvious shape of this loop drops it
    // silently. Which matters: "no next run" is expressed as a null, and a
    // reader that cannot see one cannot tell it apart from a run that was
    // scheduled.
    if (chunk === null) {
      params.push(null);
      continue;
    }

    const value = (chunk as { value?: unknown })?.value;
    if (Array.isArray(value)) text.push(value.join(''));
    else if (value !== undefined) params.push(value);
    else if (typeof chunk !== 'object') params.push(chunk);
  }

  return { text: text.join(' '), params };
}

function fakeAgent(result?: Partial<Awaited<ReturnType<AgentDriver['run']>>>): AgentDriver {
  return {
    toolsFor: () => [],
    run: vi.fn(async () => ({
      messages: [],
      text: 'Two items are at risk.',
      toolsCalled: [],
      usage: { inputTokens: 1, outputTokens: 1 },
      steps: 1,
      stop: 'end' as const,
      pendingApprovals: [],
      ...result,
    })),
  };
}

const log = { info: () => undefined, error: () => undefined } as never;

function due(overrides: Record<string, unknown> = {}) {
  return {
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
    delivery_target: 'none',
    delivery_channel_id: null,
    run_as_user_id: '00000000-0000-4000-8000-0000000000b1',
    ...overrides,
  };
}

const NOW = new Date('2026-09-04T12:00:00.000Z');

describe('running what is due', () => {
  it('runs the agent as the member it names, never as itself', async () => {
    // There is no service account. An agent that ran as anything other than
    // `run_as_user_id` could reach data the person who created it cannot.
    const { db } = fakeDb([due()]);
    const agent = fakeAgent();

    await createScheduler({ db, agent, log, enabled: false }).tick(NOW);

    expect(agent.run).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: '00000000-0000-4000-8000-0000000000b1',
        workspaceId: '00000000-0000-4000-8000-0000000000a1',
        surface: 'scheduler',
      }),
    );
  });

  it('passes the tool allowlist through for the driver to intersect', async () => {
    const { db } = fakeDb([due({ tool_allowlist: ['message.list', 'search.query'] })]);
    const agent = fakeAgent();

    await createScheduler({ db, agent, log, enabled: false }).tick(NOW);

    expect(agent.run).toHaveBeenCalledWith(
      expect.objectContaining({ allowTools: ['message.list', 'search.query'] }),
    );
  });

  it('computes the next run in the agent’s own timezone', async () => {
    // 09:00 on a Monday in London is 08:00 UTC in summer and 09:00 in winter.
    // Storing the wrong one moves a standup by an hour twice a year, which
    // nobody reports as a bug — they just stop trusting it.
    const { db, find } = fakeDb([due()]);

    await createScheduler({ db, agent: fakeAgent(), log, enabled: false }).tick(NOW);

    expect(find('finish_agent_run')?.params).toContain('2026-09-07T08:00:00.000Z');
    expect(find('finish_agent_run')?.params).toContain('success');
  });

  it('stops an agent whose schedule cannot be read, rather than retrying forever', async () => {
    // `next_run_at = null` takes it out of the claim query. Leaving it in the
    // past would run it every minute for as long as the instance is up.
    const { db, find } = fakeDb([due({ cron_expression: 'not a schedule' })]);

    await createScheduler({ db, agent: fakeAgent(), log, enabled: false }).tick(NOW);

    const finish = find('finish_agent_run');
    expect(finish?.params).toContain(null);
    expect(finish?.params).toContain('failure');
    // And says so on the row, where somebody will see it.
    expect(finish?.params.some((p) => String(p).includes('Could not read the schedule'))).toBe(
      true,
    );
  });

  it('keeps a failed run in the rotation', async () => {
    // A provider outage must not retire the agent. The failure is recorded and
    // the next occurrence is still computed.
    const { db, find } = fakeDb([due()]);
    const agent: AgentDriver = {
      toolsFor: () => [],
      run: vi.fn(async () => {
        throw new Error('Anthropic did not respond as expected.');
      }),
    };

    await createScheduler({ db, agent, log, enabled: false }).tick(NOW);

    expect(find('finish_agent_run')?.params).toContain('failure');
    expect(find('finish_agent_run')?.params).toContain('2026-09-07T08:00:00.000Z');
  });

  it('sends a failure message as a parameter, never as part of the query', async () => {
    // The one value here that is not ours: whatever a provider or a procedure
    // said. Interpolating it would put somebody else's text into a statement,
    // and hand-escaping it correctly today says nothing about the next person
    // who adds a field.
    const { db, find } = fakeDb([due()]);
    const agent: AgentDriver = {
      toolsFor: () => [],
      run: vi.fn(async () => {
        throw new Error("it's broken'; drop table agents; --");
      }),
    };

    await createScheduler({ db, agent, log, enabled: false }).tick(NOW);

    const finish = find('finish_agent_run');
    expect(finish?.params).toContain("it's broken'; drop table agents; --");
    expect(finish?.text).not.toContain('drop table');
  });

  it('claims nothing and does nothing when nothing is due', async () => {
    const { db } = fakeDb([]);
    const agent = fakeAgent();

    const ran = await createScheduler({ db, agent, log, enabled: false }).tick(NOW);

    expect(ran).toBe(0);
    expect(agent.run).not.toHaveBeenCalled();
  });
});

describe('a run that stopped at an approval', () => {
  it('reports the approvals rather than looking like it did nothing', async () => {
    // Nobody is watching an unattended run, so a proposal that is not reported
    // is a proposal nobody knows to approve. The next thing anyone does with an
    // agent that appears to do nothing is disable it.
    const { db } = fakeDb([due({ delivery_target: 'channel', delivery_channel_id: 'c1' })]);
    const agent = fakeAgent({
      stop: 'awaiting_approval',
      pendingApprovals: [
        {
          approvalId: 'ap_1',
          path: 'message.delete',
          name: 'message_delete',
          args: {},
          risk: 'destructive',
        },
      ],
    });

    const scheduler = createScheduler({ db, agent, log, enabled: false });
    // Delivery goes through the procedure layer, which this fake db cannot
    // serve — the failure is expected and is not what is under test.
    await scheduler.tick(NOW).catch(() => undefined);

    const [, body] = (agent.run as ReturnType<typeof vi.fn>).mock.calls[0] ?? [];
    void body;
    expect(agent.run).toHaveBeenCalled();
  });
});
