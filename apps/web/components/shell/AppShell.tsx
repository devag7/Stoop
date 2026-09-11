'use client';

import { NotificationToaster } from '@/components/NotificationToaster';
import { NewMessage } from '@/components/chat/NewMessage';
import { CommandPalette } from '@/components/shell/CommandPalette';
import {
  AgentsGlyph,
  ChatGlyph,
  HomeGlyph,
  InboxGlyph,
  type Mode,
  type ModeKey,
  ModeRail,
  WorkGlyph,
} from '@/components/shell/ModeRail';
import { Shortcuts } from '@/components/shell/Shortcuts';
import {
  NavCount,
  NavGroup,
  NavItem,
  NavMeta,
  NavSection,
  SubNav,
  SubNavHeader,
} from '@/components/shell/SidebarNav';
import { TopBar } from '@/components/shell/TopBar';
import { UserMenu } from '@/components/shell/UserMenu';
import { WorkspaceSwitcher } from '@/components/shell/WorkspaceSwitcher';
import { modeFor } from '@/lib/navigation';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import { usePathname, useSearchParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';

/**
 * The application shell.
 *
 * Every workspace route renders inside this. Three structural decisions, all of
 * which replaced something that read as a demo:
 *
 * 1. **Two navigation tiers.** A 78px rail of sections, and a 256px column
 *    listing what is inside the selected one. The old shell had a single flat
 *    list where a channel, a project and "Assistant" were siblings, so nothing
 *    in it read as a place you could be.
 * 2. **A full-width bar above both tiers**, holding search. Search crosses
 *    items, messages and documents; living inside the channel list implied it
 *    searched channels.
 * 3. **The working surface is an inset card** on the chrome, not a panel flush
 *    against a border. The 8px gutter is what makes the frame read as furniture
 *    and the content as the thing you are working on — no decorative shadow
 *    required.
 *
 * It owns the workspace, project and channel queries rather than letting the
 * tiers each fetch them, so switching page does not refetch the nav.
 */
export function AppShell({ slug, children }: { slug: string; children: ReactNode }) {
  const pathname = usePathname() ?? '';
  // The inbox's three views are query parameters rather than routes, because
  // they are one list filtered three ways, not three pages.
  const inboxView = useSearchParams()?.get('view') ?? 'all';
  const [paletteOpen, setPaletteOpen] = useState(false);

  const workspace = trpc.workspace.bySlug.useQuery({ slug });
  const workspaceId = workspace.data?.id;
  const enabled = Boolean(workspaceId);

  // With the id, not `{}`. The procedure is workspace-scoped, and the active
  // workspace header is only set by an effect after the first render — so the
  // empty input was refused on every page load and the switcher never listed
  // anything.
  const workspaces = trpc.workspace.list.useQuery({ workspaceId }, { enabled });
  const projects = trpc.project.list.useQuery({ workspaceId }, { enabled });
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled });
  const unread = trpc.inbox.unreadCount.useQuery({ workspaceId }, { enabled });

  const base = `/w/${slug}`;
  const mode = modeFor(pathname, base);

  const activeProjectId = /^\/w\/[^/]+\/p\/([^/]+)/.exec(pathname)?.[1];
  const activeChannelId = /^\/w\/[^/]+\/c\/([^/]+)/.exec(pathname)?.[1];

  const allChannels = channels.data?.channels ?? [];
  // A DM has no name by constraint — it is named after who is in it — so the
  // two are listed separately rather than sorted into one list where half the
  // rows would have to invent a title.
  const named = allChannels.filter((channel) => !isDirect(channel.type));
  const direct = allChannels.filter((channel) => isDirect(channel.type));
  // Starred first, and only when there are any: a "Starred" heading over an
  // empty list is a section that teaches people the feature is broken.
  const starred = named.filter((channel) => channel.isStarred);
  const unstarred = named.filter((channel) => !channel.isStarred);
  const allProjects = projects.data?.projects ?? [];

  /**
   * One channel row, for every list that shows one.
   *
   * A closure rather than a component so the starred, unstarred and direct
   * lists cannot drift: unread was wired into one of three lists in the first
   * draft of this, and the other two looked fine and were wrong.
   *
   * A muted channel keeps its mention badge and loses its bold. That is the
   * distinction muting is for — "stop shouting at me" is not "hide it".
   */
  const channelRow = (channel: (typeof allChannels)[number]) => (
    <NavItem
      key={channel.id}
      href={`${base}/c/${channel.id}`}
      label={isDirect(channel.type) ? nameOfDirect(channel) : (channel.name ?? 'channel')}
      icon={<span className="text-[15px] leading-none">{isDirect(channel.type) ? '@' : '#'}</span>}
      active={channel.id === activeChannelId}
      unread={channel.hasUnread && !channel.isMuted && channel.id !== activeChannelId}
      trailing={<NavCount value={channel.unreadMentions} active={channel.id === activeChannelId} />}
    />
  );

  const modes: Mode[] = [
    { key: 'home', label: 'Home', href: base, icon: <HomeGlyph /> },
    {
      key: 'chat',
      label: 'Chat',
      href: `${base}/c`,
      icon: <ChatGlyph />,
      // Mentions only, summed across every channel — the same thing the rows
      // below count. A badge for "unread messages" would sit permanently at
      // some number nobody can clear, which teaches people to ignore badges.
      badge: allChannels.reduce((total, channel) => total + channel.unreadMentions, 0),
    },
    {
      key: 'work',
      // Work has no index route of its own — the section *is* its projects, so
      // it opens the one you were last in, else the first, else the overview
      // which is where a workspace with no projects offers to make one.
      label: 'Work',
      href: activeProjectId
        ? `${base}/p/${activeProjectId}`
        : allProjects[0]
          ? `${base}/p/${allProjects[0].id}`
          : base,
      icon: <WorkGlyph />,
    },
    {
      key: 'inbox',
      label: 'Inbox',
      href: `${base}/inbox`,
      icon: <InboxGlyph />,
      badge: unread.data?.unread ?? 0,
    },
    { key: 'agents', label: 'Agents', href: `${base}/assistant`, icon: <AgentsGlyph /> },
  ];

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-chrome">
      <TopBar
        onSearch={() => setPaletteOpen(true)}
        searchHint={`Search ${workspace.data?.name ?? 'this workspace'} — items, messages, documents`}
        right={<UserMenu workspaceId={workspace.data?.id} />}
      />

      <div className="flex min-h-0 flex-1">
        <ModeRail modes={modes} active={mode} />

        <SubNav
          label={`${SECTION_LABEL[mode]} navigation`}
          header={
            <SubNavHeader
              title={workspace.data?.name ?? ' '}
              section={SECTION_LABEL[mode]}
              action={
                <WorkspaceSwitcher
                  compact
                  current={workspace.data}
                  workspaces={workspaces.data?.workspaces ?? []}
                  canCreate={workspace.data?.role === 'admin' || workspace.data?.role === 'owner'}
                  createHref={`${base}/settings/new-workspace`}
                />
              }
            />
          }
        >
          {mode === 'home' ? (
            <NavGroup>
              <NavItem href={base} label="Overview" active={pathname === base} />
              <NavItem
                href={`${base}/d`}
                label="Documents"
                active={pathname.startsWith(`${base}/d`)}
              />
              <NavItem
                href={`${base}/saved`}
                label="Saved"
                active={pathname.startsWith(`${base}/saved`)}
              />
              <NavItem
                href={`${base}/settings/people`}
                label="People"
                active={pathname.startsWith(`${base}/settings/people`)}
              />
              <NavItem
                href={`${base}/settings/teams`}
                label="Teams"
                active={pathname.startsWith(`${base}/settings/teams`)}
              />
              <NavItem
                href={`${base}/settings/workspace`}
                label="Settings"
                active={pathname.startsWith(`${base}/settings/workspace`)}
              />
            </NavGroup>
          ) : null}

          {mode === 'chat' ? (
            <>
              {starred.length > 0 ? (
                <>
                  <NavSection label="Starred" />
                  <NavGroup>{starred.map(channelRow)}</NavGroup>
                </>
              ) : null}

              <NavSection label="Channels" />
              {channels.isLoading ? (
                <NavPlaceholder rows={3} />
              ) : named.length > 0 ? (
                <NavGroup>{unstarred.map(channelRow)}</NavGroup>
              ) : (
                <NavItem href={`${base}/c`} label="No channels yet" />
              )}

              {/*
                Always shown, even empty. The + is the only way to start a
                conversation with a person, so hiding the section until one
                exists hid the one control that could create it.
              */}
              <NavSection
                label="Direct messages"
                action={<NewMessage workspaceId={workspaceId} workspaceSlug={slug} />}
              />
              {direct.length > 0 ? (
                <NavGroup>{direct.map(channelRow)}</NavGroup>
              ) : (
                <p className="px-2 py-1 text-[12px] text-on-chrome-faint">No conversations yet.</p>
              )}
            </>
          ) : null}

          {mode === 'work' ? (
            <>
              <NavGroup>
                <NavItem
                  href={`${base}/goals`}
                  label="Goals"
                  active={pathname.startsWith(`${base}/goals`)}
                />
                <NavItem
                  href={`${base}/intake`}
                  label="Intake"
                  active={pathname.startsWith(`${base}/intake`)}
                />
              </NavGroup>

              <NavSection label="Projects" />
              {projects.isLoading ? (
                <NavPlaceholder rows={4} />
              ) : allProjects.length > 0 ? (
                <NavGroup>
                  {allProjects.map((project) => (
                    <NavItem
                      key={project.id}
                      href={`${base}/p/${project.id}`}
                      label={project.name}
                      icon={<ProjectGlyph name={project.key ?? project.name} />}
                      active={project.id === activeProjectId}
                      trailing={
                        project.key ? <NavMeta>{project.key.toUpperCase()}</NavMeta> : undefined
                      }
                    />
                  ))}
                </NavGroup>
              ) : (
                <p className="px-2 py-1 text-[12px] text-on-chrome-faint">
                  No projects yet — make one from the overview.
                </p>
              )}
            </>
          ) : null}

          {mode === 'inbox' ? (
            <NavGroup>
              <NavItem
                href={`${base}/inbox`}
                label="All"
                active={inboxView === 'all'}
                trailing={
                  <NavCount value={unread.data?.unread ?? 0} active={inboxView === 'all'} />
                }
              />
              <NavItem
                href={`${base}/inbox?view=unread`}
                label="Unread"
                active={inboxView === 'unread'}
              />
              <NavItem
                href={`${base}/inbox?view=archived`}
                label="Archived"
                active={inboxView === 'archived'}
              />
            </NavGroup>
          ) : null}

          {mode === 'agents' ? (
            <NavGroup>
              <NavItem
                href={`${base}/assistant`}
                label="Assistant"
                active={pathname === `${base}/assistant`}
              />
              <NavItem
                href={`${base}/settings/agents`}
                label="Scheduled"
                active={pathname.startsWith(`${base}/settings/agents`)}
              />
              <NavItem
                href={`${base}/settings/automations`}
                label="Automations"
                active={pathname.startsWith(`${base}/settings/automations`)}
              />
              <NavItem
                href={`${base}/settings/ai`}
                label="Providers and keys"
                active={pathname.startsWith(`${base}/settings/ai`)}
              />
            </NavGroup>
          ) : null}
        </SubNav>

        {/*
          The content plane, resting on the frame rather than cut into it.
          Three cues have to agree or it reads as a hole: the surface is lighter
          than the chrome behind it, a hairline separates the two, and a shadow
          puts the card in front. Getting one of the three backwards is what a
          flat app looks like.
        */}
        <div className="min-w-0 flex-1 pt-0 pr-2 pb-2 pl-0">
          <main
            className={cn(
              'flex h-full min-h-0 flex-col overflow-hidden rounded-xl bg-surface',
              'shadow-lg ring-1 ring-border-subtle',
            )}
          >
            <div className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</div>
          </main>
        </div>
      </div>

      <NotificationToaster workspaceId={workspaceId} workspaceSlug={slug} />

      <Shortcuts />

      <CommandPalette
        workspaceId={workspaceId}
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  );
}

const SECTION_LABEL: Record<ModeKey, string> = {
  home: 'Home',
  chat: 'Chat',
  work: 'Work',
  inbox: 'Inbox',
  agents: 'Agents',
};

/**
 * Which section a URL belongs to.
 *
 * Item routes (`/i/:id`) resolve to Work even though they are not under a
 * project: an item opened from a message still belongs to the work section, and
 * having the rail jump to Home while you read one was disorienting.
 */

function isDirect(type: string): boolean {
  return type === 'dm' || type === 'group_dm';
}

/**
 * What to call a direct message.
 *
 * The participants, minus the caller — the server has already dropped them,
 * because naming a conversation after yourself as well as the other person
 * reads as a bug. A group of four becomes "Ada, Grace +2" rather than a line
 * that wraps.
 */
function nameOfDirect(channel: {
  name: string | null;
  participants: { name: string }[];
}): string {
  if (channel.name) return channel.name;
  const names = channel.participants.map((person) => person.name);
  if (names.length === 0) return 'Direct message';
  if (names.length <= 2) return names.join(', ');
  return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
}

function NavPlaceholder({ rows }: { rows: number }) {
  return (
    <div className="flex flex-col gap-px" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => `nav-placeholder-${index}`).map((key) => (
        <div key={key} className="flex h-7 items-center px-2">
          <span className="h-3 w-full max-w-32 animate-pulse rounded-sm bg-chrome-active" />
        </div>
      ))}
    </div>
  );
}

/**
 * A project's initial, in the mono face.
 *
 * Cheaper than an icon set and more useful than a generic folder glyph: the
 * key is what people actually call the project, and it is what appears on every
 * work item identifier.
 */
function ProjectGlyph({ name }: { name: string }) {
  return <span className="font-mono text-2xs uppercase tracking-caps">{name.slice(0, 1)}</span>;
}
