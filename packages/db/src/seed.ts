/**
 * Development seed.
 *
 *   pnpm --filter @sprintwire/db build && pnpm --filter @sprintwire/db seed
 *
 * Creates the smallest complete slice that makes the app worth opening: an
 * account you can sign in with, an organization, a workspace, a project with the
 * default five-state workflow, labels, an estimate scale, eighteen work items
 * spread across states and priorities, a few sub-items and relations, and one
 * active cycle. Prints the credentials at the end.
 *
 * ## Idempotent
 *
 * Safe to run any number of times. Every id is derived deterministically from a
 * fixed string (see {@link stableId}), so a second run updates the same rows
 * rather than creating a parallel universe of duplicates. That also means you
 * can edit the data below, re-run, and see the change — a seed that only ever
 * `INSERT ... ON CONFLICT DO NOTHING`s quietly stops reflecting its own source.
 *
 * ## Row-level security
 *
 * Every tenant table is under a `FORCE`d policy since
 * `0002_row_level_security.sql`, and FORCE applies to the owner too. So the
 * tenant half of this script runs inside `withWorkspaceScope`. Global tables
 * (`users`, `organizations`, `workspaces`) are written outside it — see the
 * migration header for why those are exempt.
 *
 * ## Password hashing
 *
 * The `accounts.password` hash has to be one better-auth's credential provider
 * will accept, and better-auth lives a layer above this package. Rather than
 * invert the dependency, {@link hashPassword} reproduces its scheme exactly:
 * scrypt, N=16384 r=16 p=1 dkLen=64, NFKC-normalised password, random 16-byte
 * hex salt, stored as `salt:hexkey`. That is a real coupling; it is written down
 * here so it is findable, and `verifySeedPassword` below lets a test pin it.
 * If sign-in with the seeded credentials ever stops working, check this first.
 */

import { createHash, randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { sql } from 'drizzle-orm';
import { type Database, closeDb, createDb } from './client.js';
import {
  SORT_ORDER_STEP,
  accounts,
  cycles,
  estimatePoints,
  estimates,
  labels,
  members,
  organizations,
  projects,
  states,
  users,
  workItemAssignees,
  workItemLabels,
  workItemRelations,
  workItems,
  workspaces,
} from './schema/index.js';
import { withWorkspaceScope } from './scoped.js';

/* -------------------------------------------------------------------------- */
/*  Deterministic identifiers                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A stable UUID for a seed object, derived from its name.
 *
 * Deterministic ids are what make re-running safe: `ON CONFLICT (id) DO UPDATE`
 * needs the id to be the same every time, and inventing them randomly would
 * make the second run insert a second copy of everything.
 *
 * Shaped as a v5 UUID (version and variant bits set) so it is well-formed
 * anywhere a UUID is expected — including the `::uuid` cast inside the RLS
 * policies.
 */
function stableId(name: string): string {
  const bytes = Buffer.from(createHash('sha256').update(`sprintwire.seed:${name}`).digest());
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);

  const hex = bytes.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/* -------------------------------------------------------------------------- */
/*  Passwords                                                                  */
/* -------------------------------------------------------------------------- */

/** better-auth's parameters, byte for byte. See the module header. */
const SCRYPT = { N: 16384, r: 16, p: 1, dkLen: 64 } as const;

// `promisify(scrypt)` resolves to the three-argument overload and loses the
// options bag, so the wrapper is written out.
const scrypt = (password: string, salt: string): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      SCRYPT.dkLen,
      {
        N: SCRYPT.N,
        r: SCRYPT.r,
        p: SCRYPT.p,
        // Node's default maxmem is 32 MiB and these parameters need 32 MiB
        // exactly, so the default fails by a hair. better-auth doubles it too.
        maxmem: 128 * SCRYPT.N * SCRYPT.r * 2,
      },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });

function derive(password: string, salt: string): Promise<Buffer> {
  return scrypt(password.normalize('NFKC'), salt);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await derive(password, salt)).toString('hex')}`;
}

/** The verification half, exported so a test can pin the format. */
export async function verifySeedPassword(hash: string, password: string): Promise<boolean> {
  const [salt, key] = hash.split(':');
  if (!salt || !key) return false;
  return (await derive(password, salt)).toString('hex') === key;
}

/* -------------------------------------------------------------------------- */
/*  What gets created                                                          */
/* -------------------------------------------------------------------------- */

const ORG_ID = stableId('organization:acme');
const WORKSPACE_ID = stableId('workspace:acme');
const USER_ID = stableId('user:owner');
/**
 * A second person, so the parts of the product that need two — a DM, a huddle,
 * an assignment to somebody else, an invitation accepted — can be tried on a
 * fresh install without creating an account by hand and verifying its email in
 * the database.
 */
const SECOND_USER_ID = stableId('user:ada');
export const SECOND_USER_EMAIL = 'ada@sprintwire.local';
const PROJECT_ID = stableId('project:eng');
const ESTIMATE_ID = stableId('estimate:fibonacci');
const CYCLE_ID = stableId('cycle:sprint-1');

/** The default five-state workflow. `group` is what drives board and burndown. */
const STATES = [
  { key: 'backlog', name: 'Backlog', group: 'backlog', color: '#94a3b8', isDefault: true },
  { key: 'todo', name: 'Todo', group: 'unstarted', color: '#64748b', isDefault: false },
  { key: 'in_progress', name: 'In Progress', group: 'started', color: '#f59e0b', isDefault: false },
  { key: 'in_review', name: 'In Review', group: 'started', color: '#8b5cf6', isDefault: false },
  { key: 'done', name: 'Done', group: 'completed', color: '#22c55e', isDefault: false },
] as const;

const LABELS = [
  { key: 'bug', name: 'bug', color: '#ef4444' },
  { key: 'feature', name: 'feature', color: '#3b82f6' },
  { key: 'chore', name: 'chore', color: '#a3a3a3' },
  { key: 'design', name: 'design', color: '#ec4899' },
  { key: 'infra', name: 'infra', color: '#14b8a6' },
] as const;

/** Fibonacci points. `weight` is what velocity maths actually sums. */
const ESTIMATE_POINTS = [
  { key: 0, value: '0', weight: 0 },
  { key: 1, value: '1', weight: 1 },
  { key: 2, value: '2', weight: 2 },
  { key: 3, value: '3', weight: 3 },
  { key: 4, value: '5', weight: 5 },
  { key: 5, value: '8', weight: 8 },
] as const;

type StateKey = (typeof STATES)[number]['key'];
type LabelKey = (typeof LABELS)[number]['key'];
type Priority = 'none' | 'low' | 'medium' | 'high' | 'urgent';

interface SeedItem {
  key: string;
  title: string;
  description: string;
  state: StateKey;
  priority: Priority;
  labels: LabelKey[];
  /** Assign to the seeded user. */
  assigned?: boolean;
  /** Include in the active cycle. */
  inCycle?: boolean;
  /** Fibonacci `key` from ESTIMATE_POINTS. */
  points?: number;
  /** `key` of the parent item — makes this a sub-item. */
  parent?: string;
}

const ITEMS: SeedItem[] = [
  {
    key: 'auth-sso',
    title: 'Single sign-on with OIDC',
    description: 'Wire better-auth to a generic OIDC provider and cover the discovery document.',
    state: 'in_progress',
    priority: 'high',
    labels: ['feature'],
    assigned: true,
    inCycle: true,
    points: 5,
  },
  {
    key: 'board-dnd',
    title: 'Drag and drop on the board',
    description: 'Fractional sort keys so a reorder writes one row instead of renumbering.',
    state: 'in_progress',
    priority: 'high',
    labels: ['feature', 'design'],
    assigned: true,
    inCycle: true,
    points: 5,
  },
  {
    key: 'board-dnd-keyboard',
    title: 'Keyboard-accessible reordering',
    description: 'Move an item with the keyboard alone, announced to a screen reader.',
    state: 'todo',
    priority: 'medium',
    labels: ['design'],
    parent: 'board-dnd',
    inCycle: true,
    points: 2,
  },
  {
    key: 'board-dnd-touch',
    title: 'Touch drag on small screens',
    description: 'Long-press to pick up; auto-scroll the column near the edge.',
    state: 'backlog',
    priority: 'low',
    labels: ['design'],
    parent: 'board-dnd',
    points: 2,
  },
  {
    key: 'rls',
    title: 'Row-level security on every tenant table',
    description: 'ENABLE + FORCE, one policy per table, and a transaction-local scope helper.',
    state: 'done',
    priority: 'urgent',
    labels: ['infra'],
    assigned: true,
    inCycle: true,
    points: 8,
  },
  {
    key: 'rls-ci',
    title: 'CI check: every workspace_id table has a policy',
    description: 'Fail the build when a new tenant table ships without one.',
    state: 'todo',
    priority: 'high',
    labels: ['infra'],
    parent: 'rls',
    points: 2,
  },
  {
    key: 'search-fts',
    title: 'Full-text search across work items and messages',
    description: 'Postgres FTS over the generated search_tsv columns, ranked and workspace-scoped.',
    state: 'in_review',
    priority: 'medium',
    labels: ['feature'],
    assigned: true,
    inCycle: true,
    points: 5,
  },
  {
    key: 'cmdk',
    title: 'Command palette',
    description: 'Trigram fuzzy match on titles; keyboard-first navigation to anything.',
    state: 'todo',
    priority: 'medium',
    labels: ['feature', 'design'],
    inCycle: true,
    points: 3,
  },
  {
    key: 'cycle-burndown',
    title: 'Cycle burndown chart',
    description: 'Remaining weight per day against the ideal line, from estimate point weights.',
    state: 'todo',
    priority: 'medium',
    labels: ['feature'],
    points: 3,
  },
  {
    key: 'notif-digest',
    title: 'Daily notification digest',
    description: 'Batch the noisy notification types into one email per day per member.',
    state: 'backlog',
    priority: 'low',
    labels: ['feature'],
    points: 3,
  },
  {
    key: 'import-csv',
    title: 'CSV importer',
    description:
      'Map arbitrary columns onto work items; idempotent on external_source/external_id.',
    state: 'backlog',
    priority: 'medium',
    labels: ['feature'],
    points: 5,
  },
  {
    key: 'bug-tz',
    title: 'Due dates shift by a day for UTC+13 users',
    description: 'A date column is being round-tripped through a timestamp somewhere.',
    state: 'todo',
    priority: 'urgent',
    labels: ['bug'],
    assigned: true,
    inCycle: true,
    points: 2,
  },
  {
    key: 'bug-ws-reconnect',
    title: 'Websocket does not reconnect after laptop sleep',
    description: 'Backoff never fires because the close event arrives before the online event.',
    state: 'in_progress',
    priority: 'high',
    labels: ['bug'],
    assigned: true,
    points: 3,
  },
  {
    key: 'bug-avatar',
    title: 'Avatar uploads over 5 MB fail silently',
    description: 'The S3 error is swallowed; the UI shows the old image and no message.',
    state: 'backlog',
    priority: 'low',
    labels: ['bug'],
    points: 1,
  },
  {
    key: 'chore-deps',
    title: 'Upgrade to Drizzle 0.44',
    description: 'Mostly types; check the generated SQL diff before merging.',
    state: 'done',
    priority: 'low',
    labels: ['chore'],
    points: 1,
  },
  {
    key: 'chore-otel',
    title: 'OpenTelemetry spans on the procedure layer',
    description: 'One span per procedure, workspace id as an attribute, never the payload.',
    state: 'todo',
    priority: 'medium',
    labels: ['chore', 'infra'],
    points: 3,
  },
  {
    key: 'docs-selfhost',
    title: 'Self-host quickstart',
    description: 'install.sh walkthrough, the four containers, and the backup/restore drill.',
    state: 'in_review',
    priority: 'medium',
    labels: ['chore'],
    assigned: true,
    points: 2,
  },
  {
    key: 'mcp-tools',
    title: 'Expose the procedure layer as MCP tools',
    description: 'Generated from the tRPC router, so the tool surface can never drift.',
    state: 'backlog',
    priority: 'high',
    labels: ['feature'],
    points: 8,
  },
];

/** Mirrored pairs, the way the API layer writes them: both directions stored. */
const RELATIONS = [
  { source: 'board-dnd', target: 'cmdk', type: 'blocks' },
  { source: 'cmdk', target: 'board-dnd', type: 'blocked_by' },
  { source: 'search-fts', target: 'cmdk', type: 'relates_to' },
  { source: 'cmdk', target: 'search-fts', type: 'relates_to' },
] as const;

/* -------------------------------------------------------------------------- */
/*  The seed                                                                   */
/* -------------------------------------------------------------------------- */

export interface SeedCredentials {
  email: string;
  password: string;
}

export interface SeedResult extends SeedCredentials {
  organizationId: string;
  workspaceId: string;
  workspaceSlug: string;
  projectId: string;
  projectKey: string;
  workItemCount: number;
}

function isoDate(offsetDays: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  // biome-ignore lint/style/noNonNullAssertion: an ISO string always has a date part.
  return d.toISOString().split('T')[0]!;
}

export async function seed(db: Database, credentials: SeedCredentials): Promise<SeedResult> {
  const passwordHash = await hashPassword(credentials.password);

  /* --- Global tables: no workspace_id, no policy, written directly. ------- */

  await db
    .insert(users)
    .values({
      id: USER_ID,
      name: 'Dev Owner',
      email: credentials.email,
      // Pre-verified so a local install does not need working SMTP to sign in.
      emailVerified: true,
      displayName: 'Dev',
      timezone: 'UTC',
    })
    .onConflictDoUpdate({
      target: users.id,
      set: { name: 'Dev Owner', email: credentials.email, emailVerified: true },
    });

  // better-auth's credential provider looks this up by (issuer, accountId), and
  // derives `local:credential` as the issuer for a password account. Seeding a
  // different string here produces a row the credential provider cannot find,
  // which presents as "wrong password" for a password that is perfectly correct.
  await db
    .insert(accounts)
    .values({
      id: stableId('account:owner-credential'),
      userId: USER_ID,
      issuer: 'local:credential',
      accountId: USER_ID,
      providerId: 'credential',
      password: passwordHash,
    })
    .onConflictDoUpdate({
      target: accounts.id,
      // Rehashed every run: the salt is random, so the stored hash differs each
      // time even when the password does not. That is correct, not churn.
      set: { password: passwordHash },
    });

  await db
    .insert(users)
    .values({
      id: SECOND_USER_ID,
      name: 'Ada Lovelace',
      email: SECOND_USER_EMAIL,
      emailVerified: true,
      displayName: 'Ada',
      timezone: 'UTC',
    })
    .onConflictDoUpdate({
      target: users.id,
      set: { name: 'Ada Lovelace', email: SECOND_USER_EMAIL, emailVerified: true },
    });

  await db
    .insert(accounts)
    .values({
      id: stableId('account:ada-credential'),
      userId: SECOND_USER_ID,
      issuer: 'local:credential',
      accountId: SECOND_USER_ID,
      providerId: 'credential',
      // The same development password as the owner. Two passwords to remember
      // for two fake people on a local install is friction with no benefit.
      password: passwordHash,
    })
    .onConflictDoUpdate({ target: accounts.id, set: { password: passwordHash } });

  await db
    .insert(organizations)
    .values({ id: ORG_ID, name: 'Acme', slug: 'acme', ownerId: USER_ID })
    .onConflictDoUpdate({ target: organizations.id, set: { name: 'Acme', ownerId: USER_ID } });

  await db
    .insert(workspaces)
    .values({
      id: WORKSPACE_ID,
      organizationId: ORG_ID,
      name: 'Acme Product',
      slug: 'acme-product',
      description: 'Seeded workspace. Everything here is fake.',
      createdById: USER_ID,
    })
    .onConflictDoUpdate({
      target: workspaces.id,
      set: { name: 'Acme Product', description: 'Seeded workspace. Everything here is fake.' },
    });

  /* --- Tenant tables: FORCE'd RLS applies to the owner too. --------------- */

  const workItemCount = await withWorkspaceScope(db, WORKSPACE_ID, async (tx) => {
    await tx
      .insert(members)
      .values({
        id: stableId('member:owner'),
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        role: 'owner',
        jobTitle: 'Founding engineer',
      })
      .onConflictDoUpdate({ target: members.id, set: { role: 'owner' } });

    // A member, not an admin, so role-gated screens can be seen from both sides.
    await tx
      .insert(members)
      .values({
        id: stableId('member:ada'),
        workspaceId: WORKSPACE_ID,
        userId: SECOND_USER_ID,
        role: 'member',
        jobTitle: 'Product engineer',
      })
      .onConflictDoUpdate({
        target: members.id,
        set: { role: 'member', deactivatedAt: null },
      });

    await tx
      .insert(projects)
      .values({
        id: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        name: 'Engineering',
        key: 'ENG',
        description: 'The seeded project. Open the board and it has something on it.',
        status: 'in_progress',
        visibility: 'workspace',
        leadId: USER_ID,
        startDate: isoDate(-30),
        targetDate: isoDate(60),
        workItemSequence: ITEMS.length,
        createdById: USER_ID,
      })
      .onConflictDoUpdate({
        target: projects.id,
        set: {
          name: 'Engineering',
          status: 'in_progress',
          // Never backwards. This used to write `ITEMS.length` on every run, so
          // re-seeding a database somebody had since filed a task in dragged the
          // counter below the highest sequence in use — and every create after
          // that claimed a number already taken and failed on the
          // (project_id, sequence) unique index.
          workItemSequence: sql`greatest(${projects.workItemSequence}, excluded.work_item_sequence)`,
        },
      });

    const stateIds = new Map<StateKey, string>();
    for (const [index, state] of STATES.entries()) {
      const id = stableId(`state:${state.key}`);
      stateIds.set(state.key, id);
      await tx
        .insert(states)
        .values({
          id,
          workspaceId: WORKSPACE_ID,
          projectId: PROJECT_ID,
          name: state.name,
          group: state.group,
          color: state.color,
          position: index * SORT_ORDER_STEP,
          isDefault: state.isDefault,
        })
        .onConflictDoUpdate({
          target: states.id,
          set: { name: state.name, group: state.group, position: index * SORT_ORDER_STEP },
        });
    }

    const labelIds = new Map<LabelKey, string>();
    for (const [index, label] of LABELS.entries()) {
      const id = stableId(`label:${label.key}`);
      labelIds.set(label.key, id);
      await tx
        .insert(labels)
        .values({
          id,
          workspaceId: WORKSPACE_ID,
          projectId: PROJECT_ID,
          name: label.name,
          color: label.color,
          sortOrder: index * SORT_ORDER_STEP,
        })
        .onConflictDoUpdate({ target: labels.id, set: { name: label.name, color: label.color } });
    }

    await tx
      .insert(estimates)
      .values({
        id: ESTIMATE_ID,
        workspaceId: WORKSPACE_ID,
        projectId: PROJECT_ID,
        name: 'Fibonacci',
        description: 'Story points.',
        type: 'points',
        isActive: true,
      })
      .onConflictDoUpdate({ target: estimates.id, set: { name: 'Fibonacci', isActive: true } });

    const pointIds = new Map<number, string>();
    for (const point of ESTIMATE_POINTS) {
      const id = stableId(`estimate-point:${point.key}`);
      pointIds.set(point.key, id);
      await tx
        .insert(estimatePoints)
        .values({
          id,
          workspaceId: WORKSPACE_ID,
          estimateId: ESTIMATE_ID,
          key: point.key,
          value: point.value,
          weight: point.weight,
          position: point.key * SORT_ORDER_STEP,
        })
        .onConflictDoUpdate({
          target: estimatePoints.id,
          set: { value: point.value, weight: point.weight },
        });
    }

    await tx
      .insert(cycles)
      .values({
        id: CYCLE_ID,
        workspaceId: WORKSPACE_ID,
        projectId: PROJECT_ID,
        name: 'Sprint 1',
        description: 'The cycle in flight.',
        // Straddles today so the cycle is genuinely active, whenever you run this.
        startDate: isoDate(-5),
        endDate: isoDate(9),
        status: 'active',
        ownerId: USER_ID,
        createdById: USER_ID,
      })
      .onConflictDoUpdate({
        target: cycles.id,
        set: { status: 'active', startDate: isoDate(-5), endDate: isoDate(9) },
      });

    /* --- Work items. Parents before children, so parent_id resolves. ------ */

    const ordered = [...ITEMS].sort((a, b) => Number(!!a.parent) - Number(!!b.parent));
    const itemIds = new Map<string, string>();
    for (const item of ITEMS) itemIds.set(item.key, stableId(`work-item:${item.key}`));

    let sequence = 0;
    for (const item of ordered) {
      sequence += 1;
      // biome-ignore lint/style/noNonNullAssertion: every key was just registered above.
      const id = itemIds.get(item.key)!;
      const stateId = stateIds.get(item.state) ?? null;
      const done = item.state === 'done';

      await tx
        .insert(workItems)
        .values({
          id,
          workspaceId: WORKSPACE_ID,
          projectId: PROJECT_ID,
          parentId: item.parent ? (itemIds.get(item.parent) ?? null) : null,
          sequence,
          title: item.title,
          description: item.description,
          stateId,
          priority: item.priority,
          cycleId: item.inCycle ? CYCLE_ID : null,
          estimatePointId: item.points === undefined ? null : (pointIds.get(item.points) ?? null),
          targetDate: item.inCycle ? isoDate(9) : null,
          completedAt: done ? new Date() : null,
          sortOrder: sequence * SORT_ORDER_STEP,
          createdById: USER_ID,
          updatedById: USER_ID,
        })
        .onConflictDoUpdate({
          target: workItems.id,
          set: {
            title: item.title,
            description: item.description,
            stateId,
            priority: item.priority,
            cycleId: item.inCycle ? CYCLE_ID : null,
          },
        });

      if (item.assigned) {
        await tx
          .insert(workItemAssignees)
          .values({
            id: stableId(`assignee:${item.key}`),
            workspaceId: WORKSPACE_ID,
            workItemId: id,
            userId: USER_ID,
            assignedById: USER_ID,
          })
          .onConflictDoNothing({ target: workItemAssignees.id });
      }

      for (const labelKey of item.labels) {
        const labelId = labelIds.get(labelKey);
        if (!labelId) continue;
        await tx
          .insert(workItemLabels)
          .values({
            id: stableId(`work-item-label:${item.key}:${labelKey}`),
            workspaceId: WORKSPACE_ID,
            workItemId: id,
            labelId,
          })
          .onConflictDoNothing({ target: workItemLabels.id });
      }
    }

    for (const relation of RELATIONS) {
      const sourceId = itemIds.get(relation.source);
      const targetId = itemIds.get(relation.target);
      if (!sourceId || !targetId) continue;

      await tx
        .insert(workItemRelations)
        .values({
          id: stableId(`relation:${relation.source}:${relation.target}:${relation.type}`),
          workspaceId: WORKSPACE_ID,
          sourceId,
          targetId,
          relationType: relation.type,
          createdById: USER_ID,
        })
        .onConflictDoNothing({ target: workItemRelations.id });
    }

    return sequence;
  });

  return {
    ...credentials,
    organizationId: ORG_ID,
    workspaceId: WORKSPACE_ID,
    workspaceSlug: 'acme-product',
    projectId: PROJECT_ID,
    projectKey: 'ENG',
    workItemCount,
  };
}

/* -------------------------------------------------------------------------- */
/*  CLI                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Seeding writes a *known* password into an account. On a production database
 * that is not a mess to clean up, it is a publicly-guessable owner login on a
 * live tenant. Refuse by default, and make the override loud enough that nobody
 * types it by accident.
 */
function refuseInProduction(): string | null {
  if (process.env.NODE_ENV !== 'production') return null;
  if (process.env.SEED_FORCE === '1') return null;

  return [
    'Refusing to seed: NODE_ENV=production.',
    '',
    'This script creates an account with a password from the environment (or a',
    'well-known default) and marks it verified. Against a real database that is a',
    'usable owner login for anyone who has read this file.',
    '',
    'If you genuinely mean it — a staging box mislabelled production, a demo',
    'instance — set SEED_FORCE=1 and a SEED_PASSWORD nobody else knows.',
  ].join('\n');
}

async function main(): Promise<void> {
  const refusal = refuseInProduction();
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Cannot seed.');
    process.exit(1);
  }

  const credentials: SeedCredentials = {
    email: process.env.SEED_EMAIL ?? 'dev@sprintwire.local',
    password: process.env.SEED_PASSWORD ?? 'sprintwire-dev',
  };

  const db = createDb(url, { max: 1 });

  try {
    const result = await seed(db, credentials);

    console.log('');
    console.log('  Seeded.');
    console.log('');
    console.log(`    sign in as   ${result.email}`);
    console.log(`    password     ${result.password}`);
    console.log(`    second user  ${SECOND_USER_EMAIL} (same password)`);
    console.log('');
    console.log(`    workspace    ${result.workspaceSlug}`);
    console.log(`    project      ${result.projectKey} (Engineering)`);
    console.log(`    work items   ${result.workItemCount} across 5 states, 1 active cycle`);
    console.log('');
    console.log('  Development credentials. Never point this at anything real.');
    console.log('');
  } finally {
    await closeDb(db);
  }
}

// Only when executed directly, so importing `seed()` from a test or a script
// does not rewrite the developer's database as a side effect. `pathToFileURL`
// rather than string-concatenating `file://` — the latter breaks on any install
// path containing a space, which a home directory is entitled to have.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error('Seeding failed. The database may be partially seeded; re-run to finish.');
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
  });
}
