import { agentLink } from '@/lib/content/markdown';
import { edition, siteUrl } from '@/lib/edition';
import { CONTACT_EMAIL, perPersonMonthly } from '@/lib/marketing';
import { PUBLIC_PAGES, type PageGroup } from '@/lib/site';
import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

const SECTIONS: { group: PageGroup; heading: string }[] = [
  { group: 'product', heading: 'Product' },
  { group: 'company', heading: 'Company' },
  { group: 'legal', heading: 'Optional' },
];

/**
 * A summary of the site for AI assistants and agents, in the llmstxt.org
 * format: a title, a one-line summary, the key facts, then links to every
 * public page (its Markdown version where one exists). Google has said it does
 * not use this file; other assistants and coding agents do.
 */
export function GET() {
  if (edition() === 'self-host') notFound();
  const links = SECTIONS.map(({ group, heading }) => {
    const lines = PUBLIC_PAGES.filter((page) => page.group === group).map(
      (page) => `- [${page.name}](${agentLink(page.path)}): ${page.description}`,
    );
    return `## ${heading}\n\n${lines.join('\n')}`;
  }).join('\n\n');

  const body = `# Stoop

> Stoop is an open-source Slack alternative: team chat with channels, threads, DMs, huddles, collaborative docs and an AI assistant, hosted at ${siteUrl()} or self-hosted for free.

- Pricing: the hosted service is free for now; every workspace is on Free. Paid plans are not on sale yet: Pro is planned at ${perPersonMonthly('pro', 'USD', false)} (${perPersonMonthly('pro', 'INR', false)}) and Business at ${perPersonMonthly('business', 'USD', false)} (${perPersonMonthly('business', 'INR', false)}) per person per month.
- Licence: Apache-2.0. The self-hosted edition is the same code with no plan limits.
- AI: the assistant uses the workspace's own provider key and asks before it changes anything; Claude can work in a workspace over MCP.
- Contact: ${CONTACT_EMAIL}
- Everything on one page: ${siteUrl()}/llms-full.txt

${links}
`;
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
