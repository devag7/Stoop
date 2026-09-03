/**
 * The tool registry.
 *
 * Tools are *derived from the router*, never written down (PROJECT.md §7). A
 * procedure opts in with `.meta({ ai })`, and everything the model sees — the
 * name, the description, the JSON Schema, whether it needs confirmation — is
 * read back out of that one declaration. Adding a feature adds a capability,
 * and the two cannot drift, because there is only one definition of either.
 *
 * The alternative is a hand-written list, which is wrong in a specific and
 * quiet way: it starts correct and decays. A procedure gains a field and the
 * tool schema does not; a procedure is deleted and the tool remains, so the
 * model keeps choosing it and keeps failing. Nothing goes red, because a list
 * of strings compiles fine.
 *
 * This module reads tRPC's `_def`, which is internal. That is a deliberate and
 * contained bet: it is a handful of property names in one file, covered by
 * tests that fail loudly if tRPC moves them, and the alternative — a parallel
 * declaration the router does not own — is the failure mode above.
 */

import type { AiToolMeta, ProcedureMeta } from '@sprintwire/api';
import { type Permission, type Role, agentCan } from '@sprintwire/shared';
import { z } from 'zod';

/**
 * A JSON Schema object, as the model providers and MCP consume it.
 *
 * Left open on purpose. Narrowing it would mean maintaining a JSON Schema type
 * for the subset zod happens to emit, and every consumer of this passes it
 * straight through to a provider SDK.
 */
export type JsonSchema = Record<string, unknown>;

export interface AiTool {
  /**
   * The name the model calls.
   *
   * `workItem.update` becomes `workItem_update`, because Anthropic's tool API
   * requires `^[a-zA-Z0-9_-]{1,64}$` and a dot is not in it. A tool whose name
   * is rejected does not fail loudly — the request is refused as a whole, and
   * the tool that caused it is not named.
   */
  name: string;
  /** The tRPC procedure path. What the runtime actually calls. */
  path: string;
  description: string;
  /** Derived from the procedure's Zod input. Never written by hand. */
  inputSchema: JsonSchema;
  /** `true` for `mutation` procedures — the ones confirm-before-write gates. */
  mutation: boolean;
  risk: AiToolMeta['risk'];
  /**
   * The permission the choke point will demand, or `null` for a tool that
   * declared `unscoped` and enforces tenancy in its own query.
   */
  permission: Permission | null;
  /** Whether the choke point will let an agent run this without confirmation. */
  autoApproved: boolean;
}

/** Anthropic's tool-name rule, which is the strictest of the surfaces we target. */
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** What tRPC's router internals look like, named so a change to them fails here. */
interface ProcedureLike {
  _def: {
    type: 'query' | 'mutation' | 'subscription';
    meta?: ProcedureMeta;
    inputs?: unknown[];
  };
}

/**
 * Any tRPC router.
 *
 * Loose on purpose. `AppRouter`'s own `_def.procedures` is typed as the
 * decorated, nested shape callers use, not as the flat record the runtime
 * actually holds — so a precise parameter type here would reject the one router
 * this is ever called with. The shape is checked where it is read instead, and
 * `buildToolRegistry` throws on anything that does not have it.
 */
interface RouterLike {
  _def: { procedures: Record<string, unknown> };
}

function asProcedure(path: string, value: unknown): ProcedureLike {
  const candidate = value as ProcedureLike;
  if (!candidate?._def?.type) {
    throw new ToolRegistryError(path, 'is not a procedure this build knows how to read');
  }
  return candidate;
}

/**
 * Raised when a procedure opts into the AI but is not describable as a tool.
 *
 * Thrown rather than skipped. Skipping would mean a developer adds `expose:
 * true`, sees no error, and ships a capability that silently does not exist —
 * and "the assistant did not know it could do that" is not a bug anyone
 * reports.
 */
export class ToolRegistryError extends Error {
  constructor(path: string, problem: string) {
    super(`${path} is exposed to the AI but ${problem}`);
    this.name = 'ToolRegistryError';
  }
}

/**
 * JSON Schema for one procedure's input.
 *
 * `io: 'input'` matters: a schema with `.default()` or `.coerce` has a wider
 * input type than output type, and the model is writing the input. Describing
 * the output would mark defaulted fields required.
 */
function inputSchemaFor(path: string, input: unknown): JsonSchema {
  // A procedure with no `.input()` takes nothing. Say so, rather than omitting
  // the schema — a provider given no schema at all may send anything.
  if (input === undefined) {
    return { type: 'object', properties: {}, additionalProperties: false };
  }

  let schema: JsonSchema;
  try {
    schema = z.toJSONSchema(input as z.ZodType, {
      io: 'input',
      // Reached only by a type no override below handles. `{}` is honest —
      // "anything" — where throwing would take the whole registry down over one
      // field, and the procedure's own Zod parse still rejects a bad value.
      unrepresentable: 'any',
      override(ctx) {
        // `z.coerce.date()` has no JSON Schema form, and zod declines to guess.
        // Over the wire it is an ISO string, which is exactly what the model
        // should be told to send.
        if ((ctx.zodSchema as { _zod?: { def?: { type?: string } } })._zod?.def?.type === 'date') {
          ctx.jsonSchema.type = 'string';
          ctx.jsonSchema.format = 'date-time';
        }
      },
    }) as JsonSchema;
  } catch (cause) {
    throw new ToolRegistryError(
      path,
      `its input cannot be described as JSON Schema: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }

  // Providers do not read it and MCP does not need it; it is bytes in every
  // request for the life of the connection. Destructured away rather than
  // deleted — `delete` on a hot path deoptimises the object's shape, and this
  // runs once per procedure at startup for every connection.
  const { $schema: _dialect, ...withoutDialect } = schema;
  return withoutDialect;
}

/**
 * Read every AI-exposed procedure out of a router.
 *
 * Not filtered by role — see {@link toolsFor}. A registry is a property of the
 * code; which tools a given caller gets is a property of who they are.
 */
export function buildToolRegistry(router: RouterLike): AiTool[] {
  const tools: AiTool[] = [];
  const seen = new Map<string, string>();

  for (const [path, entry] of Object.entries(router._def.procedures)) {
    const procedure = asProcedure(path, entry);
    const meta = procedure._def.meta;
    const ai = meta?.ai;
    if (!ai?.expose) continue;

    if (!ai.description.trim()) {
      throw new ToolRegistryError(path, 'has no description for the model to choose it by');
    }

    // The check CONTEXT.md §9 asks for, made structural. Without it, forgetting
    // `permission` on an exposed procedure produces a tool the choke point
    // waves through — indistinguishable from one deliberately left open.
    if (!meta?.permission && !ai.unscoped) {
      throw new ToolRegistryError(
        path,
        'declares neither a permission nor `ai.unscoped` saying why it has none',
      );
    }

    // `mutation: true` on a query would promise confirm-before-write on
    // something that never passes through it, and `mutation: false` on a real
    // mutation would skip the confirmation entirely. Both are one keystroke.
    const isMutation = procedure._def.type === 'mutation';
    if (ai.mutation !== isMutation) {
      throw new ToolRegistryError(
        path,
        `declares mutation: ${ai.mutation} but is a tRPC ${procedure._def.type}`,
      );
    }

    const name = path.replaceAll('.', '_');
    if (!TOOL_NAME.test(name)) {
      throw new ToolRegistryError(path, `becomes "${name}", which is not a usable tool name`);
    }
    const collision = seen.get(name);
    if (collision) {
      throw new ToolRegistryError(path, `becomes "${name}", which ${collision} already uses`);
    }
    seen.set(name, path);

    tools.push({
      name,
      path,
      description: ai.description,
      inputSchema: inputSchemaFor(path, procedure._def.inputs?.[0]),
      mutation: isMutation,
      risk: ai.risk,
      permission: meta?.permission ?? null,
      // Mirrors `requireApproval` exactly, including the risk clause: raising a
      // procedure's risk withdraws its exemption, and the registry must say the
      // same thing the choke point will do.
      autoApproved: ai.autoApprove !== undefined && ai.risk === 'low',
    });
  }

  return tools.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The tools an agent acting for someone in `role` may actually call.
 *
 * `agentCan`, not `can`. An agent is bounded more tightly than the person it
 * acts for, and offering it a tool it will be refused wastes a turn and teaches
 * the model nothing — it cannot tell "not allowed" from "wrong arguments".
 *
 * This is a courtesy, not the control. The choke point checks the same
 * permission again when the call arrives, which is what makes it a boundary; a
 * caller reaching a procedure this filter would have hidden is still refused.
 */
export function toolsFor(registry: readonly AiTool[], role: Role): AiTool[] {
  return registry.filter((tool) => tool.permission === null || agentCan(role, tool.permission));
}

/** Resolve a model-facing name back to the tool. */
export function findTool(registry: readonly AiTool[], name: string): AiTool | undefined {
  return registry.find((tool) => tool.name === name);
}
