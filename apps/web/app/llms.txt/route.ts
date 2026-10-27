import { edition, siteUrl } from '@/lib/edition';
import { CONTACT_EMAIL, perPersonMonthly } from '@/lib/marketing';
import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

/** A plain-text summary for AI assistants that read websites (llmstxt.org). */
export function GET() {
  if (edition() === 'self-host') notFound();
  const base = siteUrl();
  const body = `# Stoop

> Open-source team chat: channels, threads, DMs, huddles, collaborative docs, workflows and an AI assistant. A cheaper alternative to Slack, hosted or self-hosted.

- Pricing: Free; Pro ${perPersonMonthly('pro', 'USD', false)} (${perPersonMonthly('pro', 'INR', false)}) and Business ${perPersonMonthly('business', 'USD', false)} (${perPersonMonthly('business', 'INR', false)}) per person per month; 20% off yearly.
- Self-hosting is free with every feature (Apache-2.0).
- The AI assistant uses the workspace's own provider key; Claude can operate a workspace over MCP.

## Pages

- [Home](${base}/)
- [Pricing](${base}/pricing)
- [Self-host](${base}/self-host)
- [Contact](${base}/contact): ${CONTACT_EMAIL}
`;
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
