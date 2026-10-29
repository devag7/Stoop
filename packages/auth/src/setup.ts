/**
 * The first account on a self-hosted install, made from a one-time setup link.
 *
 * ## Why this exists
 *
 * Sign-up needs email (nobody could confirm an address without it), and an
 * invitation needs somebody already inside. On a fresh install with no mail
 * server, that left no way in at all. The installer prints a link instead:
 * `APP_URL/setup?token=…`. Opening it creates the owner, confirmed, and the
 * link stops working the moment anyone has an account.
 *
 * ## Why the token is derived, not stored
 *
 * It is an HMAC of a fixed label under `AUTH_JWT_SECRET`, so the installer can
 * print it, the server can log it and check it, and nothing new has to be kept
 * in `.env` or the database. Whoever holds that secret can already mint admin
 * tokens for the sign-in server, so the link grants nothing they could not
 * already do. It is single-use in effect: it only works while there is no
 * person with an account (`stoop_has_human_users`, migration 0003).
 *
 * ## Why a lock
 *
 * Two people opening the link at once must not both become owners. The check
 * and the account creation happen under one transaction-scoped advisory lock,
 * so the second waits, sees the first owner, and is told the install is set up.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

import { type Database, type GoTrueAdmin, GoTrueError, sql } from '@stoop/db';
import { errors } from '@stoop/shared';
import { z } from 'zod';

import { PASSWORD_LENGTH } from './redeem.js';

/** What the token is an HMAC of. Versioned, so a new scheme cannot match an old link. */
const SETUP_TOKEN_LABEL = 'stoop:first-owner:v1';

/** Arbitrary but fixed: every process creating the first owner must pick the same key. */
const SETUP_LOCK = 4_120_771_903_118;

/**
 * The setup token for an install: 32 URL-safe characters (192 bits).
 * `infra/install.sh` computes the same value with openssl; a test pins the two.
 */
export function setupToken(jwtSecret: string): string {
  return createHmac('sha256', jwtSecret).update(SETUP_TOKEN_LABEL).digest('base64url').slice(0, 32);
}

/** Constant-time: how much of a guess matched must not show in how long it took. */
export function setupTokenMatches(presented: unknown, expected: string): boolean {
  if (typeof presented !== 'string') return false;
  const given = Buffer.from(presented);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length) return false;
  return timingSafeEqual(given, wanted);
}

/** Whether nobody has an account yet, so the setup link still works. */
export async function needsFirstOwner(db: Database): Promise<boolean> {
  const [row] = await db.execute<{ yes: boolean }>(
    sql`select public.stoop_has_human_users() as yes`,
  );
  return row?.yes !== true;
}

export const firstOwnerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string(),
});

export type FirstOwnerInput = z.input<typeof firstOwnerSchema>;

/**
 * Create the first owner. The caller has already checked the token.
 *
 * Throws CONFLICT (`reason: already_set_up`) once anyone has an account, and
 * VALIDATION_FAILED for a bad name, address or password, before anything is
 * created. The account is confirmed: whoever holds the install's own secret
 * vouches for the address. The profile trigger (migration 0003) makes the
 * `users` row, which is what closes the link for the next caller.
 */
export async function createFirstOwner(
  db: Database,
  admin: GoTrueAdmin,
  input: FirstOwnerInput,
): Promise<{ userId: string }> {
  const parsed = firstOwnerSchema.safeParse(input);
  if (!parsed.success) throw errors.invalid('Some values were not valid.');
  const data = parsed.data;

  const bytes = Buffer.byteLength(data.password, 'utf8');
  if (data.password.length < PASSWORD_LENGTH.min || bytes > PASSWORD_LENGTH.max) {
    throw errors.invalid(
      `Use a password between ${PASSWORD_LENGTH.min} and ${PASSWORD_LENGTH.max} characters.`,
    );
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SETUP_LOCK})`);

    if (!(await needsFirstOwner(tx as unknown as Database))) {
      throw errors.conflict('This install already has an owner. Sign in instead.', {
        reason: 'already_set_up',
      });
    }

    try {
      const user = await admin.createUser({
        email: data.email,
        password: data.password,
        emailConfirm: true,
        name: data.name,
      });
      return { userId: user.id };
    } catch (error) {
      if (
        error instanceof GoTrueError &&
        (error.code === 'weak_password' || error.status === 422)
      ) {
        throw errors.invalid(error.message);
      }
      throw error;
    }
  });
}
