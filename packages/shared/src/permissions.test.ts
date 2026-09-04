import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  type Permission,
  ROLES,
  ROLE_PERMISSIONS,
  type Role,
  agentCan,
  can,
  isAtLeast,
} from './permissions.js';

describe('role hierarchy', () => {
  it('orders roles guest < member < admin < owner', () => {
    expect(isAtLeast('owner', 'admin')).toBe(true);
    expect(isAtLeast('admin', 'member')).toBe(true);
    expect(isAtLeast('member', 'guest')).toBe(true);
    expect(isAtLeast('guest', 'member')).toBe(false);
    expect(isAtLeast('member', 'admin')).toBe(false);
  });

  it('treats a role as satisfying itself', () => {
    for (const role of ROLES) {
      expect(isAtLeast(role, role)).toBe(true);
    }
  });
});

describe('permission inheritance', () => {
  it('gives each role every permission of the role below it', () => {
    const ladder: Role[] = ['guest', 'member', 'admin', 'owner'];

    for (let i = 1; i < ladder.length; i++) {
      const lower = ladder[i - 1] as Role;
      const higher = ladder[i] as Role;

      for (const permission of ROLE_PERMISSIONS[lower]) {
        expect(
          can(higher, permission),
          `${higher} should inherit "${permission}" from ${lower}`,
        ).toBe(true);
      }
    }
  });

  it('grants every declared permission to at least the owner', () => {
    // Catches a permission added to the union but never wired into a role,
    // which would otherwise be silently unusable by everyone.
    const unreachable = PERMISSIONS.filter((p) => !can('owner', p));
    expect(unreachable).toEqual([]);
  });

  it('keeps guests out of write and administrative surfaces', () => {
    const forbidden: Permission[] = [
      'workspace:delete',
      'workspace:manage_members',
      'workspace:manage_billing',
      'project:delete',
      'automation:manage',
      'ai:manage_keys',
      'api_token:manage',
      'message:delete_any',
      'import:run',
    ];
    for (const permission of forbidden) {
      expect(can('guest', permission), `guest must not have "${permission}"`).toBe(false);
    }
  });

  it('lets a guest read and contribute, since that is the point of a guest', () => {
    expect(can('guest', 'work_item:read')).toBe(true);
    expect(can('guest', 'work_item:create')).toBe(true);
    expect(can('guest', 'channel:post')).toBe(true);
    expect(can('guest', 'message:delete_own')).toBe(true);
  });
});

describe('agent permissions', () => {
  // These are the guarantees behind docs/PROJECT.md section 7 rule 4. If any of
  // them break, the AI has gained authority it was never meant to have.

  it('never exceeds what the acting user can do', () => {
    for (const role of ROLES) {
      for (const permission of PERMISSIONS) {
        if (agentCan(role, permission)) {
          expect(
            can(role, permission),
            `agent got "${permission}" as ${role} without the user having it`,
          ).toBe(true);
        }
      }
    }
  });

  it('withholds destructive and administrative permissions even from owners', () => {
    const denied: Permission[] = [
      'workspace:delete',
      'workspace:manage_billing',
      'workspace:manage_members',
      'project:delete',
      'ai:manage_keys',
      'api_token:manage',
      'message:delete_any',
    ];

    for (const permission of denied) {
      expect(can('owner', permission), `owner should hold "${permission}"`).toBe(true);
      expect(
        agentCan('owner', permission),
        `agent must NOT hold "${permission}" even as owner`,
      ).toBe(false);
    }
  });

  it('is strictly narrower than the user for the highest role', () => {
    const userCount = PERMISSIONS.filter((p) => can('owner', p)).length;
    const agentCount = PERMISSIONS.filter((p) => agentCan('owner', p)).length;
    expect(agentCount).toBeLessThan(userCount);
  });

  it('still allows the everyday work an assistant exists to do', () => {
    const expected: Permission[] = [
      'work_item:create',
      'work_item:update',
      'work_item:assign',
      'work_item:transition',
      'cycle:manage',
      'channel:post',
      'document:create',
      'ai:use',
    ];
    for (const permission of expected) {
      expect(agentCan('member', permission), `agent should be able to "${permission}"`).toBe(true);
    }
  });

  it('cannot escalate by acting for a guest', () => {
    for (const permission of PERMISSIONS) {
      if (!can('guest', permission)) {
        expect(agentCan('guest', permission)).toBe(false);
      }
    }
  });
});

describe('what an agent may never do, however senior the person', () => {
  /**
   * The rule these share, and the reason the list is not simply "destructive":
   * each one lets an agent create authority that outlives the conversation it
   * was asked for. A person can undo a deleted work item. They cannot undo a
   * standing instruction they never saw.
   */
  const CREATES_STANDING_AUTHORITY: Permission[] = [
    // A scheduled agent with a prompt the agent chose, running as the admin,
    // with its own destructive tools in `auto_approve_tools`.
    'ai:manage_agents',
    // The same shape through the rules engine.
    'automation:manage',
    // A webhook pointing anywhere, forwarding this workspace's changes.
    'workspace:manage_integrations',
  ];

  it.each(CREATES_STANDING_AUTHORITY)(
    'refuses %s to an agent acting for an owner',
    (permission) => {
      expect(can('owner', permission)).toBe(true);
      expect(agentCan('owner', permission)).toBe(false);
    },
  );

  it('still lets an agent do the work it is for', () => {
    // The line is not "anything risky". Bulk-creating work items and archiving
    // a channel are recoverable and are the job; withholding them would leave
    // an assistant that can only read.
    expect(agentCan('admin', 'import:run')).toBe(true);
    expect(agentCan('admin', 'channel:manage')).toBe(true);
    expect(agentCan('member', 'work_item:delete')).toBe(true);
  });

  it('never grants an agent something the person does not have', () => {
    // The other direction, which no amount of denying covers: `agentCan` is a
    // narrowing of `can`, and a bug that made it a *different* set rather than
    // a subset would not show up in any of the assertions above.
    for (const role of ROLES) {
      for (const permission of PERMISSIONS) {
        if (agentCan(role, permission)) expect(can(role, permission)).toBe(true);
      }
    }
  });
});
