/**
 * Permission model.
 *
 * This file is the only definition of who can do what. The tRPC procedure layer
 * enforces it, the AI agent runtime inherits it, and the MCP server inherits it
 * through the same path — see docs/PROJECT.md §4 and §7.
 *
 * The agent never gets its own permissions. It runs inside the caller's session
 * and is bounded by exactly this table. That is a structural guarantee, not a
 * prompt instruction.
 */

export const ROLES = ['owner', 'admin', 'member', 'guest'] as const;
export type Role = (typeof ROLES)[number];

/** Higher wins. Used for "at least this role" comparisons. */
const ROLE_RANK: Record<Role, number> = {
  guest: 0,
  member: 1,
  admin: 2,
  owner: 3,
};

export const PERMISSIONS = [
  // Workspace
  'workspace:read',
  'workspace:update',
  'workspace:delete',
  'workspace:manage_members',
  'workspace:manage_billing',
  'workspace:manage_integrations',

  // Projects
  'project:create',
  'project:read',
  'project:update',
  'project:delete',
  'project:manage_settings',

  // Work items
  'work_item:create',
  'work_item:read',
  'work_item:update',
  'work_item:delete',
  'work_item:assign',
  'work_item:transition',

  // Planning
  'cycle:manage',
  'module:manage',
  'automation:manage',
  'team:manage',
  'goal:manage',
  'intake:triage',

  // Time
  'time:log',
  'time:read_all',

  // Chat
  'channel:create',
  'channel:read',
  'channel:post',
  'channel:manage',
  'message:delete_own',
  'message:delete_any',

  // Documents
  'document:create',
  'document:read',
  'document:update',
  'document:delete',

  // AI
  'ai:use',
  'ai:manage_keys',
  'ai:manage_agents',
  'ai:read_audit_log',

  // Data
  'import:run',
  'export:run',
  'api_token:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const GUEST: Permission[] = [
  'workspace:read',
  'project:read',
  'work_item:read',
  'work_item:create',
  'channel:read',
  'channel:post',
  'message:delete_own',
  'document:read',
];

const MEMBER: Permission[] = [
  ...GUEST,
  'project:create',
  'project:update',
  'work_item:update',
  'work_item:delete',
  'work_item:assign',
  'work_item:transition',
  'cycle:manage',
  'module:manage',
  'goal:manage',
  'intake:triage',
  'time:log',
  'channel:create',
  'document:create',
  'document:update',
  'document:delete',
  'ai:use',
  'export:run',
];

const ADMIN: Permission[] = [
  ...MEMBER,
  'workspace:update',
  'workspace:manage_members',
  'workspace:manage_integrations',
  'project:delete',
  'project:manage_settings',
  'automation:manage',
  'team:manage',
  // Everyone's hours, not only your own. A timesheet is about a person, so
  // reading the whole workspace's is a management action rather than a
  // reporting convenience.
  'time:read_all',
  'channel:manage',
  'message:delete_any',
  'ai:manage_keys',
  'ai:manage_agents',
  'ai:read_audit_log',
  'import:run',
  'api_token:manage',
];

const OWNER: Permission[] = [...ADMIN, 'workspace:delete', 'workspace:manage_billing'];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  guest: new Set(GUEST),
  member: new Set(MEMBER),
  admin: new Set(ADMIN),
  owner: new Set(OWNER),
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function isAtLeast(role: Role, minimum: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

/**
 * Permissions the AI agent may exercise on the caller's behalf.
 *
 * Deliberately narrower than the caller's own set: destructive and
 * administrative actions are excluded even for owners, because an agent
 * misreading an instruction should never be able to delete a workspace or
 * rotate credentials. Anything removed here is still available to the human
 * through the UI.
 */
const AGENT_DENIED: ReadonlySet<Permission> = new Set<Permission>([
  'workspace:delete',
  'workspace:manage_billing',
  'workspace:manage_members',
  'project:delete',
  'ai:manage_keys',
  'api_token:manage',
  'message:delete_any',

  /*
   * The three below were added in Phase 4, when scheduled agents made the hole
   * they leave reachable. Each is a way for an agent to build itself a path
   * that runs *later*, with nobody watching — which defeats confirm-before-write
   * without ever touching it.
   *
   * `ai:manage_agents` is the sharpest: an agent acting for an admin could
   * create a scheduled agent, choose its prompt, set `run_as_user_id` to that
   * admin, and put its own destructive tools in `auto_approve_tools`. One
   * approved call becomes a standing, unattended version of itself.
   *
   * `automation:manage` is the same shape through the rules engine — a trigger
   * the agent chooses, firing an action nobody confirms.
   *
   * `workspace:manage_integrations` is an exfiltration channel rather than an
   * escalation: a webhook can point anywhere, and an agent that can add one can
   * send this workspace's changes to an address of its choosing.
   *
   * `import:run` and `channel:manage` are deliberately *not* here. Bulk-creating
   * work items and archiving a channel are both recoverable and both squarely
   * within "do this work for me", which is the thing an agent is for. The line
   * is not "destructive"; it is "creates authority that outlives the
   * conversation".
   */
  'ai:manage_agents',
  'automation:manage',
  'workspace:manage_integrations',

  /*
   * Timesheets are the one record in this product with money attached, and
   * they are attributed to a person by name. An agent writing billable hours
   * under somebody's identity is not a destructive act and not an escalation —
   * it is a forgery, and the person it names is the one who has to answer for
   * it. Logging time stays a thing a human does.
   *
   * Reading is not denied: "how long did this take" is an ordinary question
   * and `time:read_all` is already admin-only.
   */
  'time:log',
]);

export function agentCan(role: Role, permission: Permission): boolean {
  if (AGENT_DENIED.has(permission)) return false;
  return can(role, permission);
}
