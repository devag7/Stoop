/**
 * `spendApproval` against a real Postgres.
 *
 * The unit tests in `trpc.test.ts` prove the choke point *decides* correctly
 * given a row. They cannot prove the statements it issues are valid SQL, and
 * this codebase has already shipped a predicate that thirty-one green unit
 * tests asserted on and Postgres rejected (CONTEXT.md §10). The conditional
 * UPDATE here is the whole of single-use enforcement, so it is worth running.
 *
 * ```sh
 * TEST_DATABASE_URL="postgres://sprintwire:sprintwire_e2e@127.0.0.1:55432/sprintwire_e2e" \
 *   pnpm --filter @sprintwire/api test
 * ```
 *
 * SKIPS loudly with no database. It does not pass.
 */

import { randomUUID } from 'node:crypto';

import {
  type Database,
  aiApprovals,
  closeDb,
  createDb,
  eq,
  organizations,
  users,
  workspaces,
} from '@sprintwire/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fingerprintArgs, spendApproval } from './approvals.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

async function probe(url: string | undefined): Promise<string | null> {
  if (!url) return 'neither TEST_DATABASE_URL nor DATABASE_URL is set';
  let db: Database | undefined;
  try {
    db = createDb(url);
    await db.execute('select 1');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    if (db) await closeDb(db);
  }
}

const unreachable = await probe(DATABASE_URL);

if (unreachable) {
  console.warn(
    [
      '',
      'SKIPPED: packages/api/src/lib/approvals.integration.test.ts needs a real Postgres.',
      `  reason: ${unreachable}`,
      '',
      '  Confirm-before-write was NOT verified against a database by this run.',
      '',
    ].join('\n'),
  );
}

/**
 * The reason a promise rejected, following the `cause` chain.
 *
 * Drizzle wraps a driver failure in its own `Failed query: …` error and hangs
 * the Postgres error off `cause`, so a naive `rejects.toThrow(/…_ck/)` matches
 * the wrapper's text and fails even though the constraint did exactly its job.
 * The same helper, and the same reason, as `rls.test.ts`.
 */
async function rejectionReason(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return '<the statement was NOT rejected>';
  } catch (error) {
    const messages: string[] = [];
    let current: unknown = error;
    while (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    }
    return messages.join(' | ');
  }
}

describe.skipIf(unreachable !== null)('spendApproval, against Postgres', () => {
  // biome-ignore lint/style/noNonNullAssertion: describe.skipIf guarantees this ran only when set.
  const url = DATABASE_URL!;
  let db: Database;

  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const suffix = randomUUID().slice(0, 8);

  const PATH = 'workItem.remove';
  const ARGS = { workspaceId, id: randomUUID(), hard: false };

  /** Insert an approval in a given state and return its id. */
  async function given(overrides: Partial<typeof aiApprovals.$inferInsert> = {}): Promise<string> {
    const [row] = await db
      .insert(aiApprovals)
      .values({
        workspaceId,
        userId,
        procedurePath: PATH,
        fingerprint: fingerprintArgs(ARGS),
        args: ARGS,
        risk: 'destructive',
        expiresAt: new Date(Date.now() + 60_000),
        approvedAt: new Date(),
        approvedById: userId,
        ...overrides,
      })
      .returning({ id: aiApprovals.id });
    if (!row) throw new Error('fixture insert returned no row');
    return row.id;
  }

  /** What the choke point would do for the real call this approval is for. */
  function spend(token: string, over: { path?: string; args?: unknown } = {}) {
    return spendApproval({
      db: db as never,
      token,
      workspaceId,
      userId,
      path: over.path ?? PATH,
      fingerprint: fingerprintArgs(over.args ?? ARGS),
    });
  }

  beforeAll(async () => {
    db = createDb(url);
    await db
      .insert(organizations)
      .values({ id: organizationId, name: 'Test', slug: `t-${suffix}` });
    await db.insert(users).values([
      { id: userId, name: 'Ada', email: `ada-${suffix}@example.com` },
      { id: otherUserId, name: 'Bo', email: `bo-${suffix}@example.com` },
    ]);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, organizationId, name: 'Acme', slug: `acme-${suffix}` });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    // Cascades through workspaces and ai_approvals.
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(users).where(eq(users.id, userId));
    await db.delete(users).where(eq(users.id, otherUserId));
    await closeDb(db);
  }, 60_000);

  it('spends a live approval, and refuses the second attempt', async () => {
    // Single-use, which is the property the conditional UPDATE exists for. An
    // approval of "delete the project" that could be replayed would delete it
    // as many times as the agent chose to ask.
    const token = await given();

    await expect(spend(token)).resolves.toBeUndefined();

    const [after] = await db
      .select({ consumedAt: aiApprovals.consumedAt })
      .from(aiApprovals)
      .where(eq(aiApprovals.id, token));
    expect(after?.consumedAt).toBeInstanceOf(Date);

    await expect(spend(token)).rejects.toMatchObject({ code: 'AI_CONFIRMATION_REQUIRED' });
  });

  it('refuses arguments that differ from the ones approved', async () => {
    const token = await given();
    await expect(spend(token, { args: { ...ARGS, hard: true } })).rejects.toMatchObject({
      code: 'AI_CONFIRMATION_REQUIRED',
    });

    // And leaves it spendable, because nothing was authorised.
    await expect(spend(token)).resolves.toBeUndefined();
  });

  it('refuses a different procedure', async () => {
    const token = await given();
    await expect(spend(token, { path: 'project.remove' })).rejects.toMatchObject({
      code: 'AI_CONFIRMATION_REQUIRED',
    });
  });

  it('refuses one nobody has approved', async () => {
    const token = await given({ approvedAt: null, approvedById: null });
    await expect(spend(token)).rejects.toMatchObject({ code: 'AI_CONFIRMATION_REQUIRED' });
  });

  it('refuses an expired one', async () => {
    const token = await given({ expiresAt: new Date(Date.now() - 1000) });
    await expect(spend(token)).rejects.toMatchObject({ code: 'AI_CONFIRMATION_REQUIRED' });
  });

  it("refuses another member's approval, without confirming it exists", async () => {
    const token = await given({ userId: otherUserId, approvedById: otherUserId });
    await expect(spend(token)).rejects.toMatchObject({ code: 'AI_CONFIRMATION_REQUIRED' });
  });

  it('refuses an id that is not an approval at all', async () => {
    await expect(spend(randomUUID())).rejects.toMatchObject({
      code: 'AI_CONFIRMATION_REQUIRED',
    });
  });

  it('will not let the database record a spend that was never approved', async () => {
    // The invariant stated where no future procedure can forget it. If this
    // ever passes, `ai_approvals_consumed_ck` has been dropped and the only
    // thing standing between an agent and an unapproved write is application
    // code that has been wrong before.
    const reason = await rejectionReason(
      given({ approvedAt: null, approvedById: null, consumedAt: new Date() }),
    );
    expect(reason).toMatch(/ai_approvals_consumed_ck/);
  });

  it('will not record an approval with no approver', async () => {
    expect(await rejectionReason(given({ approvedById: null }))).toMatch(
      /ai_approvals_approved_ck/,
    );
  });

  it('will not record a risk it does not recognise', async () => {
    expect(await rejectionReason(given({ risk: 'catastrophic' }))).toMatch(/ai_approvals_risk_ck/);
  });
});
