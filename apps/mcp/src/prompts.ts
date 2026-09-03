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
  'Cite the id of every work item, document or message you refer to. If something is not in this workspace, say so rather than filling the gap.';

export const PROMPTS: PromptSpec[] = [
  {
    name: 'plan_sprint',
    description: 'Plan the next cycle from the backlog: what to pull in, and what it depends on.',
    arguments: [
      { name: 'project', description: 'Project name or key.', required: true },
      {
        name: 'capacity',
        description: 'Rough capacity, e.g. "2 weeks, 4 people".',
        required: false,
      },
    ],
    build: (args) =>
      [
        `Plan the next cycle for ${args.project}.`,
        '',
        'Start by reading the current cycle and the open backlog. Look at what is unfinished, what is blocked, and what has been sitting untouched.',
        args.capacity
          ? `Assume roughly ${args.capacity}.`
          : 'Ask what the capacity is before proposing a scope.',
        '',
        'Propose a set of items to pull in, ordered, with a sentence each on why. Name anything that depends on something outside the set. Do not create or move anything until I have said yes to the list.',
        '',
        CITE,
      ].join('\n'),
  },
  {
    name: 'standup',
    description: 'What moved, what is stuck, and what needs a decision — since a given point.',
    arguments: [
      { name: 'since', description: 'e.g. "yesterday", "last Friday".', required: false },
      { name: 'project', description: 'Narrow to one project.', required: false },
    ],
    build: (args) =>
      [
        `Summarise activity${args.project ? ` in ${args.project}` : ''} since ${args.since ?? 'yesterday'}.`,
        '',
        'Three short sections: what moved, what is stuck, and what needs a decision from a person. Under "stuck", say how long — an item blocked for a day and one blocked for three weeks are different problems.',
        '',
        'Do not editorialise about individuals. Report what the items say.',
        '',
        CITE,
      ].join('\n'),
  },
  {
    name: 'triage_backlog',
    description: 'Find duplicates, items with no owner, and items nobody has touched.',
    arguments: [{ name: 'project', description: 'Project name or key.', required: true }],
    build: (args) =>
      [
        `Triage the backlog for ${args.project}.`,
        '',
        'Look for: items that appear to be the same thing written twice, items with no assignee, items with no state change in a long time, and items whose description is too thin to act on.',
        '',
        'Group them and propose one action per group. Propose — do not close, merge or reassign anything. Each change will come back to me to approve, so make the list worth approving.',
        '',
        CITE,
      ].join('\n'),
  },
  {
    name: 'retro',
    description: 'Synthesise a finished cycle from what actually happened in it.',
    arguments: [
      {
        name: 'cycle',
        description: 'Cycle name, or leave blank for the most recent completed one.',
        required: false,
      },
    ],
    build: (args) =>
      [
        `Write a retrospective for ${args.cycle ?? 'the most recently completed cycle'}.`,
        '',
        'Use the work items and the conversation around them: what was planned, what shipped, what was added mid-cycle, what carried over. Where the chat explains why something slipped, quote it.',
        '',
        'Be specific and unflattering where the evidence is unflattering. A retrospective that reads well and says nothing is worse than none.',
        '',
        CITE,
      ].join('\n'),
  },
];
