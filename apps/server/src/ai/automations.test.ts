import type { RealtimeEvent } from '@sprintwire/realtime';
import { describe, expect, it } from 'vitest';

import { createAutomationEngine, matches } from './automations.js';

/**
 * The rules engine.
 *
 * Two things are checked here and neither is "does an action work" — that needs
 * the whole procedure layer and belongs in the end-to-end spec. What is checked
 * is what the engine *refuses*, because each refusal is silent when it goes
 * wrong: a rule that reacts to its own writes loops until somebody notices the
 * workspace rewriting itself, and a condition the engine cannot read matching
 * everything means a rule fires on every item in the workspace.
 */

const log = { info: () => undefined, error: () => undefined } as never;

/**
 * A database that records the SQL, inside a transaction.
 *
 * The transaction is not decoration: `automations` is under the FORCE'd
 * workspace policy, so every read and write here goes through
 * `withWorkspaceScope`, which opens one and sets the scope on it. A fake that
 * offered only `execute` let the engine look correct while, against a real
 * database, it matched no rules at all — which is exactly what happened.
 */
function fakeDb(rules: Record<string, unknown>[]) {
  const statements: string[] = [];

  const execute = async (statement: unknown) => {
    const chunks = (statement as { queryChunks?: unknown[] })?.queryChunks ?? [];
    const text = chunks
      .map((chunk) => {
        const value = (chunk as { value?: unknown })?.value;
        return Array.isArray(value) ? value.join('') : '';
      })
      .join(' ');
    statements.push(text);
    return text.includes('from automations') ? rules : [];
  };

  const tx = { execute };

  return {
    statements,
    db: {
      execute,
      transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
    } as never,
  };
}

function event(overrides: Partial<RealtimeEvent> = {}): RealtimeEvent {
  return {
    v: 1,
    id: 'e1',
    seq: 1,
    workspaceId: '00000000-0000-4000-8000-0000000000a1',
    topic: 'sw:1:00000000-0000-4000-8000-0000000000a1:project:p1' as never,
    type: 'workItem.created',
    at: new Date().toISOString(),
    payload: { id: '00000000-0000-4000-8000-000000000001' },
    ...overrides,
  };
}

const RULE = {
  id: '00000000-0000-4000-8000-0000000000c1',
  workspace_id: '00000000-0000-4000-8000-0000000000a1',
  project_id: null,
  name: 'Triage',
  trigger: { type: 'work_item.created' },
  conditions: [],
  actions: [{ type: 'set_priority', params: { priority: 'high' } }],
  // Null, so `runRule` stops before it needs a working procedure layer. The
  // decisions under test all happen before that point.
  run_as_user_id: null,
};

describe('what the engine refuses to react to', () => {
  it('ignores anything an automation caused', async () => {
    // The whole loop guard. A rule that sets a state causes `workItem.updated`,
    // which without this re-triggers it — and the usual answer, a depth
    // counter, bounds the loop rather than preventing it and needs a number
    // nobody can justify.
    const { db, statements } = fakeDb([RULE]);
    const engine = createAutomationEngine({ db, bus: {} as never, log });

    const ran = await engine.handle(event({ actorOrigin: 'automation' }));

    expect(ran).toBe(0);
    // And did not even look for rules, so a loop costs nothing either.
    expect(statements).toHaveLength(0);
  });

  it('still reacts to what the assistant caused', async () => {
    // Only automations are excluded. An agent creating a work item should
    // trigger triage exactly as a person doing so would — the exclusion is
    // about cycles, not about machines.
    const { db } = fakeDb([RULE]);
    const engine = createAutomationEngine({ db, bus: {} as never, log });

    expect(await engine.handle(event({ actorOrigin: 'assistant' }))).toBe(1);
  });

  it('ignores an event type no trigger is defined for', async () => {
    const { db, statements } = fakeDb([RULE]);
    const engine = createAutomationEngine({ db, bus: {} as never, log });

    expect(await engine.handle(event({ type: 'document.saved' }))).toBe(0);
    expect(statements).toHaveLength(0);
  });

  it('sets the workspace scope before it reads a rule', async () => {
    // `automations` carries `workspace_id` and therefore the FORCE'd isolation
    // policy. An unscoped read matches nothing — no error, no rules, a feature
    // that simply does not happen. That is how this shipped broken for the
    // length of one debugging session, and it is the fourth time in this phase
    // that policy has caught something.
    const { db, statements } = fakeDb([]);
    const engine = createAutomationEngine({ db, bus: {} as never, log });

    await engine.handle(event());

    expect(statements[0]).toContain('set_config');
    expect(statements[1]).toContain('from automations');
  });

  it('asks only for rules in the event’s own workspace', async () => {
    const { db, statements } = fakeDb([]);
    const engine = createAutomationEngine({ db, bus: {} as never, log });

    await engine.handle(event());

    const query = statements.find((text) => text.includes('from automations'));
    expect(query).toContain('workspace_id =');
    expect(query).toContain('is_enabled');
    expect(query).toContain('deleted_at is null');
  });

  it('records a rule whose author is gone rather than guessing an identity', async () => {
    // `run_as_user_id` is `on delete set null`. There is no service account, so
    // a rule with nobody to run as has no permissions — and inventing some
    // would be the one thing the actor model exists to prevent.
    const { db, statements } = fakeDb([RULE]);
    const engine = createAutomationEngine({ db, bus: {} as never, log });

    await engine.handle(event());

    expect(statements.some((text) => text.includes('update automations'))).toBe(true);
  });
});

describe('conditions', () => {
  const item = {
    priority: 'high',
    title: 'Fix the importer',
    assigneeId: null,
    state: { name: 'In Progress' },
  };

  it('matches everything when there are none', () => {
    expect(matches([], item)).toBe(true);
  });

  it('requires every condition to hold, not any', () => {
    // ANDed, as the schema comment says. Any-of would make a two-condition rule
    // fire roughly twice as often as its author expects.
    expect(
      matches(
        [
          { field: 'priority', operator: 'eq', value: 'high' },
          { field: 'title', operator: 'contains', value: 'importer' },
        ],
        item,
      ),
    ).toBe(true);

    expect(
      matches(
        [
          { field: 'priority', operator: 'eq', value: 'high' },
          { field: 'title', operator: 'contains', value: 'nothing' },
        ],
        item,
      ),
    ).toBe(false);
  });

  it('reaches into nested fields', () => {
    expect(matches([{ field: 'state.name', operator: 'eq', value: 'In Progress' }], item)).toBe(
      true,
    );
  });

  it('treats a path that does not exist as absent, not as a match', () => {
    expect(matches([{ field: 'nope.nope', operator: 'is_null' }], item)).toBe(true);
    expect(matches([{ field: 'nope.nope', operator: 'eq', value: 'x' }], item)).toBe(false);
  });

  it('tells null apart from set', () => {
    expect(matches([{ field: 'assigneeId', operator: 'is_null' }], item)).toBe(true);
    expect(matches([{ field: 'assigneeId', operator: 'is_not_null' }], item)).toBe(false);
    expect(matches([{ field: 'priority', operator: 'is_not_null' }], item)).toBe(true);
  });

  it('handles membership both ways', () => {
    expect(matches([{ field: 'priority', operator: 'in', value: ['high', 'urgent'] }], item)).toBe(
      true,
    );
    expect(matches([{ field: 'priority', operator: 'not_in', value: ['high'] }], item)).toBe(false);
  });

  it('does not match on an operator it cannot read', () => {
    // The important direction. Returning true for an unknown operator turns a
    // condition into no condition, and the rule fires on everything in the
    // workspace — which is the shape of an automation incident.
    expect(matches([{ field: 'priority', operator: 'approximately', value: 'high' }], item)).toBe(
      false,
    );
  });

  it('does not treat a non-array as a membership test', () => {
    expect(matches([{ field: 'priority', operator: 'in', value: 'high' }], item)).toBe(false);
  });
});
