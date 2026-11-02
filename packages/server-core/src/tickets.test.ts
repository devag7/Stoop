import type { Transaction } from '@stoop/db';
import { generateTicketKeys, importTicketPublicKey, verifyTicket } from '@stoop/realtime';
import { describe, expect, it } from 'vitest';

import { createTicketIssuer } from './tickets.js';

/** The request's transaction, as a procedure passes it. Only `isLive` would touch it. */
const using = { db: {} as Transaction };

describe('the edge ticket issuer', () => {
  it('signs tickets the matching public key accepts, and says when they end', async () => {
    const keys = await generateTicketKeys();
    const issuer = createTicketIssuer(keys.privateKey);
    const publicKey = await importTicketPublicKey(keys.publicKey);

    const claims = {
      aud: 'realtime' as const,
      uid: 'a0000000-0000-4000-8000-000000000001',
      sid: 'b0000000-0000-4000-8000-000000000002',
      ws: 'c0000000-0000-4000-8000-000000000003',
    };
    const { ticket, expiresAt } = await issuer.issue(claims, using);
    const verified = await verifyTicket(publicKey, ticket, 'realtime');
    expect(verified).toMatchObject({ ok: true, claims });
    if (!verified.ok) return;
    expect(Date.parse(expiresAt)).toBe(verified.claims.exp * 1000);
  });

  it('is refused by any other key', async () => {
    const issuer = createTicketIssuer((await generateTicketKeys()).privateKey);
    const otherPublic = await importTicketPublicKey((await generateTicketKeys()).publicKey);
    const { ticket } = await issuer.issue(
      {
        aud: 'realtime',
        uid: 'a0000000-0000-4000-8000-000000000001',
        sid: 's',
        ws: 'c0000000-0000-4000-8000-000000000003',
      },
      using,
    );
    expect((await verifyTicket(otherPublic, ticket, 'realtime')).ok).toBe(false);
  });

  it('refuses a sign-in that has ended, before signing anything', async () => {
    const asked: { uid: string; sid: string }[] = [];
    const issuer = createTicketIssuer((await generateTicketKeys()).privateKey, {
      isLive: async (principal) => {
        asked.push(principal);
        return false;
      },
    });
    const claims = {
      aud: 'realtime' as const,
      uid: 'a0000000-0000-4000-8000-000000000001',
      sid: 'b0000000-0000-4000-8000-000000000002',
      ws: 'c0000000-0000-4000-8000-000000000003',
    };
    await expect(issuer.issue(claims, using)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(asked).toEqual([{ uid: claims.uid, sid: claims.sid }]);
  });
});
