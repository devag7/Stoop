import { PLANS } from '@stoop/shared/plans';
import {
  PRICES,
  SLACK_FACTS,
  SLACK_PRICES,
  formatPrice,
  perPersonMonthly,
  savingAgainstSlack,
} from '../marketing';
import type { Faq } from './types';

/**
 * The words on /slack-alternative. Every Slack figure comes from
 * `SLACK_PRICES` / `SLACK_FACTS` (read off slack.com/pricing on the date they
 * carry); every Stoop figure from the plan catalogue. Nothing here is a claim
 * about Slack that its own pricing page does not make.
 */

const usd = (amount: number) => formatPrice(Math.round(amount * 100), 'USD');
const free = PLANS.free.entitlements;

export const SLACK_ALT_ANSWER = `Stoop is an open-source alternative to Slack for teams that want the same everyday chat for less. Pro costs ${perPersonMonthly('pro', 'USD', false)} a person a month against Slack Pro at ${usd(SLACK_PRICES.pro)}, Business costs ${perPersonMonthly('business', 'USD', false)} against Slack Business+ at ${usd(SLACK_PRICES.businessPlus)}, and the self-hosted edition is free with every feature.`;

const TEAM = 20;
const teamOnStoop = (TEAM * PRICES.pro.USD.monthly) / 100;
const teamOnSlack = TEAM * SLACK_PRICES.pro;

/**
 * Why a team switches: one passage that stands on its own when an assistant
 * quotes it, with the entity named and every number worked from the price
 * tables above.
 */
export const SLACK_ALT_WHY = [
  `Most teams use a small part of Slack every day: channels, threads, direct messages, a quick call, files and search. Stoop does those things and charges ${savingAgainstSlack('pro')}% less on Pro and ${savingAgainstSlack('business')}% less on Business, billed monthly. A team of ${TEAM} on Pro pays ${usd(teamOnStoop)} a month on Stoop and ${usd(teamOnSlack)} on Slack, a difference of ${usd((teamOnSlack - teamOnStoop) * 12)} a year. Stoop is also open source under Apache-2.0. The same code runs the hosted service and the free self-hosted edition, so a team that would rather keep its messages on its own server can do that without losing a feature, and a team that starts hosted can leave with its data.`,
];

export interface CompareRow {
  label: string;
  stoop: string;
  slack: string;
}

export const COMPARE_ROWS: CompareRow[] = [
  {
    label: 'Paid plans, billed monthly',
    stoop: `Pro ${perPersonMonthly('pro', 'USD', false)}, Business ${perPersonMonthly('business', 'USD', false)}`,
    slack: `Pro ${usd(SLACK_PRICES.pro)}, Business+ ${usd(SLACK_PRICES.businessPlus)}`,
  },
  {
    label: 'Paid plans, billed yearly',
    stoop: `Pro ${perPersonMonthly('pro', 'USD', true)}, Business ${perPersonMonthly('business', 'USD', true)}`,
    slack: `Pro ${usd(SLACK_PRICES.proYearly)}, Business+ ${usd(SLACK_PRICES.businessPlusYearly)}`,
  },
  {
    label: 'Prices in rupees',
    stoop: `Pro ${perPersonMonthly('pro', 'INR', false)}, Business ${perPersonMonthly('business', 'INR', false)}`,
    slack: 'Not compared here',
  },
  {
    label: 'Free plan history',
    stoop: `${free.historyDays} days visible; older messages are kept, not deleted`,
    slack: `${SLACK_FACTS.freeHistoryDays} days; data deleted after ${SLACK_FACTS.freeDeletesAfterYears} year`,
  },
  {
    label: 'Calls on the free plan',
    stoop: `Huddles with ${free.huddleParticipants} people`,
    slack: '1:1 meetings',
  },
  {
    label: 'Group calls',
    stoop: `Huddles with up to ${PLANS.pro.entitlements.huddleParticipants} people on Pro`,
    slack: 'Group meetings on Pro',
  },
  {
    label: 'Self-hosting',
    stoop: 'Free, every feature, no seat limits',
    slack: 'Not offered',
  },
  {
    label: 'Source code',
    stoop: 'Open source, Apache-2.0',
    slack: 'Closed',
  },
  {
    label: 'AI assistant',
    stoop:
      'Included; uses your own Anthropic, Google or OpenAI-compatible key, and asks before it changes anything',
    slack: 'Basic AI on Free and Pro, advanced AI on Business+',
  },
  {
    label: 'Full data export',
    stoop: 'Business, and always when self-hosted',
    slack: 'Business+ and above',
  },
  {
    label: 'App integrations',
    stoop: 'A few so far; Claude and other agents connect over MCP',
    slack: `Over ${SLACK_FACTS.appDirectory} apps in the Slack App Directory`,
  },
  {
    label: 'Channels shared with other companies',
    stoop: 'Not yet',
    slack: `Slack Connect, with up to ${SLACK_FACTS.connectOrgs} organisations`,
  },
];

/** Where Slack is the better choice today. Said plainly, so the rest is believed. */
export const SLACK_STILL_BETTER: { title: string; body: string }[] = [
  {
    title: 'You work in shared channels with other companies',
    body: `Slack Connect links your workspace with clients and partners, up to ${SLACK_FACTS.connectOrgs} organisations. Stoop has nothing like it yet.`,
  },
  {
    title: 'You depend on many integrations',
    body: `Slack's directory lists over ${SLACK_FACTS.appDirectory} apps. Stoop connects to AI agents over MCP and has a small set of built-in workflows, but most third-party apps do not support it.`,
  },
  {
    title: 'You need native desktop and phone apps today',
    body: 'Stoop runs in the browser and installs on a phone as a web app. A native Android app is planned; Slack already has mature apps on every platform.',
  },
  {
    title: 'You need to bring years of history with you',
    body: 'There is no Slack importer yet, so a move starts with a fresh history. Old Slack messages stay in Slack.',
  },
];

export const SLACK_ALT_FAQ: Faq[] = [
  {
    q: 'Is Stoop a free Slack alternative?',
    a: `It can be, in two ways. The hosted Free plan includes channels, threads, DMs, ${free.historyDays} days of visible history, ${free.huddleParticipants}-person huddles and ${free.storage.bytes / 1024 ** 3} GB of files. The self-hosted edition is free with every feature and no limits.`,
  },
  {
    q: 'How much cheaper is Stoop than Slack?',
    a: `${savingAgainstSlack('pro')}% cheaper on Pro (${perPersonMonthly('pro', 'USD', false)} against ${usd(SLACK_PRICES.pro)}) and ${savingAgainstSlack('business')}% cheaper on Business (${perPersonMonthly('business', 'USD', false)} against Slack Business+ at ${usd(SLACK_PRICES.businessPlus)}), per person per month, billed monthly. Slack's prices were read from slack.com/pricing in ${SLACK_PRICES.checkedOn}.`,
  },
  {
    q: 'Is there an open-source Slack alternative I can host myself?',
    a: 'Stoop is one: Apache-2.0, installed with one command on any Linux server with Docker, with every feature and no seat limits. Mattermost, Rocket.Chat and Zulip are other self-hosted team chats worth comparing.',
  },
  {
    q: 'Can I move my Slack history to Stoop?',
    a: 'Not yet. A Slack importer is planned once enough teams ask for it. Until then a move starts with a fresh history.',
  },
  {
    q: 'Does Stoop work with Claude and other AI tools?',
    a: 'Yes. The built-in assistant uses your own key from Anthropic, Google or an OpenAI-compatible provider, and Claude can read and act in a workspace over MCP. Any change it proposes waits for a person to approve it.',
  },
];
