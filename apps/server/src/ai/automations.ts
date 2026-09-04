import { type Context, appRouter, createCallerFactory } from '@sprintwire/api';
import { type Database, type Transaction, sql, withWorkspaceScope } from '@sprintwire/db';
import type { RealtimeBus, RealtimeEvent } from '@sprintwire/realtime';
import type { FastifyBaseLogger } from 'fastify';

/**
 * The automation rules engine.
 *
 * Rides the realtime bus rather than hooking the procedures. Events are already
 * published post-commit and commit-ordered by the choke point, so a rule can
 * never react to a change that did not land — and the alternative, a hook
 * inside each mutation, would put rule evaluation inside the caller's
 * transaction and make somebody's board wait on somebody else's rule.
 *
 * ## Why loops are impossible rather than bounded
 *
 * A rule that sets a state causes `workItem.updated`, which can re-trigger it.
 * The usual answer is a depth counter, which bounds the loop without stopping
 * it and needs a number nobody can justify.
 *
 * Instead the events an automation causes are stamped `actorOrigin:
 * 'automation'` by the choke point, and this engine ignores every one of them.
 * A rule cannot trigger itself, cannot trigger another rule, and cannot form a
 * cycle with one — there is no chain to bound, because there is no chain.
 *
 * The cost is real and worth stating: rule chaining does not work. "When it
 * moves to Done, add the label" and "when the label is added, post to #ship"
 * will not fire in sequence; the second has to trigger on the move too. That is
 * a limitation somebody will hit, and it is the right trade against a rule that
 * quietly rewrites a workspace in a loop at three in the morning.
 *
 * ## What it runs as
 *
 * The rule's `run_as_user_id`, as a *human* actor. A person wrote this rule and
 * chose its actions; nothing here is model-chosen, so there is nothing for
 * confirm-before-write to confirm — and requiring an approval would mean an
 * automation could never do anything, which is not a safer product, only a
 * broken one.
 */

/** Bus event types this engine understands, mapped to trigger names. */
const TRIGGERS: Record<string, string> = {
  'workItem.created': 'work_item.created',
  'workItem.updated': 'work_item.updated',
  'workItem.moved': 'work_item.state_changed',
  'workItem.assigned': 'work_item.assigned',
  'message.created': 'work_item.commented',
};

interface Rule extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  project_id: string | null;
  name: string;
  trigger: { type: string; fields?: string[] };
  conditions: Array<{ field: string; operator: string; value?: unknown }>;
  actions: Array<{ type: string; params: Record<string, unknown> }>;
  run_as_user_id: string | null;
}

export interface AutomationEngineOptions {
  db: Database;
  bus: RealtimeBus;
  log: FastifyBaseLogger;
}

export interface AutomationEngine {
  /** Handle one event. Exposed so a test can drive it without a bus. */
  handle(event: RealtimeEvent): Promise<number>;
  stop(): Promise<void>;
}

export function createAutomationEngine(options: AutomationEngineOptions): AutomationEngine {
  const { db, log } = options;
  const createCaller = createCallerFactory(appRouter);

  async function rulesFor(workspaceId: string, triggerType: string): Promise<Rule[]> {
    // Inside `withWorkspaceScope`, not on a raw connection.
    //
    // `automations` carries `workspace_id` and therefore the FORCE'd isolation
    // policy every tenant table has, so an unscoped read matches nothing — the
    // fourth time that has caught something in this phase. Unlike the
    // scheduler's claim, this read *knows* its workspace: the event says so. So
    // it sets the scope and stays inside the policy rather than reaching for
    // another SECURITY DEFINER function. Bypassing a control you could simply
    // satisfy is how the bypasses multiply.
    return withWorkspaceScope(db, workspaceId, (tx: Transaction) =>
      tx.execute<Rule>(sql`
        select id, workspace_id, project_id, name, trigger, conditions, actions, run_as_user_id
          from automations
         where workspace_id = ${workspaceId}::uuid
           and is_enabled
           and deleted_at is null
           and trigger->>'type' = ${triggerType}
      `),
    );
  }

  async function runRule(rule: Rule, event: RealtimeEvent): Promise<void> {
    if (!rule.run_as_user_id) {
      // The column is nullable and `on delete set null` — a rule whose author
      // left the workspace has nobody's permissions to run with, and guessing
      // one would be inventing authority.
      await record(rule, 'skipped', 'The member this rule ran as no longer exists.');
      return;
    }

    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const workItemId = typeof payload.id === 'string' ? payload.id : null;
    if (!workItemId) return;

    const context: Context = {
      db,
      session: { userId: rule.run_as_user_id, email: `automation:${rule.name}` },
      // Human, deliberately. See the note at the top: a person wrote this rule.
      actor: { kind: 'human', userId: rule.run_as_user_id, origin: 'automation' },
      request: {},
      ...(options.bus ? { bus: options.bus } : {}),
      observed: {},
    };

    const caller = createCaller(context);
    const workspaceId = rule.workspace_id;

    try {
      // Conditions are checked against the item as it is *now*, read through
      // the procedure layer as the run-as user. A rule cannot act on an item
      // that member cannot see, and the check and the action then agree about
      // what they are looking at.
      const item = (await caller.workItem.byId({ workspaceId, id: workItemId })) as Record<
        string,
        unknown
      >;

      if (!matches(rule.conditions, item)) return;
      if (rule.project_id && item.projectId !== rule.project_id) return;

      for (const action of rule.actions) {
        await perform(caller, workspaceId, workItemId, action);
      }

      await record(rule, 'success', null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error({ err: error, automation: rule.id }, 'automation failed');
      await record(rule, 'failure', message);
    }
  }

  async function perform(
    caller: ReturnType<typeof createCaller>,
    workspaceId: string,
    id: string,
    action: { type: string; params: Record<string, unknown> },
  ): Promise<void> {
    const params = action.params ?? {};

    switch (action.type) {
      case 'set_state':
        // Through `move`, not `update`: transitioning is what `move` is for,
        // and it is the procedure that keeps board ordering coherent. `index: 0`
        // puts the item at the top of its new column, which is what a rule
        // moving something to "In Review" means — the alternative is asking a
        // rule author for a position they have no way to know.
        await caller.workItem.move({
          workspaceId,
          id,
          stateId: params.stateId as string,
          index: 0,
        });
        return;
      case 'set_priority':
        await caller.workItem.update({ workspaceId, id, priority: params.priority as never });
        return;
      case 'assign':
        await caller.workItem.setAssignees({
          workspaceId,
          id,
          userIds: (params.userIds as string[]) ?? [],
        });
        return;
      case 'unassign':
        await caller.workItem.setAssignees({ workspaceId, id, userIds: [] });
        return;
      case 'add_label':
      case 'remove_label': {
        // Read first, because `setLabels` replaces the whole set — adding one
        // label by sending only that label would silently remove the rest.
        const current = await caller.workItem.byId({ workspaceId, id });
        const existing = new Set(current.labels.map((label) => label.labelId));
        for (const labelId of (params.labelIds as string[]) ?? []) {
          if (action.type === 'add_label') existing.add(labelId);
          else existing.delete(labelId);
        }
        await caller.workItem.setLabels({ workspaceId, id, labelIds: [...existing] });
        return;
      }
      case 'set_cycle':
        await caller.workItem.update({
          workspaceId,
          id,
          cycleId: (params.cycleId as string | null) ?? null,
        });
        return;
      case 'post_message':
        await caller.message.send({
          workspaceId,
          channelId: params.channelId as string,
          body: String(params.body ?? ''),
        });
        return;
      default:
        // A rule carrying an action this build cannot perform must say so, not
        // quietly do nothing — the router refuses to store one, so reaching
        // here means a row predates the validation or was written by hand.
        throw new Error(`This build cannot perform the action "${action.type}".`);
    }
  }

  async function record(rule: Rule, status: string, failure: string | null): Promise<void> {
    // Scoped for the same reason the read is — the policy applies to writes too,
    // and an unscoped update matches nothing and reports nothing.
    await withWorkspaceScope(db, rule.workspace_id, (tx: Transaction) =>
      tx.execute(sql`
        update automations
           set last_run_at = now(),
               last_run_status = ${status}::run_status,
               last_run_error = ${failure},
               run_count = run_count + 1
         where id = ${rule.id}::uuid
      `),
    );
  }

  const engine: AutomationEngine = {
    async handle(event) {
      // The whole loop guard, in one line. An automation's own writes carry
      // this, and are never a trigger.
      if (event.actorOrigin === 'automation') return 0;

      const triggerType = TRIGGERS[event.type];
      if (!triggerType) return 0;

      const rules = await rulesFor(event.workspaceId, triggerType);
      if (rules.length === 0) return 0;

      // Sequentially, so two rules that touch the same item do not race each
      // other into a lost update.
      for (const rule of rules) await runRule(rule, event);

      return rules.length;
    },

    async stop() {
      // Nothing to unwind yet; the subscription is owned by the caller.
    },
  };

  return engine;
}

/** Every condition has to hold. An empty list matches everything. */
export function matches(
  conditions: Array<{ field: string; operator: string; value?: unknown }>,
  item: Record<string, unknown>,
): boolean {
  return conditions.every((condition) => {
    const actual = read(item, condition.field);
    const expected = condition.value;

    switch (condition.operator) {
      case 'eq':
        return actual === expected;
      case 'neq':
        return actual !== expected;
      case 'in':
        return Array.isArray(expected) && expected.includes(actual as never);
      case 'not_in':
        return Array.isArray(expected) && !expected.includes(actual as never);
      case 'contains':
        return typeof actual === 'string' && actual.includes(String(expected));
      case 'gt':
        return Number(actual) > Number(expected);
      case 'lt':
        return Number(actual) < Number(expected);
      case 'is_null':
        return actual === null || actual === undefined;
      case 'is_not_null':
        return actual !== null && actual !== undefined;
      default:
        // An operator this build does not know must not match. Returning true
        // would make an unrecognised condition into no condition at all, and a
        // rule would fire on everything.
        return false;
    }
  });
}

/** `state.name` reaches into a nested object; a missing step yields undefined. */
function read(item: Record<string, unknown>, path: string): unknown {
  let value: unknown = item;
  for (const segment of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

/**
 * Feed every published event to the engine, on its way out.
 *
 * The bus is subscribed per topic, so there is no "everything" channel to
 * listen on — and inventing one would mean every replica evaluating every rule
 * and coordinating over which of them may act.
 *
 * Wrapping the publisher instead gives that for free: the process that made the
 * write is the process that evaluates the rule, exactly once, with nothing to
 * agree about. Fan-out to other replicas still happens, and they do nothing
 * with it.
 *
 * Handled after the publish and not awaited. A rule that takes a second to run
 * must not delay somebody's board by a second — realtime delivery is the
 * publish, and this is a consequence of it.
 */
export function withAutomations(
  bus: RealtimeBus,
  engine: AutomationEngine,
  log: FastifyBaseLogger,
): RealtimeBus {
  return {
    ...bus,
    async publish(event) {
      await bus.publish(event);
      void engine.handle(event).catch((error: unknown) => {
        log.error({ err: error, event: event.type }, 'the automation engine failed on an event');
      });
    },
  };
}
