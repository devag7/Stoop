import { PERMISSIONS, type Permission, agentCan } from '@sprintwire/shared';
import { describe, expect, it } from 'vitest';

import type { ProcedureMeta } from './meta.js';
import { appRouter } from './routers/index.js';

/**
 * Every procedure, against the authorization rules — as a sweep, not a sample.
 *
 * `packages/shared/src/permissions.test.ts` proves the permission *algebra*:
 * roles inherit, agents are narrower, a guest cannot write. What it cannot see
 * is whether a procedure asks for a permission at all. `requirePermission`
 * reads `.meta({ permission })`, and a procedure that declares none is waved
 * through by the choke point looking exactly like one that was meant to be
 * open. Nothing failed when that happened; the surface just quietly widened.
 *
 * `@sprintwire/ai`'s registry catches this for procedures exposed to the model.
 * These tests cover the other ~70% — everything the web app calls.
 *
 * Reading `_def` is internal API. It is the same bargain the tool registry
 * makes and for the same reason: the alternative is a hand-maintained list of
 * procedures, which is a list that goes stale the first week nobody updates it.
 */

interface ProcedureDef {
  _def: { type: 'query' | 'mutation' | 'subscription'; meta?: ProcedureMeta };
}

const PROCEDURES = Object.entries(appRouter._def.procedures as Record<string, ProcedureDef>).map(
  ([path, procedure]) => ({
    path,
    type: procedure._def.type,
    meta: procedure._def.meta,
  }),
);

const DECLARED = new Set<string>(PERMISSIONS);

describe('the router as a whole', () => {
  it('has procedures to check, so an empty sweep cannot pass silently', () => {
    // Without this, a broken `_def` accessor turns every test below into a
    // loop over nothing — the worst possible outcome for a security sweep,
    // because it is green.
    expect(PROCEDURES.length).toBeGreaterThan(60);
  });

  it('gives every procedure either a permission or a written reason it needs none', () => {
    const undeclared = PROCEDURES.filter(
      ({ meta }) => !meta?.permission && !meta?.unscoped?.reason,
    ).map(({ path }) => path);

    // If this fails, the fix is to add `.meta({ permission })`. Reach for
    // `unscoped` only for a procedure that runs before a workspace is
    // known, and say what enforces tenancy instead — `workspace.bySlug` is
    // the one legitimate example in the codebase.
    expect(undeclared).toEqual([]);
  });

  it('spells every permission the way the permission list spells it', () => {
    // `.meta({ permission })` is typed, so a typo is a compile error today.
    // This catches the other direction: a permission renamed in `shared` while
    // a stale build of this package still carries the old string, which is the
    // shape of the `packages/db/dist` incident in CONTEXT.md §10.
    const unknown = PROCEDURES.filter(
      ({ meta }) => meta?.permission && !DECLARED.has(meta.permission),
    ).map(({ path, meta }) => `${path} → ${meta?.permission}`);

    expect(unknown).toEqual([]);
  });
});

describe('what the model is allowed to see', () => {
  const exposed = PROCEDURES.filter(({ meta }) => meta?.ai?.expose);

  it('exposes a meaningful number of tools', () => {
    expect(exposed.length).toBeGreaterThan(20);
  });

  it('never exposes a tool whose permission no agent can ever hold', () => {
    // A tool in the registry that `agentCan` refuses for an owner is a tool
    // the model will pick, call, and be refused — burning a turn and a round
    // trip to say no. The deny set is a decision about the tool list, so it
    // has to be reflected in the tool list.
    const doomed = exposed
      .filter(({ meta }) => {
        const permission = meta?.permission;
        return permission ? !agentCan('owner', permission as Permission) : false;
      })
      .map(({ path, meta }) => `${path} → ${meta?.permission}`);

    expect(doomed).toEqual([]);
  });

  it('agrees with tRPC about which procedures write', () => {
    // `mutation: false` on a tRPC mutation is confirm-before-write switched
    // off by a typo. The registry checks this too; it is repeated here because
    // this file is the sweep somebody runs when they change the rules.
    const mismatched = exposed
      .filter(({ type, meta }) => (type === 'mutation') !== Boolean(meta?.ai?.mutation))
      .map(({ path, type, meta }) => `${path}: tRPC ${type}, meta ${meta?.ai?.mutation}`);

    expect(mismatched).toEqual([]);
  });

  it('never lets a destructive tool skip confirmation', () => {
    // `autoApprove` on a `destructive` tool is the one combination that cannot
    // be justified: the field exists for a write whose blast radius is a
    // single field the user just asked to change.
    const reckless = exposed
      .filter(({ meta }) => meta?.ai?.risk === 'destructive' && meta?.ai?.autoApprove)
      .map(({ path }) => path);

    expect(reckless).toEqual([]);
  });

  it('makes every auto-approval say why', () => {
    // The reason is what a reviewer reads. An empty one is the field being
    // treated as a boolean, which is how the justification stops happening.
    const unjustified = exposed
      .filter(({ meta }) => meta?.ai?.autoApprove && !meta.ai.autoApprove.reason?.trim())
      .map(({ path }) => path);

    expect(unjustified).toEqual([]);
  });

  it('never auto-approves a read, because there is nothing to approve', () => {
    const confused = exposed
      .filter(({ meta }) => meta?.ai?.autoApprove && !meta?.ai?.mutation)
      .map(({ path }) => path);

    expect(confused).toEqual([]);
  });

  it('describes every tool well enough for a model to choose it', () => {
    // Vague descriptions are the single largest cause of wrong tool selection,
    // and a one-word description passes every type check there is.
    const thin = exposed
      .filter(({ meta }) => (meta?.ai?.description ?? '').trim().length < 30)
      .map(({ path, meta }) => `${path}: ${meta?.ai?.description ?? '(none)'}`);

    expect(thin).toEqual([]);
  });
});

describe('the deny set is doing something', () => {
  it('refuses an owner-held permission that agents must never have', () => {
    // A guard on the guard: if `agentCan` ever returned `userCan` unchanged,
    // every test above that leans on it would still pass, and the deny set
    // would be decoration. Naming these three here means the sweep notices.
    for (const permission of [
      'workspace:manage_members',
      'ai:manage_agents',
      'automation:manage',
    ] as Permission[]) {
      expect(agentCan('owner', permission)).toBe(false);
    }
  });
});
