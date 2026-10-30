import type { TicketIssuer } from '@stoop/api';
import { TICKET_TTL_SECONDS, importTicketPrivateKey, issueTicket } from '@stoop/realtime';

/**
 * Sign edge tickets with the hosted deployment's private key
 * (`EDGE_TICKET_PRIVATE_KEY`, base64url PKCS#8 from `pnpm --filter @stoop/edge
 * keys`). The Worker holds only the public half, so it can check a ticket but
 * never make one.
 *
 * The key is imported once, on first use, and kept: importing per request
 * would be a WebCrypto call on every socket open for nothing.
 */
export function createTicketIssuer(privateKeyBase64: string): TicketIssuer {
  let key: ReturnType<typeof importTicketPrivateKey> | undefined;
  return {
    async issue(claims) {
      key ??= importTicketPrivateKey(privateKeyBase64);
      const now = Date.now();
      const ticket = await issueTicket(await key, { ...claims, now });
      // The ticket's own `exp`: whole seconds from a floored `iat`.
      const expiresAt = (Math.floor(now / 1000) + TICKET_TTL_SECONDS) * 1000;
      return { ticket, expiresAt: new Date(expiresAt).toISOString() };
    },
  };
}
