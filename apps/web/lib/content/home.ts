import { SLACK_PRICES, perPersonMonthly, savingAgainstSlack } from '../marketing';
import type { Faq } from './types';

/**
 * The words on the home page, kept apart from its layout so the page and its
 * Markdown version for AI agents say the same thing.
 */

/** The opening answer: what Stoop is, in one self-contained paragraph. */
export const HOME_ANSWER = `Stoop is an open-source Slack alternative: channels, threads, DMs, huddles, shared docs and an AI assistant in one team chat. Pro costs ${perPersonMonthly('pro', 'USD', false)} a person a month, ${savingAgainstSlack('pro')}% less than Slack Pro at $${SLACK_PRICES.pro.toFixed(2)}, and it is free forever when you host it yourself.`;

export const FEATURES = {
  chat: {
    title: 'Conversations that stay organised',
    body: 'Channels for every team and topic, threads so side conversations do not bury the main one, and DMs for everything else. Reactions, pins, drafts that survive closing the tab, and messages you can schedule.',
  },
  huddles: {
    title: 'Huddles',
    body: 'Talk and share a screen in one click, right from the channel, with up to six people on a paid plan. Voice and screens go between browsers directly, not through our servers.',
  },
  assistant: {
    title: 'An assistant that reads the room',
    body: 'Ask what you missed, find the decision, draft the reply. It never changes anything without your yes, and Claude can work in your workspace over MCP.',
  },
  docs: {
    title: 'Docs, written together',
    body: 'Notes, specs and runbooks next to the conversation, edited live by everyone at once.',
  },
  workflows: {
    title: 'Workflows and Later',
    body: 'Simple automations for the things you do by hand every week, and a to-do list made of the messages you mean to come back to.',
  },
} as const;

/**
 * A passage that stands on its own when quoted out of context: the entity is
 * named, and every claim is a number from the plan catalogue or the code.
 */
export const SELF_HOST_PASSAGE =
  'Every feature, no seat limits, your server, your data. Stoop is Apache-2.0 licensed, and the self-hosted edition is the same code as the hosted service with every plan limit switched off: unlimited history, six-person huddles, unlimited docs and workflows. It runs as four containers on any Linux server with Docker: the app, Postgres, the sign-in server and S3-compatible file storage. One command installs it, a small team fits on a server with 2 GB of memory, and nothing is sent back to us: no telemetry, no licence check. Updating means pulling a new image; the database migrations run by themselves when it starts, and a backup is one command.';

/**
 * The typed-out conversation on the home page: what using it feels like,
 * shown rather than claimed. The people are made up; every behaviour is real.
 */
export const DEMO = {
  question: 'What is it like to use Stoop?',
  answer:
    'Like the team chat you already know, so nobody has to relearn anything. A message appears for everyone the moment it is sent, a reaction answers a question without another message, a reply can go in a thread so the channel stays readable, and the person you mention is told.',
  channel: 'launch',
  messages: [
    {
      who: 'Priya Raman',
      at: '3:41 PM',
      text: 'Release notes are drafted. Can someone check the pricing section before 4?',
    },
    {
      who: 'Marco Bellini',
      at: '3:42 PM',
      text: 'On it. Two fixes: the yearly price, and the rupee amount on Pro.',
      reaction: { glyph: '👍', name: 'thumbsup', count: 1 },
    },
    {
      who: 'Dana Kim',
      at: '3:44 PM',
      text: 'Both fixed. Shipping at 4 🚀',
      typed: true,
      reaction: { glyph: '🎉', name: 'tada', count: 2 },
    },
  ],
} as const;

export const HOME_FAQ: Faq[] = [
  {
    q: 'Is Stoop really open source?',
    a: 'Yes. The whole product is Apache-2.0: the app, the realtime server, the AI tools and the self-host installer. The hosted version at stoop.devshipit.com runs the same code.',
  },
  {
    q: 'Can I host it myself for free?',
    a: 'Yes, with every feature and no limits. One command installs it on any Linux server with Docker. You run it, you keep the data, and you pay nothing to us.',
  },
  {
    q: 'What does the AI assistant cost?',
    a: 'Nothing from us. You bring your own key from Anthropic, Google or any OpenAI-compatible provider, set a spending cap, and pay that provider directly. Claude can also reach your workspace over MCP.',
  },
  {
    q: 'How does paying work?',
    a: 'Per person, per month, through Razorpay. Pay in rupees or dollars, monthly or yearly with 20% off. Cancel any time and the workspace drops to Free at the end of the period. Nothing is deleted.',
  },
  {
    q: 'What happens to messages older than 90 days on Free?',
    a: 'They are kept, just hidden. Upgrade and the whole history is visible again, search included.',
  },
  {
    q: 'Can I move my team over from Slack?',
    a: 'Not yet. An importer is planned once there is demand for it; tell us if you need one.',
  },
];
