import { appRouter, protectedProcedure, router, workspaceProcedure } from '@sprintwire/api';
import { ROLES, type Role, agentCan } from '@sprintwire/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ToolRegistryError, buildToolRegistry, findTool, toolsFor } from './registry.js';

/**
 * The registry, against the real router.
 *
 * Most of these are properties of every tool rather than assertions about a
 * particular one, because the thing being protected is that the registry stays
 * correct as procedures are added by people who never read this file. A test
 * naming `workItem.update` passes forever while the tool added next week is
 * broken.
 */

const registry = buildToolRegistry(appRouter);

/** The router's own answer, walked independently of the registry. */
const exposedPaths = Object.entries(
  (
    appRouter as unknown as {
      _def: { procedures: Record<string, { _def: { meta?: { ai?: { expose?: boolean } } } }> };
    }
  )._def.procedures,
)
  .filter(([, p]) => p._def.meta?.ai?.expose)
  .map(([path]) => path)
  .sort();

describe('what the registry contains', () => {
  it('is exactly the procedures that opted in — no more, and none missing', () => {
    // The guarantee the whole design rests on: the tool list cannot drift from
    // the API, because it is not a list. A procedure deleted tomorrow takes its
    // tool with it, and one added arrives with a tool already written.
    expect(registry.map((t) => t.path).sort()).toEqual(exposedPaths);
    expect(registry.length).toBeGreaterThan(50);
  });

  it('gives every tool a name a model provider will accept', () => {
    // A dot is legal in a tRPC path and illegal in an Anthropic tool name. The
    // failure is not local: the request is refused as a whole and the offending
    // tool is not named, so it presents as "the assistant stopped working".
    for (const tool of registry) {
      expect(tool.name, tool.path).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    }
  });

  it('gives every tool a distinct name', () => {
    expect(new Set(registry.map((t) => t.name)).size).toBe(registry.length);
  });

  it('describes every input as an object schema', () => {
    for (const tool of registry) {
      expect(tool.inputSchema.type, tool.path).toBe('object');
    }
  });

  it('does not ship the $schema key to every request', () => {
    for (const tool of registry) {
      expect(tool.inputSchema).not.toHaveProperty('$schema');
    }
  });

  it('resolves a model-facing name back to its procedure', () => {
    const tool = findTool(registry, 'workItem_update');
    expect(tool?.path).toBe('workItem.update');
  });
});

describe('what the registry says about a tool', () => {
  it('takes "is this a write?" from the router, not from the metadata', () => {
    // The flag confirm-before-write reads. It is derived from `_def.type` and
    // the declared `ai.mutation` only has to agree — see the disagreement case
    // below, which throws. Asserting the two here would be asserting that a
    // value equals itself.
    expect(findTool(registry, 'workItem_update')?.mutation).toBe(true);
    expect(findTool(registry, 'workItem_delete')?.mutation).toBe(true);
    expect(findTool(registry, 'search_query')?.mutation).toBe(false);
    expect(findTool(registry, 'workItem_list')?.mutation).toBe(false);
  });

  it('agrees with the choke point about what skips confirmation', () => {
    // `requireApproval` exempts a mutation only when `autoApprove` is set AND
    // the risk is still `low`. If these two ever disagree, the registry tells
    // the model something the server will not honour — or worse, the reverse.
    const marked = findTool(registry, 'inbox_markRead');
    expect(marked?.autoApproved).toBe(true);

    for (const tool of registry) {
      if (tool.autoApproved) expect(tool.risk, tool.path).toBe('low');
      if (!tool.mutation) expect(tool.autoApproved, tool.path).toBe(false);
    }
  });

  it('turns a date input into something a model can write', () => {
    // `z.coerce.date()` has no JSON Schema form and zod declines to guess. Left
    // alone it throws; left as `any` the model is told nothing about a field it
    // has to get exactly right.
    const before = findTool(registry, 'message_list')?.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(before.before).toMatchObject({ type: 'string', format: 'date-time' });
  });

  it('keeps a defaulted field optional, because the model is writing the input', () => {
    // `io: 'input'`. Describing the output would mark every `.default()` field
    // required and make the model invent values it was not asked for.
    const schema = findTool(registry, 'message_list')?.inputSchema as {
      required?: string[];
    };
    expect(schema.required ?? []).not.toContain('limit');
  });
});

describe('what an agent is offered', () => {
  it('offers fewer tools to a smaller role', () => {
    const count = (role: Role) => toolsFor(registry, role).length;
    expect(count('guest')).toBeLessThan(count('member'));
    expect(count('member')).toBeLessThan(count('admin'));
    // Equal, and that is `AGENT_DENIED` doing its job: every extra permission an
    // owner has over an admin — delete the workspace, manage billing — is one an
    // agent is refused however senior the person it acts for.
    expect(count('admin')).toBe(count('owner'));
    expect(count('guest')).toBeGreaterThan(0);
  });

  it('never offers a tool the agent would be refused', () => {
    // `agentCan`, not `can`. Offering a tool that always 403s wastes a turn and
    // teaches the model nothing: it cannot tell "not allowed" from "wrong
    // arguments", so it retries with different arguments.
    for (const role of ROLES) {
      for (const tool of toolsFor(registry, role)) {
        if (!tool.permission) continue;
        expect(agentCan(role, tool.permission), `${role} was offered ${tool.path}`).toBe(true);
      }
    }
  });

  it('offers every tool the agent would be allowed', () => {
    // The other direction, and the one a filter bug actually takes: a capability
    // silently missing is not something anyone reports.
    for (const role of ROLES) {
      const offered = new Set(toolsFor(registry, role).map((t) => t.path));
      for (const tool of registry) {
        const allowed = tool.permission === null || agentCan(role, tool.permission);
        expect(offered.has(tool.path), `${role} / ${tool.path}`).toBe(allowed);
      }
    }
  });

  it('contains nothing that is denied to every agent', () => {
    // The convention CONTEXT.md §9 states: do not expose a procedure `agentCan`
    // already refuses, because it can only ever produce a tool that fails. If
    // this goes red, either the exposure or `AGENT_DENIED` changed.
    const dead = registry.filter(
      (tool) => tool.permission !== null && !agentCan('owner', tool.permission),
    );
    expect(dead.map((t) => t.path)).toEqual([]);
  });
});

describe('a procedure that cannot be a tool', () => {
  const scoped = z.object({ workspaceId: z.string() });

  function registryOf(procedures: Record<string, unknown>) {
    return () => buildToolRegistry(router(procedures as never) as never);
  }

  it('is refused when it declares no permission and no reason for having none', () => {
    // The failure this prevents: `expose: true` without `permission` produces a
    // tool the choke point waves through, and it looks exactly like one that
    // was meant to be open.
    expect(
      registryOf({
        open: workspaceProcedure
          .meta({
            ai: { expose: true, description: 'Does a thing.', mutation: false, risk: 'low' },
          })
          .input(scoped)
          .query(() => 'ok'),
      }),
    ).toThrow(ToolRegistryError);
  });

  it('is allowed when it says why it has none', () => {
    const tools = buildToolRegistry(
      router({
        resolve: protectedProcedure
          .meta({
            ai: {
              expose: true,
              description: 'Resolves a slug.',
              mutation: false,
              risk: 'low',
              unscoped: {
                reason: 'Runs before a workspace exists; the query joins on the caller.',
              },
            },
          })
          .input(z.object({ slug: z.string() }))
          .query(() => 'ok'),
      } as never) as never,
    );
    expect(tools[0]?.permission).toBeNull();
  });

  it('is refused when its metadata disagrees with the router about writing', () => {
    // `mutation: false` on a real mutation would skip confirm-before-write
    // altogether, and it is one keystroke away from correct.
    expect(
      registryOf({
        lies: workspaceProcedure
          .meta({
            permission: 'work_item:update',
            ai: { expose: true, description: 'Writes.', mutation: false, risk: 'low' },
          })
          .input(scoped)
          .mutation(() => 'ok'),
      }),
    ).toThrow(/declares mutation: false but is a tRPC mutation/);
  });

  it('is refused when it has nothing to say for itself', () => {
    // A model choosing between eighty-nine tools has only the description.
    expect(
      registryOf({
        vague: workspaceProcedure
          .meta({
            permission: 'work_item:read',
            ai: { expose: true, description: '   ', mutation: false, risk: 'low' },
          })
          .input(scoped)
          .query(() => 'ok'),
      }),
    ).toThrow(/no description/);
  });
});
