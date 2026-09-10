/**
 * Identity & tenancy.
 *
 * `users`, `sessions`, `accounts` and `verifications` are the better-auth core
 * tables. They keep better-auth's field semantics exactly; only the physical
 * names differ (plural table names, snake_case columns), which better-auth
 * absorbs through its drizzle adapter options:
 *
 *   betterAuth({
 *     database: drizzleAdapter(db, { provider: 'pg', usePlural: true, schema }),
 *     advanced: { database: { generateId: false } }, // let Postgres default the uuid
 *   })
 *
 * Tenancy: organization -> workspace -> everything else. `workspace_id` is the
 * RLS boundary on every downstream table; see README.
 */

import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { primaryId, softDelete, timestamps } from './_shared.js';
import { invitationStatusEnum, teamRoleEnum, workspaceRoleEnum } from './enums.js';

/* -------------------------------------------------------------------------- */
/*  better-auth core                                                           */
/* -------------------------------------------------------------------------- */

export const users = pgTable(
  'users',
  {
    id: primaryId(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),

    // SprintWire additions (declared to better-auth via `user.additionalFields`).
    displayName: text('display_name'),
    timezone: text('timezone').notNull().default('UTC'),
    locale: text('locale').notNull().default('en'),
    isBot: boolean('is_bot').notNull().default(false),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' }),
    preferences: jsonb('preferences').$type<Record<string, unknown>>(),

    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('users_email_uq').on(table.email),
    index('users_last_seen_idx').on(table.lastSeenAt),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    /** better-auth organization plugin equivalent — the workspace in focus. */
    activeWorkspaceId: uuid('active_workspace_id'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('sessions_token_uq').on(table.token),
    index('sessions_user_idx').on(table.userId),
    index('sessions_expires_idx').on(table.expiresAt),
  ],
);

export const accounts = pgTable(
  'accounts',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /**
     * Who vouched for this identity.
     *
     * An OIDC provider's `iss` claim, or a synthetic stand-in for the providers
     * that have none: `local:credential` for a password, `local:oauth:<id>` for
     * an OAuth provider without an issuer. better-auth derives it and treats
     * `(issuer, account_id)` as the identity key — `provider_id` alone is not
     * unique once one provider id can front several issuers, which is exactly
     * the multi-tenant OIDC case.
     */
    issuer: text('issuer').notNull(),
    /** Provider-side account identifier (subject claim, or the user id for credentials). */
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', {
      withTimezone: true,
      mode: 'date',
    }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', {
      withTimezone: true,
      mode: 'date',
    }),
    scope: text('scope'),
    /** Argon2/scrypt hash for the credential provider. Never a plaintext secret. */
    password: text('password'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('accounts_issuer_account_uq').on(table.issuer, table.accountId),
    index('accounts_user_idx').on(table.userId),
  ],
);

export const verifications = pgTable(
  'verifications',
  {
    id: primaryId(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    ...timestamps(),
  },
  (table) => [
    index('verifications_identifier_idx').on(table.identifier),
    index('verifications_expires_idx').on(table.expiresAt),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Tenancy                                                                    */
/* -------------------------------------------------------------------------- */

export const organizations = pgTable(
  'organizations',
  {
    id: primaryId(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    logoUrl: text('logo_url'),
    /** Billing/limits metadata. Unused in the self-host build, present for parity. */
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('organizations_slug_uq').on(table.slug),
    index('organizations_owner_idx').on(table.ownerId),
  ],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: primaryId(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    logoUrl: text('logo_url'),
    timezone: text('timezone').notNull().default('UTC'),
    /** Feature toggles, default project settings, AI spend caps. */
    settings: jsonb('settings').$type<Record<string, unknown>>(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('workspaces_slug_uq').on(table.slug),
    index('workspaces_organization_idx').on(table.organizationId),
    index('workspaces_created_by_idx').on(table.createdById),
  ],
);

/** A user's membership of a workspace: their role and their planning capacity. */
export const members = pgTable(
  'members',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: workspaceRoleEnum('role').notNull().default('member'),
    /** Weekly planning capacity in hours — drives sprint load and burndown. */
    capacityHours: doublePrecision('capacity_hours').notNull().default(40),
    jobTitle: text('job_title'),

    /**
     * "In a meeting until 3", "🌴 on leave", "🤒 out sick".
     *
     * Per workspace, not per user, and that is the point: the same person is a
     * contractor in one workspace and a full-time employee in another, and
     * "back Monday" is not a fact about them everywhere at once.
     *
     * `statusExpiresAt` is read at the point of display rather than swept by a
     * job. A status that says "until 3" and is still showing at five is worse
     * than no status, and a cleanup job that stops running is exactly how that
     * happens — so an expired status simply stops being returned, and the row
     * is tidied whenever it is next written.
     */
    statusEmoji: text('status_emoji'),
    statusText: text('status_text'),
    statusExpiresAt: timestamp('status_expires_at', { withTimezone: true, mode: 'date' }),

    /**
     * Notifications are held until this passes.
     *
     * Held, not dropped: a notification suppressed during focus time still has
     * to be there afterwards, or "do not disturb" quietly becomes "lose my
     * mentions". Only the delivery is deferred.
     */
    dndUntil: timestamp('dnd_until', { withTimezone: true, mode: 'date' }),
    invitedById: uuid('invited_by_id').references(() => users.id, { onDelete: 'set null' }),
    joinedAt: timestamp('joined_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true, mode: 'date' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('members_workspace_user_uq').on(table.workspaceId, table.userId),
    index('members_workspace_idx').on(table.workspaceId),
    index('members_user_idx').on(table.userId),
    index('members_invited_by_idx').on(table.invitedById),
    index('members_workspace_role_idx').on(table.workspaceId, table.role),
  ],
);

export const teams = pgTable(
  'teams',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    color: text('color'),
    leadId: uuid('lead_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('teams_workspace_name_uq').on(table.workspaceId, table.name),
    index('teams_workspace_idx').on(table.workspaceId),
    index('teams_lead_idx').on(table.leadId),
  ],
);

export const teamMembers = pgTable(
  'team_members',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: teamRoleEnum('role').notNull().default('member'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('team_members_team_user_uq').on(table.teamId, table.userId),
    index('team_members_workspace_idx').on(table.workspaceId),
    index('team_members_team_idx').on(table.teamId),
    index('team_members_user_idx').on(table.userId),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: workspaceRoleEnum('role').notNull().default('member'),
    /** Opaque single-use token; hashed at rest by the API layer. */
    token: text('token').notNull(),
    status: invitationStatusEnum('status').notNull().default('pending'),
    /** Teams the invitee joins on acceptance. */
    teamIds: jsonb('team_ids').$type<string[]>().notNull().default([]),
    message: text('message'),
    invitedById: uuid('invited_by_id').references(() => users.id, { onDelete: 'set null' }),
    acceptedByUserId: uuid('accepted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'date' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('invitations_token_uq').on(table.token),
    // Only one *live* invitation per email per workspace; revoked/expired rows stay
    // for the audit trail and must not block a re-invite.
    uniqueIndex('invitations_workspace_email_pending_uq')
      .on(table.workspaceId, table.email)
      .where(sql`status = 'pending'`),
    index('invitations_workspace_idx').on(table.workspaceId),
    index('invitations_workspace_status_idx').on(table.workspaceId, table.status),
    index('invitations_invited_by_idx').on(table.invitedById),
    index('invitations_accepted_by_idx').on(table.acceptedByUserId),
    index('invitations_email_idx').on(table.email),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const organizationsRelations = relations(organizations, ({ one, many }) => ({
  owner: one(users, { fields: [organizations.ownerId], references: [users.id] }),
  workspaces: many(workspaces),
}));

export const workspacesRelations = relations(workspaces, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [workspaces.organizationId],
    references: [organizations.id],
  }),
  members: many(members),
  teams: many(teams),
  invitations: many(invitations),
}));

export const membersRelations = relations(members, ({ one }) => ({
  workspace: one(workspaces, { fields: [members.workspaceId], references: [workspaces.id] }),
  user: one(users, { fields: [members.userId], references: [users.id] }),
}));

export const teamsRelations = relations(teams, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [teams.workspaceId], references: [workspaces.id] }),
  lead: one(users, { fields: [teams.leadId], references: [users.id] }),
  members: many(teamMembers),
}));

export const teamMembersRelations = relations(teamMembers, ({ one }) => ({
  team: one(teams, { fields: [teamMembers.teamId], references: [teams.id] }),
  user: one(users, { fields: [teamMembers.userId], references: [users.id] }),
}));

export const invitationsRelations = relations(invitations, ({ one }) => ({
  workspace: one(workspaces, { fields: [invitations.workspaceId], references: [workspaces.id] }),
  invitedBy: one(users, { fields: [invitations.invitedById], references: [users.id] }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, { fields: [accounts.userId], references: [users.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
export type Verification = typeof verifications.$inferSelect;
export type NewVerification = typeof verifications.$inferInsert;
export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
export type Workspace = typeof workspaces.$inferSelect;
export type NewWorkspace = typeof workspaces.$inferInsert;
export type Member = typeof members.$inferSelect;
export type NewMember = typeof members.$inferInsert;
export type Team = typeof teams.$inferSelect;
export type NewTeam = typeof teams.$inferInsert;
export type TeamMember = typeof teamMembers.$inferSelect;
export type NewTeamMember = typeof teamMembers.$inferInsert;
export type Invitation = typeof invitations.$inferSelect;
export type NewInvitation = typeof invitations.$inferInsert;
export type WorkspaceRole = (typeof workspaceRoleEnum.enumValues)[number];
export type TeamRole = (typeof teamRoleEnum.enumValues)[number];
