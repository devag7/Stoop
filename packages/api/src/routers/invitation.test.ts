import { describe, expect, it } from 'vitest';

import type { OutboundMail } from '../context.js';

import { USER_ID, createFakeDb, fakeContext, uuid } from '../testing/fake-db.js';
import { createCallerFactory } from '../trpc.js';
import { invitationRouter } from './invitation.js';

/**
 * Invitations.
 *
 * The token mechanics are tested where they live, in `@stoop/auth`. What
 * is worth asserting here is what this router adds on top: that an admin cannot
 * use an invitation to mint an owner, that the one-time token is returned to
 * the inviter and nowhere else, and that listing reads this workspace's pending
 * invitations and no others.
 */

const INVITATION_ID = uuid(140);

function invitationRow(over: Record<string, unknown> = {}) {
  return {
    id: INVITATION_ID,
    workspaceId: uuid(1),
    email: 'ada@example.com',
    role: 'member',
    status: 'pending',
    token: 'digest-not-the-token',
    teamIds: [],
    message: null,
    invitedById: USER_ID,
    acceptedByUserId: null,
    acceptedAt: null,
    expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: new Date('2026-09-01'),
    updatedAt: new Date('2026-09-01'),
    ...over,
  };
}

function makeCaller(
  replies: readonly (readonly Record<string, unknown>[])[] = [],
  role: 'owner' | 'admin' | 'member' = 'admin',
  extra: Parameters<typeof fakeContext>[1] = {},
) {
  const fake = createFakeDb({ role, replies });
  return { ...fake, caller: createCallerFactory(invitationRouter)(fakeContext(fake.db, extra)) };
}

/** A mail server that keeps what it was given, or refuses everything. */
function fakeMailer(options: { fail?: boolean } = {}) {
  const sent: OutboundMail[] = [];
  return {
    sent,
    async send(mail: OutboundMail) {
      if (options.fail) throw new Error('connect ECONNREFUSED 127.0.0.1:587');
      sent.push(mail);
    },
  };
}

describe('listing', () => {
  it('reads this workspace’s pending invitations and nothing else', async () => {
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});

    expect(ops[0]?.where).toContain('workspace_id');
    expect(ops[0]?.where).toContain('status');
    expect(ops[0]?.params).toContain('pending');
  });

  it('never selects the token column', async () => {
    // Even the digest has no business leaving the server through a list.
    const { caller, ops } = makeCaller([[]]);
    await caller.list({});
    expect(ops[0]?.columns ?? []).not.toContain('token');
  });

  it('leaves out an invitation whose date has passed', async () => {
    const { caller } = makeCaller([
      [
        {
          id: INVITATION_ID,
          email: 'late@example.com',
          role: 'member',
          status: 'pending',
          expiresAt: new Date(Date.now() - 1_000),
          createdAt: new Date('2026-09-01'),
          invitedById: USER_ID,
        },
      ],
    ]);
    const result = await caller.list({});
    expect(result.invitations).toEqual([]);
  });

  it('refuses a member, who cannot manage people', async () => {
    const { caller } = makeCaller([], 'member');
    await expect(caller.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('inviting', () => {
  it('will not let an admin invite an owner', async () => {
    // Otherwise an admin promotes themselves by inviting a second account.
    const { caller, ops } = makeCaller([], 'admin');
    await expect(caller.create({ email: 'boss@example.com', role: 'owner' })).rejects.toMatchObject(
      { cause: { code: 'FORBIDDEN' } },
    );
    expect(ops.some((op) => op.kind === 'insert')).toBe(false);
  });

  it('returns the token to the inviter, and stores only a digest', async () => {
    const { caller, ops } = makeCaller([[invitationRow()]], 'admin');
    const result = await caller.create({ email: 'Ada@Example.com ', role: 'member' });

    expect(result.token.length).toBeGreaterThan(20);
    const insert = ops.find((op) => op.kind === 'insert');
    expect(insert?.values[0]?.token).not.toBe(result.token);
    // Normalised before it is stored, so acceptance compares like with like.
    expect(insert?.values[0]?.email).toBe('ada@example.com');
  });

  it('lets an owner invite an owner', async () => {
    const { caller } = makeCaller([[invitationRow({ role: 'owner' })]], 'owner');
    const result = await caller.create({ email: 'cofounder@example.com', role: 'owner' });
    expect(result.invitation.role).toBe('owner');
  });
});

describe('revoking', () => {
  it('only touches a pending invitation in this workspace', async () => {
    const { caller, ops } = makeCaller([[invitationRow({ status: 'revoked' })]], 'admin');
    await caller.revoke({ id: INVITATION_ID });

    const update = ops.find((op) => op.kind === 'update');
    expect(update?.where).toContain('workspace_id');
    expect(update?.params).toContain('pending');
  });
});

describe('emailing the invitation', () => {
  const APP_URL = 'https://chat.example.com/';
  // The insert, then the inviter's name and the workspace's, read in the
  // transaction so the email can be written after it.
  const replies = () => [
    [invitationRow()],
    [{ name: 'Dev Agarwalla' }],
    [{ name: 'Acme <Product>' }],
  ];

  it('emails the link to the invited address once it has committed', async () => {
    const mailer = fakeMailer();
    const { caller, ops } = makeCaller(replies(), 'admin', { mailer, appUrl: APP_URL });
    const result = await caller.create({ email: 'ada@example.com', role: 'member' });

    expect(result.emailed).toBe(true);
    expect(mailer.sent).toHaveLength(1);
    const [mail] = mailer.sent;
    expect(mail?.to).toBe('ada@example.com');
    expect(mail?.subject).toBe('Dev Agarwalla invited you to Acme <Product>');
    // The same link the admin is shown, on this install's own address.
    const link = `https://chat.example.com/invite/${uuid(1)}/${result.token}`;
    expect(mail?.text).toContain(link);
    expect(mail?.html).toContain(link);
    // A name from a person is text in the HTML, never markup.
    expect(mail?.html).toContain('Acme &lt;Product&gt;');
    expect(mail?.idempotencyKey).toBe(`invitation:${INVITATION_ID}`);
    // The names were read in this workspace and for this person.
    const reads = ops.filter((op) => op.kind === 'select');
    expect(reads.map((op) => op.table)).toEqual(['users', 'workspaces']);
    expect(reads[0]?.params).toContain(USER_ID);
    expect(reads[1]?.params).toContain(uuid(1));
  });

  it('keeps the invitation and says so when the mail server refuses', async () => {
    const warnings: Record<string, unknown>[] = [];
    const { caller } = makeCaller(replies(), 'admin', {
      mailer: fakeMailer({ fail: true }),
      appUrl: APP_URL,
      log: { warn: (details) => warnings.push(details) },
    });
    const result = await caller.create({ email: 'ada@example.com', role: 'member' });

    expect(result.emailed).toBe(false);
    expect(result.token.length).toBeGreaterThan(20);
    expect(warnings).toHaveLength(1);
    // Logged by id: neither the address nor the token goes in the log.
    expect(warnings[0]?.invitationId).toBe(INVITATION_ID);
    expect(JSON.stringify(warnings)).not.toContain('ada@example.com');
    expect(JSON.stringify(warnings)).not.toContain(result.token);
  });

  it('sends nothing for an invitation that was refused', async () => {
    const mailer = fakeMailer();
    const { caller } = makeCaller([], 'admin', { mailer, appUrl: APP_URL });
    await expect(caller.create({ email: 'boss@example.com', role: 'owner' })).rejects.toThrow();
    expect(mailer.sent).toEqual([]);
  });

  it('tells the invite screen whether it will email', async () => {
    const withMail = makeCaller([[]], 'admin', { mailer: fakeMailer(), appUrl: APP_URL });
    expect((await withMail.caller.list({})).sendsEmail).toBe(true);
    const without = makeCaller([[]], 'admin', { appUrl: APP_URL });
    expect((await without.caller.list({})).sendsEmail).toBe(false);
  });

  it('only shows the link on an install with no email', async () => {
    const { caller, ops } = makeCaller([[invitationRow()]], 'admin', { appUrl: APP_URL });
    const result = await caller.create({ email: 'ada@example.com', role: 'member' });
    expect(result.emailed).toBe(false);
    // Nothing is read for an email that will not be written.
    expect(ops.filter((op) => op.kind === 'select')).toEqual([]);
  });
});
