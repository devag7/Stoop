import type { TicketIssuer } from '@stoop/api';
import type { Transaction } from '@stoop/db';
import { TICKET_TTL_SECONDS, importTicketPrivateKey, issueTicket } from '@stoop/realtime';
import { errors } from '@stoop/shared';

/**
 * Sign edge tickets with the hosted deployment's private key
 * (`EDGE_TICKET_PRIVATE_KEY`, base64url PKCS#8 from `pnpm --filter @stoop/edge
 * keys`). The Worker holds only the public half, so it can check a ticket but
 * never make one.
 *
 * The key is imported once, on first use, and kept: importing per request
 * would be a WebCrypto call on every socket open for nothing.
 */
export function createTicketIssuer(
  privateKeyBase64: string,
  options: {
    /**
     * Is this sign-in still live? A ticket is the door to a socket, and a
     * self-hosted socket is refused once its session has ended (signed out, or
     * every other device after a password change). An access token is still
     * accepted for ordinary requests until it expires, up to an hour; without
     * this, that hour would also open sockets on the edge, which checks only
     * the ticket's signature. Hosted passes `resolveTicketPrincipal`.
     */
    isLive?: (principal: { uid: string; sid: string }, db: Transaction) => Promise<boolean>;
  } = {},
): TicketIssuer {
  let key: ReturnType<typeof importTicketPrivateKey> | undefined;
  return {
    async issue(claims, using) {
      // On the request's own transaction (`using.db`), never a pool of our own.
      if (
        options.isLive &&
        !(await options.isLive({ uid: claims.uid, sid: claims.sid }, using.db))
      ) {
        throw errors.unauthenticated();
      }
      key ??= importTicketPrivateKey(privateKeyBase64);
      const now = Date.now();
      const ticket = await issueTicket(await key, { ...claims, now });
      // The ticket's own `exp`: whole seconds from a floored `iat`.
      const expiresAt = (Math.floor(now / 1000) + TICKET_TTL_SECONDS) * 1000;
      return { ticket, expiresAt: new Date(expiresAt).toISOString() };
    },
  };
}
