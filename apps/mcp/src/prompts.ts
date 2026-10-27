/**
 * Shipped prompt templates (PROJECT.md §8).
 *
 * A prompt is a starting point a person picks from a menu, not an instruction
 * the model follows blindly — so each one says what to look at and what to
 * produce, and none of them says what to conclude. A template that decided the
 * answer would be a template that hallucinated on a schedule.
 *
 * Every one of them ends by naming the citation rule, because the model reading
 * them is not the one that read the system prompt.
 */

export interface PromptSpec {
  name: string;
  description: string;
  arguments: Array<{ name: string; description: string; required: boolean }>;
  build(args: Record<string, string | undefined>): string;
}

const CITE =
  'Cite the id of every message, channel or document you refer to, and link the message where you can. If something is not in this workspace, say so rather than filling the gap.';

export const PROMPTS: PromptSpec[] = [
  {
    name: 'catch_up',
    description: 'What did I miss? The conversations that need you, since a given point.',
    arguments: [
      { name: 'since', description: 'e.g. "yesterday", "Friday 5pm".', required: false },
      { name: 'channel', description: 'Narrow to one channel, e.g. "#eng".', required: false },
    ],
    build: (args) =>
      [
        `Catch me up on ${args.channel ?? 'my channels and direct messages'} since ${args.since ?? 'I was last here'}.`,
        '',
        'Start with my inbox: mentions, direct messages and replies in threads I am in. Then read the channels with the most activity.',
        '',
        'Three short sections: what needs my answer or decision, what changed that I should know, and what I can safely skip. Put the first section first even when it is short.',
        '',
        'Report what people said. Do not guess at what they meant or how they felt.',
        '',
        CITE,
      ].join('\n'),
  },
  {
    name: 'channel_digest',
    description: 'A digest of one channel over a period: topics, decisions and open questions.',
    arguments: [
      { name: 'channel', description: 'Channel name, e.g. "#general".', required: true },
      { name: 'period', description: 'e.g. "this week", "the last 3 days".', required: false },
    ],
    build: (args) =>
      [
        `Write a digest of ${args.channel} for ${args.period ?? 'the last 7 days'}.`,
        '',
        'Group the conversation by topic rather than by time. For each topic: one or two sentences on what was discussed, any decision that was reached, and any question that is still open.',
        '',
        'Keep it short enough to read in a minute. Leave out greetings and chatter.',
        '',
        CITE,
      ].join('\n'),
  },
  {
    name: 'find_decision',
    description: 'Find where something was decided, who decided it, and the reasoning given.',
    arguments: [
      {
        name: 'topic',
        description: 'What the decision was about, e.g. "the pricing change".',
        required: true,
      },
    ],
    build: (args) =>
      [
        `Find where we decided ${args.topic}.`,
        '',
        'Search messages and documents. Read the thread around each match, not only the matching line — a decision is often a reply that says "ok, let\u2019s do that".',
        '',
        'Answer with: what was decided, who decided it, when, and the reasons they gave, quoting the messages. If it was discussed but never settled, say that. If you find nothing, say that instead of inferring one.',
        '',
        CITE,
      ].join('\n'),
  },
  {
    name: 'draft_reply',
    description: 'Draft a reply to a message or thread, for me to edit and send myself.',
    arguments: [
      {
        name: 'message',
        description: 'The message id or link to reply to.',
        required: true,
      },
      {
        name: 'intent',
        description: 'What the reply should do, e.g. "agree, but push the date a week".',
        required: false,
      },
    ],
    build: (args) =>
      [
        `Draft a reply to ${args.message}.`,
        '',
        'Read the whole thread first, and anything it links to that you can reach.',
        args.intent
          ? `The reply should: ${args.intent}.`
          : 'Ask what I want the reply to say if it is not clear from the thread.',
        '',
        'Match the tone of the thread. Keep it as short as the point allows. Show me the draft — do not send anything.',
        '',
        CITE,
      ].join('\n'),
  },
];
