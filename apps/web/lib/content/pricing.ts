import { perPersonMonthly } from '../marketing';
import type { Faq } from './types';

/**
 * The words on /pricing. Paid plans are not on sale yet: nothing in the app
 * sells them and no plan limit is enforced, so every hosted workspace gets the
 * same product. The planned prices come from the plan catalogue and are only
 * ever shown as planned.
 */

export const PAID_PLANS_NOTE =
  'Paid plans are not on sale yet. Every workspace is on Free for now.';

export const PRICING_ANSWER = `Hosted Stoop is free for now. ${PAID_PLANS_NOTE} Pro is planned at ${perPersonMonthly('pro', 'USD', false)} (${perPersonMonthly('pro', 'INR', false)}) and Business at ${perPersonMonthly('business', 'USD', false)} (${perPersonMonthly('business', 'INR', false)}) per person per month. Self-hosting is free with everything included.`;

/** What a workspace gets today, on the hosted service. Each line is something built. */
export const FREE_INCLUDES: string[] = [
  'Channels, threads, DMs and reactions',
  'All your message history and search',
  'Huddles for up to 6 people',
  'Files up to 50 MB each',
  'Docs written together',
  'Scheduled messages and saved messages with reminders',
  'Guest accounts',
  'AI assistant and scheduled agents with your own key',
  'Claude over MCP',
];

/** What the plans are, as one passage that stands on its own. */
export const PLANS_PASSAGE =
  'Every hosted workspace is on the Free plan, and it includes everything Stoop does today: channels, threads, DMs, reactions, files, search, docs, huddles for up to six people, guest accounts, scheduled messages, the AI assistant and scheduled agents with your own key, and Claude over MCP. Pro and Business are planned paid plans. They are not on sale yet, so there is nothing to buy and nothing is charged.';

export const PRICING_FAQ: Faq[] = [
  {
    q: 'How much does Stoop cost?',
    a: `Nothing for now. Paid plans are not on sale yet, so every hosted workspace is on Free. Pro is planned at ${perPersonMonthly('pro', 'USD', false)} or ${perPersonMonthly('pro', 'INR', false)} and Business at ${perPersonMonthly('business', 'USD', false)} or ${perPersonMonthly('business', 'INR', false)} per person per month.`,
  },
  {
    q: 'What is included in Free?',
    a: 'Everything Stoop does today: channels, threads, DMs, huddles, docs, search, guest accounts, scheduled messages, the AI assistant with your own provider key, and Claude over MCP.',
  },
  {
    q: 'Can I buy a paid plan now?',
    a: 'No. Paid plans are not on sale yet, so there is nothing to pay. You do not need a card to sign up.',
  },
  {
    q: 'Does the AI assistant cost extra?',
    a: 'Not from us. You bring your own key from Anthropic, Google or any OpenAI-compatible provider, set a spending cap, and pay that provider directly.',
  },
  {
    q: 'Is self-hosting really free?',
    a: 'Yes. The self-hosted edition is the same Apache-2.0 code with no plan limits. You pay only for your own server.',
  },
];
