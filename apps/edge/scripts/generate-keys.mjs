// Prints a fresh set of hosted-mode keys. Run it on your own machine:
//
//   pnpm --filter @sprintwire/realtime build && pnpm --filter @sprintwire/edge keys
//
// and paste each value straight into the dashboard named beside it. Nothing is
// written to disk, and nothing here is sent anywhere.
import { randomBytes } from 'node:crypto';

import { generateTicketKeys } from '@sprintwire/realtime';

const tickets = await generateTicketKeys();
const internal = randomBytes(32).toString('base64url');

console.log(`
EDGE_INTERNAL_KEY        ${internal}
  → Vercel (app env) AND Cloudflare (wrangler secret put EDGE_INTERNAL_KEY). Same value in both.

EDGE_TICKET_PRIVATE_KEY  ${tickets.privateKey}
  → Vercel only. This signs tickets; it must never reach the Worker.

EDGE_TICKET_PUBLIC_KEY   ${tickets.publicKey}
  → Cloudflare (wrangler.jsonc vars). Public: it can check tickets, never make them.
`);
