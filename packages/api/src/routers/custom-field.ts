import {
  type CustomFieldOption,
  type SQL,
  type Transaction,
  and,
  asc,
  count,
  customFieldDefinitions,
  customFieldValues,
  desc,
  documents,
  eq,
  inArray,
  isNull,
  projects,
  workItems,
} from '@sprintwire/db';
import { errors } from '@sprintwire/shared';
import { z } from 'zod';
import { type FieldSpec, validateFieldValue } from '../lib/custom-field-value.js';
import { append, positionForIndex, rebalance } from '../lib/ordering.js';
import { router, workspaceProcedure } from '../trpc.js';

/**
 * Custom properties — the fields a workspace adds that SprintWire did not ship.
 *
 * A definition declares the field; a value stores one answer as `jsonb`. Two
 * things about that arrangement drive everything below.
 *
 * First, `jsonb` accepts anything, so the definition's `kind` is the only thing
 * that gives a stored value meaning. Every write goes through
 * `validateFieldValue`, and a failure names the field and what it expected —
 * see `../lib/custom-field-value.js`. `kind` itself is deliberately not
 * updatable: changing it would retype every value already stored.
 *
 * Second, `custom_field_values.entity_id` is polymorphic and therefore carries
 * no foreign key. Nothing in the database stops a value being written against
 * an id from another workspace, or against an id that does not exist at all —
 * so `resolveEntity` proves the target exists, is not deleted, and belongs to
 * this workspace before any write. That check is the tenancy boundary for this
 * table.
 */

const uuid = z.string().uuid();
const entityType = z.enum(['work_item', 'project', 'document']);
const fieldKind = z.enum([
  'text',
  'long_text',
  'number',
  'boolean',
  'date',
  'datetime',
  'select',
  'multi_select',
  'user',
  'url',
  'email',
  'currency',
  'files',
  'relation',
]);

/** Stable machine key: what importers, the REST facade and AI tools address. */
const fieldKey = z
  .string()
  .trim()
  .regex(
    /^[a-z][a-z0-9_]{0,63}$/,
    'A field key starts with a letter and uses only lowercase letters, digits and underscores.',
  );

const optionInput = z.object({
  /** Stable id stored on every value. Derived from the label when omitted. */
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i)
    .optional(),
  label: z.string().trim().min(1).max(120),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex colour, e.g. #6b7280.')
    .optional(),
});

const settingsInput = z
  .object({
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    precision: z.number().int().min(0).max(10).optional(),
    currency: z.string().trim().length(3).optional(),
    relationEntity: z.string().trim().max(64).optional(),
    allowMultiple: z.boolean().optional(),
    placeholder: z.string().max(200).optional(),
  })
  .strict();

export const customFieldRouter = router({
  list: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'List the custom field definitions that apply to a project — its own plus the workspace-wide ones. Call this before writing any custom field value: it gives you the definitionId, the kind, and, for select fields, the exact option ids that a value must use.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        /** A project's own fields plus the workspace-wide ones. */
        projectId: uuid.optional(),
        entityType: entityType.default('work_item'),
        /** Restrict to fields available across the whole workspace. */
        workspaceOnly: z.boolean().default(false),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [
        eq(customFieldDefinitions.workspaceId, ctx.workspace.id),
        eq(customFieldDefinitions.entityType, input.entityType),
        isNull(customFieldDefinitions.deletedAt),
      ];

      if (input.workspaceOnly) where.push(isNull(customFieldDefinitions.projectId));

      const rows = await ctx.db
        .select()
        .from(customFieldDefinitions)
        .where(and(...where))
        .orderBy(asc(customFieldDefinitions.position), asc(customFieldDefinitions.key));

      // Scoping is applied here rather than as an OR in the predicate, for the
      // same reason as in `label.list`: the workspace index already narrows to a
      // handful of rows, and a flat AND list is what lets Postgres use it.
      const definitions = input.projectId
        ? rows.filter((d) => d.projectId === null || d.projectId === input.projectId)
        : rows;

      return { definitions };
    }),

  byId: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'Fetch one custom field definition in full, including its options and settings. Use it to check what a field will accept before setting a value.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), id: uuid }))
    .query(async ({ ctx, input }) => {
      const definition = await ctx.db.query.customFieldDefinitions.findFirst({
        where: and(
          eq(customFieldDefinitions.id, input.id),
          eq(customFieldDefinitions.workspaceId, ctx.workspace.id),
          isNull(customFieldDefinitions.deletedAt),
        ),
        with: { project: { columns: { id: true, name: true, key: true } } },
      });

      if (!definition) throw errors.notFound('custom field');
      return definition;
    }),

  create: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Define a new custom property. Omit projectId to make it available across the whole workspace. `kind` fixes what values the field will accept and cannot be changed afterwards, so choose it deliberately; select and multi_select need their options here.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        projectId: uuid.optional(),
        entityType: entityType.default('work_item'),
        key: fieldKey,
        name: z.string().trim().min(1).max(120),
        description: z.string().max(2000).optional(),
        kind: fieldKind,
        options: z.array(optionInput).max(100).default([]),
        settings: settingsInput.default({}),
        defaultValue: z.unknown().optional(),
        isRequired: z.boolean().default(false),
        showOnCard: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;
      const options = normalizeOptions(input.options);

      if (needsOptions(input.kind) && options.length === 0) {
        throw errors.conflict(
          `A ${input.kind} field needs at least one option — otherwise nothing can ever be selected.`,
          { reason: 'options_required', key: input.key, kind: input.kind },
        );
      }

      const spec: FieldSpec = {
        key: input.key,
        name: input.name,
        kind: input.kind,
        options,
        settings: input.settings,
        // A default is optional by nature; requiredness is checked on write.
        isRequired: false,
      };

      if (input.defaultValue !== undefined) {
        const checked = validateFieldValue(spec, input.defaultValue);
        if (!checked.ok) throw validationConflict([checked]);
      }

      return ctx.db.transaction(async (tx) => {
        if (input.projectId) {
          const projectRows = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(
              and(
                eq(projects.id, input.projectId),
                eq(projects.workspaceId, workspaceId),
                isNull(projects.deletedAt),
              ),
            )
            .limit(1);

          if (!projectRows[0]) throw errors.notFound('project');
        }

        // `custom_field_definitions_scope_key_uq` cannot police the
        // workspace-wide case: Postgres treats NULL project_ids as distinct, so
        // it would happily accept two workspace fields keyed "severity".
        const scope: SQL[] = [
          eq(customFieldDefinitions.workspaceId, workspaceId),
          eq(customFieldDefinitions.entityType, input.entityType),
          eq(customFieldDefinitions.key, input.key),
          isNull(customFieldDefinitions.deletedAt),
          input.projectId
            ? eq(customFieldDefinitions.projectId, input.projectId)
            : isNull(customFieldDefinitions.projectId),
        ];

        const clash = await tx
          .select({ id: customFieldDefinitions.id })
          .from(customFieldDefinitions)
          .where(and(...scope))
          .limit(1);

        if (clash[0]) {
          throw errors.conflict(
            `A custom field keyed "${input.key}" already exists in this ${input.projectId ? 'project' : 'workspace'}.`,
            { reason: 'key_taken', key: input.key, definitionId: clash[0].id },
          );
        }

        const lastRows = await tx
          .select({ position: customFieldDefinitions.position })
          .from(customFieldDefinitions)
          .where(
            and(
              eq(customFieldDefinitions.workspaceId, workspaceId),
              eq(customFieldDefinitions.entityType, input.entityType),
            ),
          )
          .orderBy(desc(customFieldDefinitions.position))
          .limit(1);

        const inserted = await tx
          .insert(customFieldDefinitions)
          .values({
            workspaceId,
            projectId: input.projectId,
            entityType: input.entityType,
            key: input.key,
            name: input.name,
            description: input.description,
            kind: input.kind,
            options,
            settings: input.settings,
            defaultValue: input.defaultValue ?? null,
            isRequired: input.isRequired,
            showOnCard: input.showOnCard,
            position: append(lastRows[0]?.position ?? null),
            createdById: ctx.actor.userId,
          })
          .returning({ id: customFieldDefinitions.id, key: customFieldDefinitions.key });

        const created = inserted[0];
        if (!created) throw errors.internal('custom field definition insert returned no row');
        return created;
      });
    }),

  update: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Rename a custom field or change its options, settings, or whether it is required. `kind` is not changeable — every value already stored is typed by it, so a different type of field is a new field.',
        mutation: true,
        risk: 'medium',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(2000).nullable().optional(),
        /** Replaces the whole option list. Values keep referencing option ids. */
        options: z.array(optionInput).max(100).optional(),
        settings: settingsInput.optional(),
        defaultValue: z.unknown().optional(),
        isRequired: z.boolean().optional(),
        showOnCard: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const definition = await loadDefinition(tx, workspaceId, input.id);
        const options = input.options ? normalizeOptions(input.options) : definition.options;

        if (needsOptions(definition.kind) && options.length === 0) {
          throw errors.conflict(
            `A ${definition.kind} field needs at least one option — otherwise nothing can ever be selected.`,
            { reason: 'options_required', key: definition.key, kind: definition.kind },
          );
        }

        if (input.defaultValue !== undefined) {
          const checked = validateFieldValue(
            {
              key: definition.key,
              name: input.name ?? definition.name,
              kind: definition.kind,
              options,
              settings: input.settings ?? definition.settings,
              isRequired: false,
            },
            input.defaultValue,
          );
          if (!checked.ok) throw validationConflict([checked]);
        }

        const updated = await tx
          .update(customFieldDefinitions)
          .set({
            name: input.name,
            description: input.description,
            options: input.options ? options : undefined,
            settings: input.settings,
            defaultValue: input.defaultValue,
            isRequired: input.isRequired,
            showOnCard: input.showOnCard,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(customFieldDefinitions.id, input.id),
              eq(customFieldDefinitions.workspaceId, workspaceId),
            ),
          )
          .returning({ id: customFieldDefinitions.id });

        if (!updated[0]) throw errors.notFound('custom field');
        return { id: updated[0].id };
      });
    }),

  reorder: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Move a custom field to a new slot in the order it is displayed in. Display order only — it changes no stored value.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        /** Destination slot among the fields of the same scope. Clamped server-side. */
        index: z.number().int().min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const definition = await loadDefinition(tx, workspaceId, input.id);

        const scope: SQL[] = [
          eq(customFieldDefinitions.workspaceId, workspaceId),
          eq(customFieldDefinitions.entityType, definition.entityType),
          isNull(customFieldDefinitions.deletedAt),
          definition.projectId
            ? eq(customFieldDefinitions.projectId, definition.projectId)
            : isNull(customFieldDefinitions.projectId),
        ];

        const siblings = await tx
          .select({
            id: customFieldDefinitions.id,
            sortOrder: customFieldDefinitions.position,
          })
          .from(customFieldDefinitions)
          .where(and(...scope))
          .orderBy(asc(customFieldDefinitions.position), asc(customFieldDefinitions.key));

        const others = siblings.filter((s) => s.id !== input.id);
        const { sortOrder: position, shouldRebalance } = positionForIndex(others, input.index);

        await tx
          .update(customFieldDefinitions)
          .set({ position, updatedAt: new Date() })
          .where(eq(customFieldDefinitions.id, input.id));

        // The gap between neighbours ran out. The move above still landed
        // correctly; spread the scope so the next one has room.
        let finalPosition = position;

        if (shouldRebalance) {
          const ordered = [...others];
          ordered.splice(Math.min(input.index, ordered.length), 0, {
            id: input.id,
            sortOrder: position,
          });
          const spread = rebalance(ordered.length);

          for (let i = 0; i < ordered.length; i++) {
            const row = ordered[i];
            const next = spread[i];
            if (!row || next === undefined) continue;
            await tx
              .update(customFieldDefinitions)
              .set({ position: next })
              .where(eq(customFieldDefinitions.id, row.id));
            // Report what was written, not the pre-spread midpoint.
            if (row.id === input.id) finalPosition = next;
          }
        }

        return { id: input.id, position: finalPosition, rebalanced: shouldRebalance };
      });
    }),

  delete: workspaceProcedure
    .meta({
      permission: 'project:manage_settings',
      ai: {
        expose: true,
        description:
          'Delete a custom field definition and every value stored under it. Call it once without `confirm` to learn how many values would be destroyed; pass confirm: true to go through with it. The values cannot be recovered — a value is uninterpretable without the definition that typed it.',
        mutation: true,
        risk: 'destructive',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        id: uuid,
        /** Required when the field already holds values. */
        confirm: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const definition = await loadDefinition(tx, workspaceId, input.id);

        const counted = await tx
          .select({ values: count() })
          .from(customFieldValues)
          .where(
            and(
              eq(customFieldValues.definitionId, input.id),
              eq(customFieldValues.workspaceId, workspaceId),
            ),
          );

        const affected = counted[0]?.values ?? 0;

        if (affected > 0 && !input.confirm) {
          throw errors.conflict(
            `"${definition.name}" holds ${affected} ${affected === 1 ? 'value' : 'values'}, which will be destroyed along with it. Call this again with confirm: true if that is what you want.`,
            {
              reason: 'confirmation_required',
              definitionId: definition.id,
              key: definition.key,
              valueCount: affected,
            },
          );
        }

        // Values are hard-deleted: typed by `kind`, they are unreadable once the
        // definition is gone, and a soft delete would not cascade to them
        // anyway. The definition row is kept so activity-log and audit entries
        // that name it still resolve.
        await tx
          .delete(customFieldValues)
          .where(
            and(
              eq(customFieldValues.definitionId, input.id),
              eq(customFieldValues.workspaceId, workspaceId),
            ),
          );

        await tx
          .update(customFieldDefinitions)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(customFieldDefinitions.id, input.id),
              eq(customFieldDefinitions.workspaceId, workspaceId),
            ),
          );

        return { id: input.id, deletedValues: affected };
      });
    }),

  values: workspaceProcedure
    .meta({
      permission: 'project:read',
      ai: {
        expose: true,
        description:
          'Read the custom field values set on one work item, project or document, keyed by definitionId. Pair with customField.list for each field’s name, kind and options.',
        mutation: false,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        entityType: entityType.default('work_item'),
        entityId: uuid,
      }),
    )
    .query(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        // The same boundary as a write. Values carry no foreign key, so without
        // it an id from another workspace reads as "no values" instead of "not
        // found", and a deleted item keeps answering.
        const target = await findEntity(tx, workspaceId, input.entityType, input.entityId);
        if (!target) throw errors.notFound(input.entityType.replace('_', ' '));

        // No join to the definitions: deleting a definition deletes its values
        // with it, so every row here still has a live definition.
        const values = await tx
          .select({
            definitionId: customFieldValues.definitionId,
            value: customFieldValues.value,
            updatedAt: customFieldValues.updatedAt,
          })
          .from(customFieldValues)
          .where(
            and(
              eq(customFieldValues.workspaceId, workspaceId),
              eq(customFieldValues.entityType, input.entityType),
              eq(customFieldValues.entityId, input.entityId),
            ),
          );

        return { values };
      });
    }),

  setValue: workspaceProcedure
    .meta({
      permission: 'project:update',
      ai: {
        expose: true,
        description:
          'Set one custom field value on a work item, project or document. The value must match the field’s kind — call customField.list first to see the kind and, for select fields, the option ids. A wrong shape is rejected, not coerced.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        definitionId: uuid,
        /** The work item / project / document. Its type comes from the definition. */
        entityId: uuid,
        value: z.unknown(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;
      const userId = ctx.actor.userId;

      return ctx.db.transaction(async (tx) => {
        const definition = await loadDefinition(tx, workspaceId, input.definitionId);
        await resolveEntity(tx, workspaceId, definition, input.entityId);

        const checked = validateFieldValue(toSpec(definition), input.value);
        if (!checked.ok) throw validationConflict([checked]);

        await writeValue(tx, workspaceId, userId, definition, input.entityId, checked.value);

        return { definitionId: definition.id, entityId: input.entityId, value: checked.value };
      });
    }),

  setValues: workspaceProcedure
    .meta({
      permission: 'project:update',
      ai: {
        expose: true,
        description:
          'Set several custom field values on one entity at once. Every value is checked before any is written, and the failure lists every field that was wrong — so a rejected call can be fixed in a single retry rather than one field at a time.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(
      z.object({
        workspaceId: uuid.optional(),
        entityId: uuid,
        values: z
          .array(z.object({ definitionId: uuid, value: z.unknown() }))
          .min(1)
          .max(50),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;
      const userId = ctx.actor.userId;
      const definitionIds = [...new Set(input.values.map((v) => v.definitionId))];

      return ctx.db.transaction(async (tx) => {
        const definitions = await tx
          .select()
          .from(customFieldDefinitions)
          .where(
            and(
              inArray(customFieldDefinitions.id, definitionIds),
              eq(customFieldDefinitions.workspaceId, workspaceId),
              isNull(customFieldDefinitions.deletedAt),
            ),
          );

        if (definitions.length !== definitionIds.length) throw errors.notFound('custom field');

        const byId = new Map(definitions.map((d) => [d.id, d]));
        const first = definitions[0];
        if (!first) throw errors.notFound('custom field');

        // One entity, so one entity type. A mixed batch would mean the entityId
        // is being read as two different things in one write.
        const mixed = definitions.find((d) => d.entityType !== first.entityType);
        if (mixed) {
          throw errors.conflict(
            `These fields belong to different entity types (${first.entityType} and ${mixed.entityType}), so they cannot be set on one entity in a single call.`,
            { reason: 'mixed_entity_types', definitionIds },
          );
        }

        await resolveEntity(tx, workspaceId, first, input.entityId);

        // Validate the whole batch before writing any of it: a partial write
        // would leave the entity in a state the caller never asked for.
        const failures = [];
        const accepted: { definitionId: string; value: unknown }[] = [];

        for (const entry of input.values) {
          const definition = byId.get(entry.definitionId);
          if (!definition) throw errors.notFound('custom field');

          const checked = validateFieldValue(toSpec(definition), entry.value);
          if (checked.ok) accepted.push({ definitionId: definition.id, value: checked.value });
          else failures.push(checked);
        }

        if (failures.length) throw validationConflict(failures);

        for (const entry of accepted) {
          const definition = byId.get(entry.definitionId);
          if (!definition) continue;
          await writeValue(tx, workspaceId, userId, definition, input.entityId, entry.value);
        }

        return { entityId: input.entityId, written: accepted.length };
      });
    }),

  clearValue: workspaceProcedure
    .meta({
      permission: 'project:update',
      ai: {
        expose: true,
        description:
          'Remove a custom field value from an entity, leaving the field unanswered. Refuses on a required field — set a different value there instead.',
        mutation: true,
        risk: 'low',
      },
    })
    .input(z.object({ workspaceId: uuid.optional(), definitionId: uuid, entityId: uuid }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspace.id;

      return ctx.db.transaction(async (tx) => {
        const definition = await loadDefinition(tx, workspaceId, input.definitionId);

        // Clearing is writing null, and null is exactly what a required field
        // rejects. Allowing it here would be a second door into the state the
        // validator exists to prevent.
        if (definition.isRequired) {
          throw errors.conflict(
            `"${definition.name}" is a required field, so it cannot be left empty. Set a different value instead.`,
            { reason: 'field_required', definitionId: definition.id, key: definition.key },
          );
        }

        const deleted = await tx
          .delete(customFieldValues)
          .where(
            and(
              eq(customFieldValues.workspaceId, workspaceId),
              eq(customFieldValues.definitionId, input.definitionId),
              eq(customFieldValues.entityId, input.entityId),
            ),
          )
          .returning({ id: customFieldValues.id });

        return {
          definitionId: input.definitionId,
          entityId: input.entityId,
          cleared: !!deleted[0],
        };
      });
    }),
});

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                     */
/* -------------------------------------------------------------------------- */

type Definition = typeof customFieldDefinitions.$inferSelect;

function toSpec(definition: Definition): FieldSpec {
  return {
    key: definition.key,
    name: definition.name,
    kind: definition.kind,
    options: definition.options,
    settings: definition.settings,
    isRequired: definition.isRequired,
  };
}

function needsOptions(kind: Definition['kind']): boolean {
  return kind === 'select' || kind === 'multi_select';
}

/**
 * Turn the failures into one error the caller — or the agent — can act on.
 *
 * `fieldErrors` is keyed by field key and shaped like the Zod payload the
 * choke point already emits for input validation, so a caller has one format to
 * handle whether the argument or the value was wrong. See `trpc.ts`.
 */
function validationConflict(
  failures: { key: string; issues: string[] }[],
): ReturnType<typeof errors.conflict> {
  const fieldErrors: Record<string, string[]> = {};
  for (const failure of failures) {
    fieldErrors[failure.key] = [...(fieldErrors[failure.key] ?? []), ...failure.issues];
  }

  const summary = failures.flatMap((f) => f.issues).join(' ');
  return errors.conflict(summary, { code: 'VALIDATION_FAILED', fieldErrors });
}

async function loadDefinition(
  tx: Transaction,
  workspaceId: string,
  id: string,
): Promise<Definition> {
  const rows = await tx
    .select()
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.id, id),
        eq(customFieldDefinitions.workspaceId, workspaceId),
        isNull(customFieldDefinitions.deletedAt),
      ),
    )
    .limit(1);

  const definition = rows[0];
  if (!definition) throw errors.notFound('custom field');
  return definition;
}

/**
 * Prove the polymorphic target exists before writing against it.
 *
 * `entity_id` has no foreign key — the table it points at is chosen by
 * `entity_type` — so nothing but this stops a value being written against an id
 * from another workspace, or one that was never real. A project-scoped
 * definition additionally has to match the entity's project: a field defined for
 * one project must not become answerable on another's work.
 */
async function resolveEntity(
  tx: Transaction,
  workspaceId: string,
  definition: Definition,
  entityId: string,
): Promise<void> {
  const target = await findEntity(tx, workspaceId, definition.entityType, entityId);
  if (!target) throw errors.notFound(definition.entityType.replace('_', ' '));

  if (definition.projectId && target.projectId !== definition.projectId) {
    throw errors.conflict(
      `"${definition.name}" is defined for one project only, and this ${definition.entityType.replace('_', ' ')} is not in it.`,
      {
        reason: 'wrong_project',
        definitionId: definition.id,
        expectedProjectId: definition.projectId,
        actualProjectId: target.projectId,
      },
    );
  }
}

async function findEntity(
  tx: Transaction,
  workspaceId: string,
  type: Definition['entityType'],
  entityId: string,
): Promise<{ projectId: string | null } | undefined> {
  if (type === 'work_item') {
    const rows = await tx
      .select({ projectId: workItems.projectId })
      .from(workItems)
      .where(
        and(
          eq(workItems.id, entityId),
          eq(workItems.workspaceId, workspaceId),
          isNull(workItems.deletedAt),
        ),
      )
      .limit(1);
    return rows[0];
  }

  if (type === 'project') {
    const rows = await tx
      .select({ projectId: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.id, entityId),
          eq(projects.workspaceId, workspaceId),
          isNull(projects.deletedAt),
        ),
      )
      .limit(1);
    return rows[0];
  }

  const rows = await tx
    .select({ projectId: documents.projectId })
    .from(documents)
    .where(
      and(
        eq(documents.id, entityId),
        eq(documents.workspaceId, workspaceId),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

/** Upsert on `custom_field_values_definition_entity_uq` — one answer per field. */
async function writeValue(
  tx: Transaction,
  workspaceId: string,
  userId: string,
  definition: Definition,
  entityId: string,
  value: unknown,
): Promise<void> {
  await tx
    .insert(customFieldValues)
    .values({
      workspaceId,
      definitionId: definition.id,
      entityType: definition.entityType,
      entityId,
      value,
      updatedById: userId,
    })
    .onConflictDoUpdate({
      target: [customFieldValues.definitionId, customFieldValues.entityId],
      set: { value, updatedById: userId, updatedAt: new Date() },
    });
}

/**
 * Give every option a stable id and an explicit position.
 *
 * Stored values reference option ids, so an id is not cosmetic — regenerating
 * one on every edit would orphan every value that used it. A supplied id is
 * therefore kept as given; only a missing one is derived from the label.
 */
function normalizeOptions(
  options: { id?: string; label: string; color?: string }[],
): CustomFieldOption[] {
  const seen = new Set<string>();

  return options.map((option, index) => {
    const id = (option.id ?? slugify(option.label) ?? `option_${index + 1}`).toLowerCase();

    if (seen.has(id)) {
      throw errors.conflict(
        `Two options resolve to the same id "${id}". Give them distinct labels, or set ids explicitly.`,
        { reason: 'duplicate_option', optionId: id },
      );
    }
    seen.add(id);

    return {
      id,
      label: option.label,
      ...(option.color ? { color: option.color } : {}),
      position: index,
    };
  });
}

function slugify(label: string): string | undefined {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug.length ? slug.slice(0, 64) : undefined;
}
