/**
 * Development seed.
 *
 *   pnpm --filter @stoop/db build && pnpm --filter @stoop/db seed
 *
 * Creates the smallest complete slice that makes the app worth opening: two
 * accounts you can sign in with, an organization, a workspace, the channels a
 * new team starts with (#general, #random, #design) with a few days of
 * conversation in them, a reply thread, reactions, and a direct message between
 * the two people. Prints the credentials at the end.
 *
 * ## Idempotent
 *
 * Safe to run any number of times. Every id is derived deterministically from a
 * fixed string (see {@link stableId}), so a second run updates the same rows
 * rather than creating a parallel universe of duplicates. That also means you
 * can edit the data below, re-run, and see the change — a seed that only ever
 * `INSERT ... ON CONFLICT DO NOTHING`s quietly stops reflecting its own source.
 *
 * ## Row-level security
 *
 * Every tenant table is under a `FORCE`d policy since
 * `0002_row_level_security.sql`, and FORCE applies to the owner too. So the
 * tenant half of this script runs inside `withWorkspaceScope`. Global tables
 * (`users`, `organizations`, `workspaces`) are written outside it — see the
 * migration header for why those are exempt.
 *
 * ## Password hashing
 *
 * The `accounts.password` hash has to be one better-auth's credential provider
 * will accept, and better-auth lives a layer above this package. Rather than
 * invert the dependency, {@link hashPassword} reproduces its scheme exactly:
 * scrypt, N=16384 r=16 p=1 dkLen=64, NFKC-normalised password, random 16-byte
 * hex salt, stored as `salt:hexkey`. That is a real coupling; it is written down
 * here so it is findable, and `verifySeedPassword` below lets a test pin it.
 * If sign-in with the seeded credentials ever stops working, check this first.
 */

import { createHash, randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { type Database, closeDb, createDb } from './client.js';
import {
  type MessageMention,
  accounts,
  channelMembers,
  channels,
  members,
  messages,
  organizations,
  reactions,
  threads,
  users,
  workspaces,
} from './schema/index.js';
import { withWorkspaceScope } from './scoped.js';

/* -------------------------------------------------------------------------- */
/*  Deterministic identifiers                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A stable UUID for a seed object, derived from its name.
 *
 * Deterministic ids are what make re-running safe: `ON CONFLICT (id) DO UPDATE`
 * needs the id to be the same every time, and inventing them randomly would
 * make the second run insert a second copy of everything.
 *
 * Shaped as a v5 UUID (version and variant bits set) so it is well-formed
 * anywhere a UUID is expected — including the `::uuid` cast inside the RLS
 * policies.
 */
function stableId(name: string): string {
  const bytes = Buffer.from(createHash('sha256').update(`stoop.seed:${name}`).digest());
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);

  const hex = bytes.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/* -------------------------------------------------------------------------- */
/*  Passwords                                                                  */
/* -------------------------------------------------------------------------- */

/** better-auth's parameters, byte for byte. See the module header. */
const SCRYPT = { N: 16384, r: 16, p: 1, dkLen: 64 } as const;

// `promisify(scrypt)` resolves to the three-argument overload and loses the
// options bag, so the wrapper is written out.
const scrypt = (password: string, salt: string): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      SCRYPT.dkLen,
      {
        N: SCRYPT.N,
        r: SCRYPT.r,
        p: SCRYPT.p,
        // Node's default maxmem is 32 MiB and these parameters need 32 MiB
        // exactly, so the default fails by a hair. better-auth doubles it too.
        maxmem: 128 * SCRYPT.N * SCRYPT.r * 2,
      },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });

function derive(password: string, salt: string): Promise<Buffer> {
  return scrypt(password.normalize('NFKC'), salt);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await derive(password, salt)).toString('hex')}`;
}

/** The verification half, exported so a test can pin the format. */
export async function verifySeedPassword(hash: string, password: string): Promise<boolean> {
  const [salt, key] = hash.split(':');
  if (!salt || !key) return false;
  return (await derive(password, salt)).toString('hex') === key;
}

/* -------------------------------------------------------------------------- */
/*  What gets created                                                          */
/* -------------------------------------------------------------------------- */

const ORG_ID = stableId('organization:acme');
const WORKSPACE_ID = stableId('workspace:acme');
const USER_ID = stableId('user:owner');
/**
 * A second person, so the parts of the product that need two — a DM, a huddle,
 * a mention, an invitation accepted — can be tried on a fresh install without
 * creating an account by hand and verifying its email in the database.
 */
const SECOND_USER_ID = stableId('user:ada');
export const SECOND_USER_EMAIL = 'ada@stoop.local';

type Person = 'dev' | 'ada';
const PEOPLE: Record<Person, string> = { dev: USER_ID, ada: SECOND_USER_ID };

interface SeedChannel {
  key: string;
  name: string;
  topic: string;
  description: string;
  /** The channel everybody is in and nobody can leave: a new member lands here. */
  isDefault?: boolean;
}

const CHANNELS: SeedChannel[] = [
  {
    key: 'general',
    name: 'general',
    topic: 'Company-wide announcements and anything that does not fit elsewhere',
    description: 'Everyone is here. Keep it to things the whole team should see.',
    isDefault: true,
  },
  {
    key: 'random',
    name: 'random',
    topic: 'Off-topic, links, lunch plans',
    description: 'Non-work chatter.',
  },
  {
    key: 'design',
    name: 'design',
    topic: 'Screens, reviews and the design system',
    description: 'Share work in progress early.',
  },
];

interface SeedMessage {
  key: string;
  channel: string;
  author: Person;
  body: string;
  /** Hours before now. Older first, so the timeline reads top to bottom. */
  hoursAgo: number;
  /** `key` of the message this replies to, in its thread. */
  replyTo?: string;
  mentions?: MessageMention[];
  reactions?: { emoji: string; by: Person }[];
}

const MESSAGES: SeedMessage[] = [
  {
    key: 'welcome',
    channel: 'general',
    author: 'dev',
    body: 'Welcome to Acme! This is #general — announcements and anything the whole team should see live here.',
    hoursAgo: 72,
    reactions: [
      { emoji: 'wave', by: 'ada' },
      { emoji: 'tada', by: 'ada' },
    ],
  },
  {
    key: 'ada-hello',
    channel: 'general',
    author: 'ada',
    body: 'Hi all, glad to be here. Where do we keep the onboarding notes?',
    hoursAgo: 70,
  },
  {
    key: 'onboarding-answer',
    channel: 'general',
    author: 'dev',
    body: 'Pinned in this channel, and I will put a copy in Docs this week.',
    hoursAgo: 69,
    replyTo: 'ada-hello',
  },
  {
    key: 'onboarding-thanks',
    channel: 'general',
    author: 'ada',
    body: 'Perfect, thank you!',
    hoursAgo: 68,
    replyTo: 'ada-hello',
  },
  {
    key: 'release',
    channel: 'general',
    author: 'dev',
    body: 'The new release is out: faster search, scheduled messages and reminders. Shout if anything looks off.',
    hoursAgo: 26,
    reactions: [{ emoji: 'rocket', by: 'ada' }],
  },
  {
    key: 'standup',
    channel: 'general',
    author: 'dev',
    body: '@Ada could you post the design review notes in #design when you have a moment?',
    hoursAgo: 3,
    mentions: [{ type: 'user', id: SECOND_USER_ID }],
  },
  {
    key: 'lunch',
    channel: 'random',
    author: 'ada',
    body: 'Anyone up for lunch at the new ramen place on Friday?',
    hoursAgo: 30,
    reactions: [{ emoji: 'ramen', by: 'dev' }],
  },
  {
    key: 'lunch-yes',
    channel: 'random',
    author: 'dev',
    body: 'Count me in.',
    hoursAgo: 29,
  },
  {
    key: 'design-review',
    channel: 'design',
    author: 'ada',
    body: 'First pass at the new sidebar: channels and DMs collapse, unread counts on the right. Feedback welcome.',
    hoursAgo: 20,
    reactions: [
      { emoji: 'eyes', by: 'dev' },
      { emoji: 'fire', by: 'dev' },
    ],
  },
  {
    key: 'design-feedback',
    channel: 'design',
    author: 'dev',
    body: 'Looks great. Could the unread badge keep its colour in dark mode too?',
    hoursAgo: 19,
    replyTo: 'design-review',
  },
  {
    key: 'design-tokens',
    channel: 'design',
    author: 'ada',
    body: 'New colour tokens are in: *brick* for actions, plain blue for links, and every pair passes AA. The table is in `DESIGN.md`.',
    hoursAgo: 6,
    reactions: [
      { emoji: 'white_check_mark', by: 'dev' },
      { emoji: 'heart', by: 'dev' },
    ],
  },
  {
    key: 'design-list',
    channel: 'design',
    author: 'dev',
    body: 'Three things I would still change before we ship:\n1. Rail labels a touch smaller\n2. The hover toolbar should float above the text, not over it\n3. Reaction pills at 24px so the emoji are readable',
    hoursAgo: 5.5,
  },
  {
    key: 'design-agree',
    channel: 'design',
    author: 'ada',
    body: 'Agreed on all three. I will have them in today.',
    hoursAgo: 5.4,
    reactions: [{ emoji: 'raised_hands', by: 'dev' }],
  },
  {
    key: 'design-agree-thread',
    channel: 'design',
    author: 'dev',
    body: 'Ping me when it is up and I will review.',
    hoursAgo: 5.3,
    replyTo: 'design-agree',
  },
  {
    key: 'design-huddle',
    channel: 'design',
    author: 'dev',
    body: '@Ada nice work. Huddle at 4 to walk the team through it?',
    hoursAgo: 1,
    mentions: [{ type: 'user', id: SECOND_USER_ID }],
    reactions: [{ emoji: 'rocket', by: 'ada' }],
  },
  {
    key: 'dm-hi',
    channel: 'dm',
    author: 'ada',
    body: 'Hey, do you have ten minutes for a quick huddle about the release notes?',
    hoursAgo: 5,
  },
  {
    key: 'dm-reply',
    channel: 'dm',
    author: 'dev',
    body: 'Sure, give me five.',
    hoursAgo: 4.9,
  },
];

/* -------------------------------------------------------------------------- */
/*  The seed                                                                   */
/* -------------------------------------------------------------------------- */

export interface SeedCredentials {
  email: string;
  password: string;
}

export interface SeedResult extends SeedCredentials {
  organizationId: string;
  workspaceId: string;
  workspaceSlug: string;
  /** The default channel: #general. */
  generalChannelId: string;
  channelCount: number;
  messageCount: number;
}

/** The slug `channel.openDirect` derives: the sorted participant ids. */
function directSlug(...userIds: string[]): string {
  return `dm:${[...userIds].sort().join(':')}`;
}

export async function seed(db: Database, credentials: SeedCredentials): Promise<SeedResult> {
  const passwordHash = await hashPassword(credentials.password);

  /* --- Global tables: no workspace_id, no policy, written directly. ------- */

  await db
    .insert(users)
    .values({
      id: USER_ID,
      name: 'Dev Owner',
      email: credentials.email,
      // Pre-verified so a local install does not need working mail to sign in.
      emailVerified: true,
      displayName: 'Dev',
      timezone: 'UTC',
    })
    .onConflictDoUpdate({
      target: users.id,
      set: { name: 'Dev Owner', email: credentials.email, emailVerified: true },
    });

  // better-auth's credential provider looks this up by (issuer, accountId), and
  // derives `local:credential` as the issuer for a password account. Seeding a
  // different string here produces a row the credential provider cannot find,
  // which presents as "wrong password" for a password that is perfectly correct.
  await db
    .insert(accounts)
    .values({
      id: stableId('account:owner-credential'),
      userId: USER_ID,
      issuer: 'local:credential',
      accountId: USER_ID,
      providerId: 'credential',
      password: passwordHash,
    })
    .onConflictDoUpdate({
      target: accounts.id,
      // Rehashed every run: the salt is random, so the stored hash differs each
      // time even when the password does not. That is correct, not churn.
      set: { password: passwordHash },
    });

  await db
    .insert(users)
    .values({
      id: SECOND_USER_ID,
      name: 'Ada Lovelace',
      email: SECOND_USER_EMAIL,
      emailVerified: true,
      displayName: 'Ada',
      timezone: 'UTC',
    })
    .onConflictDoUpdate({
      target: users.id,
      set: { name: 'Ada Lovelace', email: SECOND_USER_EMAIL, emailVerified: true },
    });

  await db
    .insert(accounts)
    .values({
      id: stableId('account:ada-credential'),
      userId: SECOND_USER_ID,
      issuer: 'local:credential',
      accountId: SECOND_USER_ID,
      providerId: 'credential',
      // The same development password as the owner. Two passwords to remember
      // for two fake people on a local install is friction with no benefit.
      password: passwordHash,
    })
    .onConflictDoUpdate({ target: accounts.id, set: { password: passwordHash } });

  await db
    .insert(organizations)
    .values({ id: ORG_ID, name: 'Acme', slug: 'acme', ownerId: USER_ID })
    .onConflictDoUpdate({ target: organizations.id, set: { name: 'Acme', ownerId: USER_ID } });

  await db
    .insert(workspaces)
    .values({
      id: WORKSPACE_ID,
      organizationId: ORG_ID,
      name: 'Acme Product',
      slug: 'acme-product',
      description: 'Seeded workspace. Everything here is fake.',
      createdById: USER_ID,
    })
    .onConflictDoUpdate({
      target: workspaces.id,
      set: { name: 'Acme Product', description: 'Seeded workspace. Everything here is fake.' },
    });

  /* --- Tenant tables: FORCE'd RLS applies to the owner too. --------------- */

  const channelIds = new Map<string, string>();
  for (const channel of CHANNELS) channelIds.set(channel.key, stableId(`channel:${channel.key}`));
  channelIds.set('dm', stableId('channel:dm:dev-ada'));

  const messageCount = await withWorkspaceScope(db, WORKSPACE_ID, async (tx) => {
    await tx
      .insert(members)
      .values({
        id: stableId('member:owner'),
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        role: 'owner',
        jobTitle: 'Founding engineer',
      })
      .onConflictDoUpdate({ target: members.id, set: { role: 'owner' } });

    // A member, not an admin, so role-gated screens can be seen from both sides.
    await tx
      .insert(members)
      .values({
        id: stableId('member:ada'),
        workspaceId: WORKSPACE_ID,
        userId: SECOND_USER_ID,
        role: 'member',
        jobTitle: 'Product designer',
      })
      .onConflictDoUpdate({
        target: members.id,
        set: { role: 'member', deactivatedAt: null },
      });

    /* --- Channels, each with its main timeline, both people in each. ------ */

    const timelineIds = new Map<string, string>();
    const allChannels = [
      ...CHANNELS.map((channel) => ({
        key: channel.key,
        type: 'public' as const,
        name: channel.name,
        slug: channel.name,
        topic: channel.topic,
        description: channel.description,
        isDefault: channel.isDefault ?? false,
      })),
      {
        key: 'dm',
        type: 'dm' as const,
        name: null,
        slug: directSlug(USER_ID, SECOND_USER_ID),
        topic: null,
        description: null,
        isDefault: false,
      },
    ];

    for (const channel of allChannels) {
      // biome-ignore lint/style/noNonNullAssertion: every key was registered above.
      const id = channelIds.get(channel.key)!;
      await tx
        .insert(channels)
        .values({
          id,
          workspaceId: WORKSPACE_ID,
          type: channel.type,
          name: channel.name,
          slug: channel.slug,
          topic: channel.topic,
          description: channel.description,
          isDefault: channel.isDefault,
          createdById: USER_ID,
        })
        .onConflictDoUpdate({
          target: channels.id,
          set: { name: channel.name, topic: channel.topic, isDefault: channel.isDefault },
        });

      const threadId = stableId(`thread:channel:${channel.key}`);
      timelineIds.set(channel.key, threadId);
      await tx
        .insert(threads)
        .values({
          id: threadId,
          workspaceId: WORKSPACE_ID,
          ownerType: 'channel',
          ownerChannelId: id,
          createdById: USER_ID,
        })
        .onConflictDoNothing({ target: threads.id });

      for (const [person, userId] of Object.entries(PEOPLE)) {
        await tx
          .insert(channelMembers)
          .values({
            id: stableId(`channel-member:${channel.key}:${person}`),
            workspaceId: WORKSPACE_ID,
            channelId: id,
            userId,
            role: channel.type === 'dm' || person !== 'dev' ? 'member' : 'owner',
          })
          .onConflictDoUpdate({ target: channelMembers.id, set: { leftAt: null } });
      }
    }

    /* --- Messages. Roots before replies, so a reply thread's owner exists. - */

    const messageIds = new Map<string, string>();
    for (const message of MESSAGES) messageIds.set(message.key, stableId(`message:${message.key}`));

    const replyThreadIds = new Map<string, string>();
    const now = Date.now();
    const ordered = [...MESSAGES].sort((a, b) => b.hoursAgo - a.hoursAgo);

    for (const message of ordered) {
      // biome-ignore lint/style/noNonNullAssertion: registered above.
      const id = messageIds.get(message.key)!;
      // biome-ignore lint/style/noNonNullAssertion: every message names a seeded channel.
      const channelId = channelIds.get(message.channel)!;

      let threadId: string;
      if (message.replyTo) {
        // biome-ignore lint/style/noNonNullAssertion: replies name a seeded root.
        const rootId = messageIds.get(message.replyTo)!;
        threadId =
          replyThreadIds.get(message.replyTo) ?? stableId(`thread:reply:${message.replyTo}`);
        if (!replyThreadIds.has(message.replyTo)) {
          replyThreadIds.set(message.replyTo, threadId);
          await tx
            .insert(threads)
            .values({
              id: threadId,
              workspaceId: WORKSPACE_ID,
              ownerType: 'message',
              ownerMessageId: rootId,
              createdById: PEOPLE[message.author],
            })
            .onConflictDoNothing({ target: threads.id });
        }
      } else {
        // biome-ignore lint/style/noNonNullAssertion: every channel has a timeline.
        threadId = timelineIds.get(message.channel)!;
      }

      const createdAt = new Date(now - message.hoursAgo * 3_600_000);
      await tx
        .insert(messages)
        .values({
          id,
          workspaceId: WORKSPACE_ID,
          threadId,
          channelId,
          authorId: PEOPLE[message.author],
          body: message.body,
          mentions: message.mentions ?? [],
          createdAt,
          updatedAt: createdAt,
        })
        // Re-running keeps the timeline where it was rather than sliding every
        // message forward to "now"; only the words follow the source.
        .onConflictDoUpdate({ target: messages.id, set: { body: message.body } });

      for (const reaction of message.reactions ?? []) {
        await tx
          .insert(reactions)
          .values({
            id: stableId(`reaction:${message.key}:${reaction.by}:${reaction.emoji}`),
            workspaceId: WORKSPACE_ID,
            messageId: id,
            userId: PEOPLE[reaction.by],
            emoji: reaction.emoji,
          })
          .onConflictDoNothing();
      }
    }

    /* --- Counters, recomputed from the rows rather than incremented. ------ */
    // `message.send` keeps these as it goes (a channel's count includes replies
    // in its threads); a seed that ran twice would double them if it did the
    // same, so it counts what is actually there.

    const seededChannels = [...channelIds.values()];
    await tx.execute(sql`
      update ${threads} t
         set message_count = c.n, last_message_at = c.last
        from (
          select thread_id, count(*)::int as n, max(created_at) as last
            from ${messages}
           where deleted_at is null
           group by thread_id
        ) c
       where t.id = c.thread_id
         and t.workspace_id = ${WORKSPACE_ID}
    `);
    await tx.execute(sql`
      update ${channels} ch
         set message_count = c.n, last_message_at = c.last
        from (
          select channel_id, count(*)::int as n, max(created_at) as last
            from ${messages}
           where deleted_at is null and channel_id is not null
           group by channel_id
        ) c
       where ch.id = c.channel_id
         and ch.workspace_id = ${WORKSPACE_ID}
    `);
    await tx.execute(sql`
      update ${messages} root
         set reply_count = coalesce(t.message_count, 0)
        from ${threads} t
       where t.owner_message_id = root.id
         and root.workspace_id = ${WORKSPACE_ID}
    `);

    // The owner has read everything up to now; Ada has not, so a fresh install
    // shows unread channels and a mention from her side.
    await tx
      .update(channelMembers)
      .set({ lastReadAt: new Date(now) })
      .where(
        and(eq(channelMembers.userId, USER_ID), inArray(channelMembers.channelId, seededChannels)),
      );

    return MESSAGES.length;
  });

  return {
    ...credentials,
    organizationId: ORG_ID,
    workspaceId: WORKSPACE_ID,
    workspaceSlug: 'acme-product',
    // biome-ignore lint/style/noNonNullAssertion: #general is the first seeded channel.
    generalChannelId: channelIds.get('general')!,
    channelCount: CHANNELS.length,
    messageCount,
  };
}

/* -------------------------------------------------------------------------- */
/*  CLI                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Seeding writes a *known* password into an account. On a production database
 * that is not a mess to clean up, it is a publicly-guessable owner login on a
 * live tenant. Refuse by default, and make the override loud enough that nobody
 * types it by accident.
 */
function refuseInProduction(): string | null {
  if (process.env.NODE_ENV !== 'production') return null;
  if (process.env.SEED_FORCE === '1') return null;

  return [
    'Refusing to seed: NODE_ENV=production.',
    '',
    'This script creates an account with a password from the environment (or a',
    'well-known default) and marks it verified. Against a real database that is a',
    'usable owner login for anyone who has read this file.',
    '',
    'If you genuinely mean it — a staging box mislabelled production, a demo',
    'instance — set SEED_FORCE=1 and a SEED_PASSWORD nobody else knows.',
  ].join('\n');
}

async function main(): Promise<void> {
  const refusal = refuseInProduction();
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Cannot seed.');
    process.exit(1);
  }

  const credentials: SeedCredentials = {
    email: process.env.SEED_EMAIL ?? 'dev@stoop.local',
    password: process.env.SEED_PASSWORD ?? 'stoop-dev',
  };

  const db = createDb(url, { max: 1 });

  try {
    const result = await seed(db, credentials);

    console.log('');
    console.log('  Seeded.');
    console.log('');
    console.log(`    sign in as   ${result.email}`);
    console.log(`    password     ${result.password}`);
    console.log(`    second user  ${SECOND_USER_EMAIL} (same password)`);
    console.log('');
    console.log(`    workspace    ${result.workspaceSlug}`);
    console.log(`    channels     ${result.channelCount}, plus a direct message`);
    console.log(`    messages     ${result.messageCount}`);
    console.log('');
    console.log('  Development credentials. Never point this at anything real.');
    console.log('');
  } finally {
    await closeDb(db);
  }
}

// Only when executed directly, so importing `seed()` from a test or a script
// does not rewrite the developer's database as a side effect. `pathToFileURL`
// rather than string-concatenating `file://` — the latter breaks on any install
// path containing a space, which a home directory is entitled to have.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error('Seeding failed. The database may be partially seeded; re-run to finish.');
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
  });
}
