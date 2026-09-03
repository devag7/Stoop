/**
 * The AI layer: scheduled agents, bring-your-own provider keys, and the audit
 * trail that makes execution authority accountable (PROJECT.md §7).
 *
 * Two rules are encoded structurally rather than by convention:
 *   1. An agent runs as a user. `run_as_user_id` is NOT NULL — there is no
 *      service account, so an agent can never exceed its owner's RBAC.
 *   2. Provider keys are envelope-encrypted. The plaintext key never exists in
 *      a column, and no read endpoint returns `ciphertext`.
 */

import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { bytea, primaryId, softDelete, timestamps } from './_shared.js';
import { channels } from './chat.js';
import { agentDeliveryTargetEnum, aiProviderEnum, runStatusEnum } from './enums.js';
import { users, workspaces } from './identity.js';
import { projects } from './projects.js';
import { workItems } from './work-items.js';

/* -------------------------------------------------------------------------- */
/*  Scheduled agents                                                           */
/* -------------------------------------------------------------------------- */

export const agents = pgTable(
  'agents',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Optional scope narrowing: the agent only sees this project's data. */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),
    description: text('description'),
    avatarUrl: text('avatar_url'),
    isEnabled: boolean('is_enabled').notNull().default(true),

    /** Standard 5-field cron expression, evaluated in `timezone`. */
    cronExpression: text('cron_expression').notNull(),
    timezone: text('timezone').notNull().default('UTC'),

    /** The fixed instruction. Never assembled from user input at run time. */
    prompt: text('prompt').notNull(),
    provider: aiProviderEnum('provider'),
    model: text('model'),
    temperature: numeric('temperature', { precision: 3, scale: 2 }),
    maxSteps: integer('max_steps').notNull().default(12),

    /**
     * Allowlist of tRPC procedure paths this agent may call, e.g.
     * `["workItem.list", "cycle.get", "message.send"]`. Empty = read-only
     * nothing; the runtime intersects this with the run-as user's permissions.
     */
    toolAllowlist: jsonb('tool_allowlist').$type<string[]>().notNull().default([]),
    /** Mutating tools still require approval unless explicitly listed here. */
    autoApproveTools: jsonb('auto_approve_tools').$type<string[]>().notNull().default([]),

    deliveryTarget: agentDeliveryTargetEnum('delivery_target').notNull().default('none'),
    deliveryChannelId: uuid('delivery_channel_id').references(() => channels.id, {
      onDelete: 'set null',
    }),
    deliveryUserId: uuid('delivery_user_id').references(() => users.id, { onDelete: 'set null' }),
    deliveryWorkItemId: uuid('delivery_work_item_id').references(() => workItems.id, {
      onDelete: 'set null',
    }),
    deliveryEmail: text('delivery_email'),
    deliveryWebhookUrl: text('delivery_webhook_url'),

    /** Non-negotiable: the agent inherits this member's permissions. */
    runAsUserId: uuid('run_as_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    lastRunAt: timestamp('last_run_at', { withTimezone: true, mode: 'date' }),
    lastRunStatus: runStatusEnum('last_run_status'),
    lastRunError: text('last_run_error'),
    nextRunAt: timestamp('next_run_at', { withTimezone: true, mode: 'date' }),
    runCount: integer('run_count').notNull().default(0),

    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    uniqueIndex('agents_workspace_name_uq').on(table.workspaceId, table.name),
    index('agents_workspace_idx').on(table.workspaceId),
    index('agents_workspace_enabled_idx').on(table.workspaceId, table.isEnabled),
    // The scheduler's only query.
    index('agents_due_idx').on(table.isEnabled, table.nextRunAt),
    index('agents_project_idx').on(table.projectId),
    index('agents_delivery_channel_idx').on(table.deliveryChannelId),
    index('agents_delivery_user_idx').on(table.deliveryUserId),
    index('agents_delivery_work_item_idx').on(table.deliveryWorkItemId),
    index('agents_run_as_idx').on(table.runAsUserId),
    index('agents_created_by_idx').on(table.createdById),
    check(
      'agents_delivery_target_ck',
      sql`(${table.deliveryTarget} <> 'channel'   OR ${table.deliveryChannelId}  IS NOT NULL)
      AND (${table.deliveryTarget} <> 'direct_message' OR ${table.deliveryUserId} IS NOT NULL)
      AND (${table.deliveryTarget} <> 'work_item_comment' OR ${table.deliveryWorkItemId} IS NOT NULL)
      AND (${table.deliveryTarget} <> 'email'     OR ${table.deliveryEmail}      IS NOT NULL)
      AND (${table.deliveryTarget} <> 'webhook'   OR ${table.deliveryWebhookUrl} IS NOT NULL)`,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Bring-your-own provider keys                                               */
/* -------------------------------------------------------------------------- */

/**
 * Every row is encrypted under its own key.
 *
 * That key is derived — HKDF-SHA256 over the server master key identified by
 * `key_version`, with the row's workspace, provider and id as the info — rather
 * than stored wrapped, which is why there is no `wrapped_key` column here. The
 * property that matters is kept: one row's key is useless against another, and
 * rotating the master key never means asking anybody for their provider key
 * again. The cost is that rotation re-encrypts rows rather than re-wrapping
 * them, which for a handful of keys per workspace is not a cost.
 *
 * `ciphertext`, `iv` and `auth_tag` are AES-256-GCM outputs, and the same row
 * identity is the additional authenticated data — so a ciphertext lifted from
 * one row into another fails to open instead of quietly decrypting into
 * somebody else's workspace.
 *
 * Nothing here is loggable, and no procedure returns these three columns. See
 * `KEY_SUMMARY_COLUMNS` in `routers/ai-key.ts`, which is what enforces that:
 * every read names its columns, so adding one is a decision somebody makes
 * rather than something `select *` does for them.
 */
export const aiKeys = pgTable(
  'ai_keys',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: aiProviderEnum('provider').notNull(),
    label: text('label').notNull().default('default'),

    ciphertext: bytea('ciphertext').notNull(),
    iv: bytea('iv').notNull(),
    /** GCM authentication tag. Without it the ciphertext is malleable. */
    authTag: bytea('auth_tag').notNull(),
    /** Which server master key sealed this row. Drives rotation. */
    keyVersion: integer('key_version').notNull().default(1),

    /** Last four characters, for "which key is this?" in the UI. Never more. */
    hint: text('hint'),
    /** Provider-specific settings: base URL for Ollama/OpenRouter, org id, etc. */
    config: jsonb('config').$type<Record<string, unknown>>(),

    isDefault: boolean('is_default').notNull().default(false),
    /** Hard spend cap in USD per calendar month. `NULL` = uncapped. */
    monthlyBudgetUsd: numeric('monthly_budget_usd', { precision: 12, scale: 2 }),

    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('ai_keys_workspace_provider_label_uq').on(
      table.workspaceId,
      table.provider,
      table.label,
    ),
    index('ai_keys_workspace_idx').on(table.workspaceId),
    index('ai_keys_workspace_provider_idx').on(table.workspaceId, table.provider),
    index('ai_keys_created_by_idx').on(table.createdById),
    index('ai_keys_key_version_idx').on(table.keyVersion),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Audit log                                                                  */
/* -------------------------------------------------------------------------- */

/** One tool call inside a single agent turn. */
export interface ToolCallRecord {
  name: string;
  callId?: string;
  durationMs?: number;
  ok: boolean;
  error?: string;
}

export const aiAuditLog = pgTable(
  'ai_audit_log',
  {
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** The human whose permissions the run executed under. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Set when the run came from a scheduled agent rather than a chat turn. */
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    /** Groups the turns of one assistant conversation. */
    conversationId: uuid('conversation_id'),

    prompt: text('prompt').notNull(),
    /** Where the request entered: `web`, `mcp_stdio`, `mcp_http`, `scheduler`, `automation`. */
    surface: text('surface').notNull().default('web'),
    provider: aiProviderEnum('provider'),
    model: text('model'),

    toolsCalled: jsonb('tools_called').$type<ToolCallRecord[]>().notNull().default([]),
    /** Arguments as sent to each tool, after Zod validation. */
    args: jsonb('args').$type<Record<string, unknown>>(),
    /** Tool results and the final assistant message, with citation ids. */
    result: jsonb('result').$type<Record<string, unknown>>(),

    /**
     * Approval state for confirm-before-write. `false` means the diff was
     * previewed and rejected — those rows are the ones worth reading.
     */
    approved: boolean('approved').notNull().default(false),
    approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'date' }),
    approvedById: uuid('approved_by_id').references(() => users.id, { onDelete: 'set null' }),

    status: runStatusEnum('status').notNull().default('success'),
    error: text('error'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }),
    durationMs: integer('duration_ms'),

    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('ai_audit_log_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('ai_audit_log_workspace_user_idx').on(table.workspaceId, table.userId, table.createdAt),
    index('ai_audit_log_workspace_idx').on(table.workspaceId),
    index('ai_audit_log_user_idx').on(table.userId),
    index('ai_audit_log_agent_idx').on(table.agentId),
    index('ai_audit_log_conversation_idx').on(table.conversationId),
    index('ai_audit_log_approved_by_idx').on(table.approvedById),
    index('ai_audit_log_tools_idx').using('gin', table.toolsCalled),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Confirm-before-write                                                       */
/* -------------------------------------------------------------------------- */

/**
 * One pending or spent approval — the artifact a tool call presents to prove it
 * was permitted (PROJECT.md §7 rule 3).
 *
 * The row *is* the authority, which is why there is no signed token anywhere in
 * this design. A signature would only prove the server issued it, and the
 * server issues one the moment an agent asks — so an agent could mint its own
 * approval by being refused once. Authority has to come from an act of the
 * person: `approved_at` is set by `ai.approve`, which the choke point admits
 * only from a human actor. Until that happens the row is a proposal and nothing
 * will execute against it.
 *
 * Three columns carry the binding, and all three are checked at execution:
 *
 *   `procedure_path`  the tool that may run — not merely "some mutation"
 *   `fingerprint`     a hash of the canonicalised arguments, so approving
 *                     "archive project A" cannot execute "delete project B"
 *   `user_id`         whose permissions it runs under, and who may approve it
 *
 * `consumed_at` makes it single-use. It is set inside the procedure's own
 * transaction, so a mutation that fails after spending its approval un-spends
 * it and the caller retries the change they already approved, rather than
 * approving it twice.
 *
 * `args` is stored rather than derived from the fingerprint because a hash
 * cannot be shown to anybody: it is what the confirmation UI renders, and what
 * an auditor reads back when asking what was actually authorised.
 */
export const aiApprovals = pgTable(
  'ai_approvals',
  {
    /** The approval token itself. Unguessable, and scoped by RLS besides. */
    id: primaryId(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /**
     * Whose permissions the call runs under — and therefore the only person who
     * may approve it. An agent acts for exactly one member; letting a second
     * member approve would launder a permission the first one does not have.
     */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** The tRPC procedure this approves, e.g. `workItem.remove`. */
    procedurePath: text('procedure_path').notNull(),
    /** SHA-256 of the canonicalised arguments. Recomputed from the real call. */
    fingerprint: text('fingerprint').notNull(),
    /** What was proposed, as proposed. Rendered for confirmation, kept for audit. */
    args: jsonb('args').$type<Record<string, unknown>>().notNull(),
    /** Mirrors `.meta({ ai: { risk } })` at the time of proposal. */
    risk: text('risk').notNull(),

    /** The agent run this belongs to, for correlation with `ai_audit_log`. */
    runId: uuid('run_id'),

    /** Short. An approval the user has walked away from must not stay live. */
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),

    /** Null until a human approves. Nothing executes before it is set. */
    approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'date' }),
    approvedById: uuid('approved_by_id').references(() => users.id, { onDelete: 'set null' }),

    /** Null until spent. Set once, inside the approved call's own transaction. */
    consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }),

    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('ai_approvals_workspace_idx').on(table.workspaceId),
    index('ai_approvals_workspace_user_idx').on(table.workspaceId, table.userId),
    index('ai_approvals_run_idx').on(table.runId),
    // The sweep's only query: once `expires_at` has passed the row is history.
    index('ai_approvals_expires_idx').on(table.expiresAt),
    check('ai_approvals_risk_ck', sql`${table.risk} in ('low', 'medium', 'destructive')`),
    // An approval is approved by somebody or by nobody — never half-recorded.
    check(
      'ai_approvals_approved_ck',
      sql`(${table.approvedAt} is null) = (${table.approvedById} is null)`,
    ),
    // The invariant the whole table exists for, stated where it cannot be
    // forgotten: nothing is spent that was never approved.
    check(
      'ai_approvals_consumed_ck',
      sql`${table.consumedAt} is null or ${table.approvedAt} is not null`,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/*  Relations                                                                  */
/* -------------------------------------------------------------------------- */

export const agentsRelations = relations(agents, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [agents.workspaceId], references: [workspaces.id] }),
  project: one(projects, { fields: [agents.projectId], references: [projects.id] }),
  runAs: one(users, { fields: [agents.runAsUserId], references: [users.id] }),
  deliveryChannel: one(channels, {
    fields: [agents.deliveryChannelId],
    references: [channels.id],
  }),
  runs: many(aiAuditLog),
}));

export const aiKeysRelations = relations(aiKeys, ({ one }) => ({
  workspace: one(workspaces, { fields: [aiKeys.workspaceId], references: [workspaces.id] }),
}));

export const aiAuditLogRelations = relations(aiAuditLog, ({ one }) => ({
  workspace: one(workspaces, { fields: [aiAuditLog.workspaceId], references: [workspaces.id] }),
  user: one(users, { fields: [aiAuditLog.userId], references: [users.id] }),
  agent: one(agents, { fields: [aiAuditLog.agentId], references: [agents.id] }),
}));

export const aiApprovalsRelations = relations(aiApprovals, ({ one }) => ({
  workspace: one(workspaces, { fields: [aiApprovals.workspaceId], references: [workspaces.id] }),
  user: one(users, { fields: [aiApprovals.userId], references: [users.id] }),
}));

/* -------------------------------------------------------------------------- */
/*  Inferred types                                                             */
/* -------------------------------------------------------------------------- */

export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;
export type AiKey = typeof aiKeys.$inferSelect;
export type NewAiKey = typeof aiKeys.$inferInsert;
export type AiAuditEntry = typeof aiAuditLog.$inferSelect;
export type NewAiAuditEntry = typeof aiAuditLog.$inferInsert;
export type AiApproval = typeof aiApprovals.$inferSelect;
export type NewAiApproval = typeof aiApprovals.$inferInsert;
export type AiProvider = (typeof aiProviderEnum.enumValues)[number];
export type AgentDeliveryTarget = (typeof agentDeliveryTargetEnum.enumValues)[number];
