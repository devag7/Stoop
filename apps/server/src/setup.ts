import {
  type AuthAttemptLimiter,
  type FirstOwnerInput,
  createFirstOwner,
  needsFirstOwner,
  readClientIp,
  setupToken,
  setupTokenMatches,
} from '@stoop/auth';
import type { Database } from '@stoop/db';
import { AppError } from '@stoop/shared';
import type { FastifyInstance } from 'fastify';

import type { SignIn } from '@stoop/server-core';

/**
 * The one-time setup link that creates a self-hosted install's first owner.
 * The rules are in `packages/auth/src/setup.ts`; this is the HTTP half.
 *
 * Self-hosted only. A hosted project takes sign-ups by email like any other
 * product, and has no shared secret to derive the link from.
 */
export function registerSetupRoutes(
  app: FastifyInstance,
  deps: {
    db: Database;
    signIn: Extract<SignIn, { kind: 'self-host' }>;
    limiter: AuthAttemptLimiter;
  },
): void {
  const { db, signIn, limiter } = deps;
  const expected = setupToken(signIn.jwtSecret);

  /** Whether the link still works. Says nothing a visitor could use. */
  app.get('/api/setup', async () => ({ needed: await needsFirstOwner(db) }));

  app.post('/api/setup/owner', async (request, reply) => {
    const headers = new Headers();
    for (const [key, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(key, value);
    }
    const ip = readClientIp(headers) ?? request.ip ?? 'unknown';
    const verdict = limiter.check(`setup:${ip}`);
    if (!verdict.allowed) {
      reply.header('retry-after', String(verdict.retryAfter));
      return reply.status(429).send({ error: 'Too many attempts. Wait a minute and try again.' });
    }

    const body = (request.body ?? {}) as Partial<FirstOwnerInput> & { token?: unknown };
    // Before anything else, and in constant time.
    if (!setupTokenMatches(body.token, expected)) {
      return reply.status(403).send({
        error: 'That setup link is not right. Copy it again from the install output.',
      });
    }

    try {
      const { userId } = await createFirstOwner(db, signIn.admin, {
        name: body.name ?? '',
        email: body.email ?? '',
        password: body.password ?? '',
      });
      request.log.warn({ userId }, 'setup: the first owner account was created');
      return reply.status(201).send({ userId });
    } catch (error) {
      if (error instanceof AppError) {
        if (error.code === 'CONFLICT') return reply.status(410).send({ error: error.message });
        if (error.code === 'VALIDATION_FAILED') {
          return reply.status(400).send({ error: error.message });
        }
      }
      request.log.error({ err: error }, 'setup: creating the first owner failed');
      return reply.status(500).send({ error: 'The account could not be created. Try again.' });
    }
  });
}

/**
 * Say where the setup link is, once, while nobody has an account. This is how
 * an operator who has lost the installer's output finds it again:
 * `docker compose logs app | grep setup`.
 */
export async function announceSetupLink(
  db: Database,
  signIn: SignIn | null,
  appUrl: string,
  log: { warn: (message: string) => void },
): Promise<void> {
  if (signIn?.kind !== 'self-host') return;
  try {
    if (!(await needsFirstOwner(db))) return;
  } catch {
    return; // The database is not ready; the next boot says it.
  }
  const url = `${appUrl.replace(/\/+$/, '')}/setup?token=${setupToken(signIn.jwtSecret)}`;
  log.warn(`setup: no accounts yet. Create the owner account at ${url}`);
}
