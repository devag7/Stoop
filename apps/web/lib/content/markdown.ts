import { PLANS, type PlanId } from '@stoop/shared/plans';
import { CONTACT_EMAIL, OPERATOR, SLACK_PRICES, perPersonMonthly } from '../marketing';
import { type PublicPage, absoluteUrl, hasMarkdown, markdownPath, publicPage } from '../site';
import { CONTACT_ANSWER, CONTACT_TOPICS } from './contact';
import { DEMO, FEATURES, HOME_ANSWER, HOME_FAQ, SELF_HOST_PASSAGE } from './home';
import { PLANS_PASSAGE, PRICING_ANSWER, PRICING_FAQ } from './pricing';
import {
  INSTALL_COMMAND,
  INSTALL_STEPS,
  PARTS,
  SELF_HOST_ANSWER,
  SELF_HOST_PASSAGE as SELF_HOST_DETAIL,
  SELF_HOST_FAQ,
} from './self-host';
import {
  COMPARE_ROWS,
  SLACK_ALT_ANSWER,
  SLACK_ALT_FAQ,
  SLACK_ALT_WHY,
  SLACK_STILL_BETTER,
} from './slack-alternative';
import type { Faq } from './types';

/**
 * Markdown versions of the public pages, for AI agents and assistants that
 * read the web. Built from the same content modules as the pages, so the two
 * cannot drift. Served at `/<page>.md` and to any request for a page that
 * asks for `Accept: text/markdown`.
 */

function faq(items: Faq[]): string {
  return items.map((item) => `### ${item.q}\n\n${item.a}`).join('\n\n');
}

function plansTable(): string {
  const order: PlanId[] = ['free', 'pro', 'business'];
  const price = (plan: PlanId) =>
    plan === 'free'
      ? 'Free'
      : `${perPersonMonthly(plan, 'USD', false)} / ${perPersonMonthly(plan, 'INR', false)} (yearly: ${perPersonMonthly(plan, 'USD', true)} / ${perPersonMonthly(plan, 'INR', true)})`;
  const history = (plan: PlanId) => {
    const days = PLANS[plan].entitlements.historyDays;
    return days === null ? 'Unlimited' : `${days} days`;
  };
  const rows = order.map(
    (plan) =>
      `| ${PLANS[plan].name} | ${price(plan)} | ${history(plan)} | ${PLANS[plan].entitlements.huddleParticipants} |`,
  );
  return [
    '| Plan | Per person per month | Message history | People in a huddle |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

const BODIES: Record<string, () => string> = {
  '/': () => `${HOME_ANSWER}

## What can a team do in Stoop?

${Object.values(FEATURES)
  .map((feature) => `- **${feature.title}.** ${feature.body}`)
  .join('\n')}

## ${DEMO.question}

${DEMO.answer}

## How much cheaper than Slack is Stoop?

Stoop Pro is ${perPersonMonthly('pro', 'USD', false)} against Slack Pro at $${SLACK_PRICES.pro.toFixed(2)}; Stoop Business is ${perPersonMonthly('business', 'USD', false)} against Slack Business+ at $${SLACK_PRICES.businessPlus}. Per person per month, billed monthly; Slack's prices from slack.com/pricing, ${SLACK_PRICES.checkedOn}. Full comparison: ${absoluteUrl('/slack-alternative')}

## Can I run Stoop myself, for free?

${SELF_HOST_PASSAGE}

## How much does Stoop cost?

${plansTable()}

## Frequently asked questions

${faq(HOME_FAQ)}`,

  '/slack-alternative': () => `${SLACK_ALT_ANSWER}

## Why do teams switch from Slack?

${SLACK_ALT_WHY.join('\n\n')}

## How does Stoop compare with Slack?

| | Stoop | Slack |
| --- | --- | --- |
${COMPARE_ROWS.map((row) => `| ${row.label} | ${row.stoop} | ${row.slack} |`).join('\n')}

Prices per person per month in US dollars. Slack's plans as published on slack.com/pricing, ${SLACK_PRICES.checkedOn}.

## Where is Slack still the better choice?

${SLACK_STILL_BETTER.map((item) => `- **${item.title}.** ${item.body}`).join('\n')}

## Questions about switching

${faq(SLACK_ALT_FAQ)}`,

  '/pricing': () => `${PRICING_ANSWER}

## Plans

${plansTable()}

${PLANS_PASSAGE}

## Questions about pricing

${faq(PRICING_FAQ)}`,

  '/self-host': () => `${SELF_HOST_ANSWER}

## How do I install it?

\`\`\`sh
${INSTALL_COMMAND}
\`\`\`

${INSTALL_STEPS.map((step, index) => `${index + 1}. ${step}`).join('\n')}

## What runs on the server?

${PARTS.map((part) => `- **${part.title}.** ${part.body}`).join('\n')}

${SELF_HOST_DETAIL}

## Questions about self-hosting

${faq(SELF_HOST_FAQ)}`,

  '/contact': () => `${CONTACT_ANSWER}

- Email: ${CONTACT_EMAIL}
- Operated by: ${OPERATOR}

## What can I write to you about?

${CONTACT_TOPICS.map((topic) => `- **${topic.title}.** ${topic.body}`).join('\n')}`,
};

/** The Markdown version of a public page, or `null` if it has none. */
export function pageMarkdown(page: PublicPage): string | null {
  const body = hasMarkdown(page) ? BODIES[page.path] : undefined;
  if (!body) return null;
  const heading = page.path === '/' ? 'Stoop' : page.title;
  return `# ${heading}\n\n> ${page.description}\n\nSource: ${absoluteUrl(page.path)}\n\n${body()}\n`;
}

/** Every Markdown page in one document, for `llms-full.txt`. */
export function allMarkdown(pages: readonly PublicPage[]): string {
  return pages
    .map((page) => pageMarkdown(page))
    .filter((text): text is string => text !== null)
    .join('\n---\n\n');
}

/** The link an agent should follow for a page: its Markdown version when it has one. */
export function agentLink(path: string): string {
  const page = publicPage(path);
  return absoluteUrl(hasMarkdown(page) ? markdownPath(path) : path);
}
