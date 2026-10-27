import { PLANS } from '@stoop/shared/plans';
import { perPersonMonthly } from '../marketing';
import type { Faq } from './types';

const free = PLANS.free.entitlements;

export const PRICING_ANSWER = `Stoop has three plans. Free costs nothing and keeps ${free.historyDays} days of history visible. Pro is ${perPersonMonthly('pro', 'USD', false)} (${perPersonMonthly('pro', 'INR', false)}) and Business is ${perPersonMonthly('business', 'USD', false)} (${perPersonMonthly('business', 'INR', false)}) per person per month, 20% less when paid yearly, through Razorpay. Self-hosting is free with everything included.`;

const pro = PLANS.pro.entitlements;
const GB = 1024 ** 3;

/** What the plans differ on, as one passage that stands on its own. */
export const PLANS_PASSAGE = `Every Stoop plan has the same chat: channels, threads, DMs, reactions, files, search, docs, huddles and the AI assistant. The plans differ in limits. Free keeps ${free.historyDays} days of history visible, allows huddles of ${free.huddleParticipants} people, ${free.storage.bytes / GB} GB of files for the workspace, ${free.maxWorkflows} workflows and ${free.maxDocs} docs. Pro, at ${perPersonMonthly('pro', 'USD', false)} a person a month, removes the history, workflow and doc limits, allows huddles of ${pro.huddleParticipants}, gives ${pro.storage.bytes / GB} GB of storage per person and adds guest accounts. Business, at ${perPersonMonthly('business', 'USD', false)}, raises the storage to ${PLANS.business.entitlements.storage.bytes / GB} GB per person and adds scheduled AI agents, the audit log, data export, custom roles and priority support. Moving between plans never deletes anything.`;

export const PRICING_FAQ: Faq[] = [
  {
    q: 'How much does Stoop cost?',
    a: `Free is free. Pro is ${perPersonMonthly('pro', 'USD', false)} or ${perPersonMonthly('pro', 'INR', false)} and Business is ${perPersonMonthly('business', 'USD', false)} or ${perPersonMonthly('business', 'INR', false)} per person per month, billed monthly. Paid yearly, Pro works out at ${perPersonMonthly('pro', 'USD', true)} and Business at ${perPersonMonthly('business', 'USD', true)} a month.`,
  },
  {
    q: 'What is included in every plan?',
    a: 'Channels, threads, DMs, huddles, docs, search, the AI assistant with your own provider key, and Claude over MCP. Paid plans lift the limits on history, huddle size, storage, workflows and docs.',
  },
  {
    q: 'Can I pay in rupees?',
    a: 'Yes. Payments go through Razorpay, in rupees or dollars, monthly or yearly. Taxes are added where the law requires them.',
  },
  {
    q: 'What happens if I cancel?',
    a: 'The paid plan runs to the end of the period you paid for, then the workspace moves to Free. Nothing is deleted; history older than the Free limit is hidden until you upgrade again.',
  },
  {
    q: 'Does the AI assistant cost extra?',
    a: 'Not from us. You bring your own key from Anthropic, Google or any OpenAI-compatible provider, set a spending cap, and pay that provider directly.',
  },
  {
    q: 'Is self-hosting really free?',
    a: 'Yes. The self-hosted edition is the same Apache-2.0 code with every plan limit switched off. You pay only for your own server.',
  },
];
