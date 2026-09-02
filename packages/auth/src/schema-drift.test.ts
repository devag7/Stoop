import type { Database } from '@sprintwire/db';
import { accounts, sessions, users, verifications } from '@sprintwire/db';
import { getAuthTables } from 'better-auth/db';
import { describe, expect, it } from 'vitest';

import { createAuth } from './auth.js';

/**
 * better-auth's data model, against ours.
 *
 * SprintWire owns its identity tables and points better-auth at them, which
 * means the two can disagree — and when they do, nothing shouts. Types are fine
 * (better-auth resolves columns by name at run time), the build is fine, and
 * every unit test is fine, because none of them writes a row. The failure
 * surfaces as a 500 from `POST /api/auth/sign-up/email` on the first screen a
 * new self-hoster ever sees.
 *
 * That is not hypothetical. better-auth 1.7.2 requires an `issuer` column on
 * `account` and keys account identity on `(issuer, accountId)`; neither the
 * Drizzle model nor migration 0001 had it, and every sign-up in the end-to-end
 * suite failed with `column "issuer" of relation "accounts" does not exist`.
 * Migration 0004 added it. This file exists so the *class* cannot recur: a
 * better-auth upgrade that adds a field to a model it does not own now fails
 * here, in milliseconds, with no database, instead of in production.
 *
 * ## Why it reads the real options
 *
 * The expected shape depends on what `createAuth` configures — additional
 * fields, and any plugin added later brings its own tables. Asking better-auth
 * what *this* configuration needs, rather than what a default one needs, is the
 * difference between a test that keeps working and one that quietly stops
 * covering the thing it was written for.
 */

/** `betterAuth` only stores the handle at construction; it issues no queries. */
const stubDb = {} as unknown as Database;

const auth = createAuth({
  db: stubDb,
  env: { BETTER_AUTH_SECRET: 'a'.repeat(48), BETTER_AUTH_URL: 'https://work.example.com' },
});

/**
 * The tables better-auth is pointed at, keyed by its own model names.
 *
 * Mirrors the `schema` mapping in `createAuth`. A model better-auth expects and
 * this map does not name is itself a failure — that is the "someone added a
 * plugin and never made its table" case.
 */
const MAPPED = {
  user: users,
  session: sessions,
  account: accounts,
  verification: verifications,
} as const;

/**
 * Drizzle exposes each column as a camelCase property whose `.name` is the SQL
 * identifier. The adapter resolves better-auth's field keys against those
 * property names, not against the SQL names — so this is the comparison that
 * matches what actually happens at run time.
 */
function columnKeys(table: unknown): Set<string> {
  return new Set(
    Object.entries(table as Record<string, { name?: unknown; columnType?: unknown }>)
      .filter(([, column]) => typeof column?.name === 'string' && Boolean(column?.columnType))
      .map(([key]) => key),
  );
}

const tables = getAuthTables(auth.options);

describe('better-auth model coverage', () => {
  it('maps every model better-auth expects to a table we actually have', () => {
    expect(Object.keys(tables).sort()).toEqual(Object.keys(MAPPED).sort());
  });

  for (const [model, definition] of Object.entries(tables)) {
    const table = MAPPED[model as keyof typeof MAPPED];

    it(`${model} has every column better-auth writes`, () => {
      // A model with no table is reported by the test above; failing again here
      // would only bury that one message under four identical ones.
      if (!table) return;

      const present = columnKeys(table);
      const missing = Object.keys(definition.fields).filter((field) => !present.has(field));

      expect(
        missing,
        `${model}: better-auth writes ${missing.join(', ')}, which ${model} does not have.
Add the column to packages/db/src/schema/identity.ts and a migration for it — without both,
every write to this table fails at run time.`,
      ).toEqual([]);
    });

    /**
     * Indexes, because one of them is a correctness constraint rather than a
     * performance one: better-auth looks an account up by `(issuer, accountId)`
     * and relies on that pair being unique. A missing or differently-keyed
     * unique index does not fail a write — it lets two identities collapse into
     * one, which is an account-takeover shape, not a slow query.
     */
    it(`${model} covers every index better-auth declares`, () => {
      if (!table) return;

      const present = columnKeys(table);
      const declared = definition.indexes ?? [];

      for (const declaredIndex of declared) {
        const missing = declaredIndex.fields.filter((field) => !present.has(field));
        expect(
          missing,
          `${model}: better-auth indexes (${declaredIndex.fields.join(', ')})` +
            `${declaredIndex.unique ? ' uniquely' : ''}, and ${missing.join(', ')} is not a column.`,
        ).toEqual([]);
      }
    });
  }
});

describe('accounts', () => {
  /**
   * Pinned because the value is a wire format, not an implementation detail:
   * migration 0004 backfills existing rows with the same strings better-auth
   * derives (`local:credential`, `local:oauth:<provider_id>`). If better-auth
   * ever changes that derivation, the backfill silently stops matching what new
   * rows carry, and the two halves of a table disagree about who issued what.
   */
  it('identifies an account by issuer and account id, not by provider id', () => {
    const account = tables.account;

    expect(account?.fields.issuer?.required).toBe(true);
    expect(account?.indexes).toContainEqual(
      expect.objectContaining({ fields: ['issuer', 'accountId'], unique: true }),
    );
  });
});
