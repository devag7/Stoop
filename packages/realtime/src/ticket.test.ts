import { describe, expect, it } from 'vitest';

import {
  base64UrlDecode,
  base64UrlEncode,
  generateTicketKeys,
  importTicketPrivateKey,
  importTicketPublicKey,
  issueTicket,
  verifyTicket,
} from './ticket.js';

const USER = '00000000-0000-4000-8000-000000000001';
const SESSION = 'session-1';
const WORKSPACE = '00000000-0000-4000-8000-0000000000ff';
const DOC = '00000000-0000-4000-8000-0000000000dd';

async function keys() {
  const pair = await generateTicketKeys();
  return {
    sign: await importTicketPrivateKey(pair.privateKey),
    verify: await importTicketPublicKey(pair.publicKey),
  };
}

describe('realtime tickets', () => {
  it('round-trips the claims it was issued with', async () => {
    const { sign, verify } = await keys();
    const ticket = await issueTicket(sign, {
      aud: 'realtime',
      uid: USER,
      sid: SESSION,
      ws: WORKSPACE,
    });
    const result = await verifyTicket(verify, ticket, 'realtime');
    expect(result).toMatchObject({
      ok: true,
      claims: { uid: USER, sid: SESSION, ws: WORKSPACE, aud: 'realtime' },
    });
  });

  it('carries the document on a collab ticket and requires it', async () => {
    const { sign, verify } = await keys();
    const ticket = await issueTicket(sign, {
      aud: 'collab',
      uid: USER,
      sid: SESSION,
      ws: WORKSPACE,
      doc: DOC,
    });
    expect(await verifyTicket(verify, ticket, 'collab')).toMatchObject({
      ok: true,
      claims: { doc: DOC },
    });

    const noDoc = await issueTicket(sign, {
      aud: 'collab',
      uid: USER,
      sid: SESSION,
      ws: WORKSPACE,
    });
    expect(await verifyTicket(verify, noDoc, 'collab')).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses a ticket for the other audience', async () => {
    const { sign, verify } = await keys();
    const ticket = await issueTicket(sign, {
      aud: 'realtime',
      uid: USER,
      sid: SESSION,
      ws: WORKSPACE,
    });
    expect(await verifyTicket(verify, ticket, 'collab')).toEqual({ ok: false, reason: 'audience' });
  });

  it('expires', async () => {
    const { sign, verify } = await keys();
    const issuedAt = Date.UTC(2026, 0, 1);
    const ticket = await issueTicket(sign, {
      aud: 'realtime',
      uid: USER,
      sid: SESSION,
      ws: WORKSPACE,
      now: issuedAt,
      ttlSeconds: 60,
    });
    expect((await verifyTicket(verify, ticket, 'realtime', issuedAt + 59_000)).ok).toBe(true);
    expect(await verifyTicket(verify, ticket, 'realtime', issuedAt + 60_000)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('refuses a ticket whose claims were edited after signing', async () => {
    const { sign, verify } = await keys();
    const ticket = await issueTicket(sign, {
      aud: 'realtime',
      uid: USER,
      sid: SESSION,
      ws: WORKSPACE,
    });
    const [body, signature] = ticket.split('.') as [string, string];
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(body)));
    claims.ws = '00000000-0000-4000-8000-0000000000ee';
    const forged = `${base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)))}.${signature}`;
    expect(await verifyTicket(verify, forged, 'realtime')).toEqual({
      ok: false,
      reason: 'signature',
    });
  });

  it('refuses a ticket signed by a different key', async () => {
    const mine = await keys();
    const theirs = await keys();
    const ticket = await issueTicket(theirs.sign, {
      aud: 'realtime',
      uid: USER,
      sid: SESSION,
      ws: WORKSPACE,
    });
    expect(await verifyTicket(mine.verify, ticket, 'realtime')).toEqual({
      ok: false,
      reason: 'signature',
    });
  });

  it.each(['', 'nodot', 'a.b.c', '.x', 'x'.repeat(5000)])(
    'treats %j as malformed',
    async (junk) => {
      const { verify } = await keys();
      expect(await verifyTicket(verify, junk, 'realtime')).toMatchObject({ ok: false });
    },
  );
});
