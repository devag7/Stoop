'use client';

import { NewMessage } from '@/components/chat/NewMessage';
import { NotificationToaster } from '@/components/inbox/NotificationToaster';
import {
  ActivityGlyph,
  AgentsGlyph,
  DmsGlyph,
  HomeGlyph,
  type Mode,
  ModeRail,
  WorkGlyph,
} from '@/components/shell/ModeRail';
import { Shortcuts } from '@/components/shell/Shortcuts';
import {
  NavCount,
  NavDivider,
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
import { Avatar } from '@/components/ui/Avatar';
import { ThemeSwitch } from '@/components/ui/ThemeToggle';
import { type ModeKey, modeFor } from '@/lib/navigation';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';

/**
 * The application shell, laid out as the Figma file lays out Slack.
 *
 * A top bar holding search, a 68px rail of sections — Home, DMs, Activity,
 * Work and Agents, with the workspace mark above and your own avatar below —
 * and a 260px sidebar on the same Aubergine colour listing what is inside the
 * section you are in. The working surface sits flush against both, white in
 * the light theme, exactly where Slack puts it.
 *
 * It owns the workspace, project and channel queries rather than letting each
 * tier fetch them, so moving between pages does not refetch the navigation.
 */
export function AppShell({ slug, children }: { slug: string; children: ReactNode }) {
  const pathname = usePathname() ?? '';
  const searchParams = useSearchParams();
  // The inbox's three views are query parameters rather than routes, because
  // they are one list filtered three ways, not three pages.
  const inboxView = searchParams?.get('view') ?? 'all';
  const inboxTab = searchParams?.get('tab') ?? null;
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
  // Only the number is read here; the page itself fetches the list.
  const scheduled = trpc.scheduledMessage.list.useQuery({ workspaceId }, { enabled });
  const scheduledCount = scheduled.data?.items.length ?? 0;

  const base = `/w/${slug}`;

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

  // The path cannot tell a direct conversation from a channel — both are
  // `/c/<id>` — but the channel list can, and DMs is where one belongs.
  const onDirect = activeChannelId
    ? direct.some((channel) => channel.id === activeChannelId)
    : false;
  const mode: ModeKey = onDirect ? 'dms' : modeFor(pathname, base);

  /**
   * One conversation row, for every list that shows one.
   *
   * A closure rather than a component so the starred, channel and direct lists
   * cannot drift: unread was wired into one of three lists in the first draft
   * of this, and the other two looked fine and were wrong.
   *
   * A muted channel keeps its mention badge and loses its bold. That is the
   * distinction muting is for — "stop shouting at me" is not "hide it".
   */
  const conversationRow = (channel: (typeof allChannels)[number]) => {
    const directOne = isDirect(channel.type);
    const label = directOne ? nameOfDirect(channel) : (channel.name ?? 'channel');
    const active = channel.id === activeChannelId;
    return (
      <NavItem
        key={channel.id}
        href={`${base}/c/${channel.id}`}
        label={label}
        icon={
          directOne ? (
            <Avatar id={channel.participants[0]?.userId} name={label} size="xs" />
          ) : (
            <span className="font-normal text-[15px] leading-none">#</span>
          )
        }
        active={active}
        unread={channel.hasUnread && !channel.isMuted && !active}
        trailing={<NavCount value={channel.unreadMentions} active={active} />}
      />
    );
  };

  const unreadDirect = direct.filter(
    (channel) => channel.hasUnread && !channel.isMuted && channel.id !== activeChannelId,
  ).length;

  const modes: Mode[] = [
    {
      key: 'home',
      label: 'Home',
      href: base,
      icon: <HomeGlyph />,
      // Mentions only, summed across channels — the same thing the rows count.
      // A badge for "unread messages" would sit permanently at some number
      // nobody can clear, which teaches people to ignore badges.
      badge: named.reduce((total, channel) => total + channel.unreadMentions, 0),
    },
    {
      key: 'dms',
      label: 'DMs',
      href: `${base}/dms`,
      icon: <DmsGlyph />,
      // Conversations with something new. Unlike a channel, everything in a
      // direct message is addressed to you.
      badge: unreadDirect,
    },
    {
      key: 'activity',
      label: 'Activity',
      href: `${base}/inbox`,
      icon: <ActivityGlyph />,
      badge: unread.data?.unread ?? 0,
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
    { key: 'agents', label: 'Agents', href: `${base}/assistant`, icon: <AgentsGlyph /> },
  ];

  const workspaceName = workspace.data?.name ?? '';

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-topbar">
      <TopBar
        onSearch={() => setPaletteOpen(true)}
        searchHint={`Search ${workspaceName || 'this workspace'}`}
      />

      <div className="flex min-h-0 flex-1">
        <ModeRail
          modes={modes}
          active={mode}
          header={
            <Link
              aria-label={`${workspaceName || 'Workspace'} overview`}
              className={cn(
                'flex h-9 w-9 items-center justify-center overflow-hidden rounded-lg',
                'font-black text-[13px] text-chrome transition-all duration-fast ease-out hover:rounded-xl',
                workspace.data?.logoUrl ? 'bg-transparent' : 'bg-white',
              )}
              href={base}
            >
              {workspace.data?.logoUrl ? (
                <img alt="" className="h-full w-full object-cover" src={workspace.data.logoUrl} />
              ) : (
                initialsOf(workspaceName)
              )}
            </Link>
          }
          footer={
            <>
              <ThemeSwitch />
              <UserMenu placement="beside" workspaceId={workspaceId} workspaceSlug={slug} />
            </>
          }
        />

        <SubNav
          label={`${SECTION_LABEL[mode]} navigation`}
          header={
            <SubNavHeader
              title={workspaceName || ' '}
              {...(mode === 'home' ? {} : { section: SECTION_LABEL[mode] })}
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
            <>
              <NavGroup>
                <NavItem
                  href={`${base}/threads`}
                  label="Threads"
                  icon={<ThreadsIcon />}
                  active={pathname.startsWith(`${base}/threads`)}
                />
                <NavItem
                  href={`${base}/inbox?tab=mentions`}
                  label="Mentions & reactions"
                  icon={<MentionIcon />}
                />
                <NavItem
                  href={`${base}/saved`}
                  label="Saved"
                  icon={<SavedIcon />}
                  active={pathname.startsWith(`${base}/saved`)}
                />
                <NavItem
                  href={`${base}/drafts`}
                  label="Drafts & scheduled"
                  icon={<DraftsIcon />}
                  active={pathname.startsWith(`${base}/drafts`)}
                  trailing={
                    scheduledCount > 0 ? (
                      <NavCount
                        value={scheduledCount}
                        active={pathname.startsWith(`${base}/drafts`)}
                      />
                    ) : null
                  }
                />
                <NavItem
                  href={`${base}/d`}
                  label="Documents"
                  icon={<DocumentIcon />}
                  active={pathname.startsWith(`${base}/d`)}
                />
              </NavGroup>

              <NavDivider />

              {starred.length > 0 ? (
                <NavSection label="Starred" storageKey="starred">
                  <NavGroup>{starred.map(conversationRow)}</NavGroup>
                </NavSection>
              ) : null}

              <NavSection
                label="Channels"
                storageKey="channels"
                action={<SectionLink href={`${base}/c`} label="Browse channels" />}
              >
                {channels.isLoading ? (
                  <NavPlaceholder rows={3} />
                ) : named.length > 0 ? (
                  <NavGroup>{unstarred.map(conversationRow)}</NavGroup>
                ) : (
                  <NavItem href={`${base}/c`} label="No channels yet" />
                )}
              </NavSection>

              {/*
                Always shown, even empty. The + is the only way to start a
                conversation with a person, so hiding the section until one
                exists hid the one control that could create it.
              */}
              <NavSection
                label="Direct messages"
                storageKey="direct"
                action={<NewMessage workspaceId={workspaceId} workspaceSlug={slug} />}
              >
                {direct.length > 0 ? (
                  <NavGroup>{direct.map(conversationRow)}</NavGroup>
                ) : (
                  <p className="px-3 py-1 text-[13px] text-on-chrome-faint">
                    No conversations yet.
                  </p>
                )}
              </NavSection>

              <NavDivider />

              <NavGroup>
                <NavItem href={base} label="Overview" active={pathname === base} />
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
            </>
          ) : null}

          {mode === 'dms' ? (
            <NavSection
              label="Direct messages"
              action={<NewMessage workspaceId={workspaceId} workspaceSlug={slug} />}
            >
              {direct.length > 0 ? (
                <NavGroup>{direct.map(conversationRow)}</NavGroup>
              ) : (
                <p className="px-3 py-1 text-[13px] text-on-chrome-faint">No conversations yet.</p>
              )}
            </NavSection>
          ) : null}

          {mode === 'activity' ? (
            <NavGroup>
              <NavItem
                href={`${base}/inbox`}
                label="All"
                active={inboxView === 'all' && !inboxTab}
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
                href={`${base}/inbox?tab=mentions`}
                label="Mentions"
                active={inboxTab === 'mentions'}
              />
              <NavItem
                href={`${base}/inbox?tab=threads`}
                label="Threads"
                active={inboxTab === 'threads'}
              />
              <NavItem
                href={`${base}/inbox?view=archived`}
                label="Archived"
                active={inboxView === 'archived'}
              />
            </NavGroup>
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

              <NavDivider />

              <NavSection label="Projects" storageKey="projects">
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
                  <p className="px-3 py-1 text-[13px] text-on-chrome-faint">
                    No projects yet — make one from the overview.
                  </p>
                )}
              </NavSection>
            </>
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

        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface">
          <div className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</div>
        </main>
      </div>

      <NotificationToaster workspaceId={workspaceId} workspaceSlug={slug} />

      <Shortcuts />

      {paletteOpen ? (
        <CommandPalette workspaceId={workspaceId} open onClose={() => setPaletteOpen(false)} />
      ) : null}
    </div>
  );
}

// Loaded the first time it is opened rather than with every workspace page.
const CommandPalette = dynamic(
  () => import('@/components/shell/CommandPalette').then((m) => m.CommandPalette),
  { ssr: false },
);

const SECTION_LABEL: Record<ModeKey, string> = {
  home: 'Home',
  dms: 'Direct messages',
  activity: 'Activity',
  work: 'Work',
  agents: 'Agents',
};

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

/** "Acme Product" → "AP", for the workspace mark at the top of the rail. */
function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'SW';
  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');
}

function NavPlaceholder({ rows }: { rows: number }) {
  return (
    <div className="flex flex-col gap-px" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => `nav-placeholder-${index}`).map((key) => (
        <div key={key} className="flex h-7 items-center px-3">
          <span className="h-3 w-full max-w-32 animate-pulse rounded-sm bg-chrome-active" />
        </div>
      ))}
    </div>
  );
}

/** A small + beside a section heading. */
function SectionLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      aria-label={label}
      className="flex h-5 w-5 items-center justify-center rounded text-on-chrome-faint transition-colors duration-fast ease-out hover:bg-chrome-hover hover:text-on-chrome"
      href={href}
      title={label}
    >
      <svg aria-hidden="true" className="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 16 16">
        <path d="M8 2a1 1 0 011 1v4h4a1 1 0 110 2H9v4a1 1 0 11-2 0V9H3a1 1 0 110-2h4V3a1 1 0 011-1z" />
      </svg>
    </Link>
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
  return (
    <span className="flex h-4 w-4 items-center justify-center rounded-sm bg-white/15 font-mono text-[10px] uppercase">
      {name.slice(0, 1)}
    </span>
  );
}

function ThreadsIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="currentColor" viewBox="0 0 20 20">
      <path d="M2 5a2 2 0 012-2h12a2 2 0 012 2v6a2 2 0 01-2 2H8l-4 3v-3a2 2 0 01-2-2V5z" />
    </svg>
  );
}

function MentionIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="currentColor" viewBox="0 0 20 20">
      <path d="M9 2a1 1 0 012 0v.586A6.002 6.002 0 0116 8v3l1.5 2H2.5L4 11V8a6.002 6.002 0 015-5.414V2z" />
    </svg>
  );
}

function SavedIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="currentColor" viewBox="0 0 20 20">
      <path d="M5 3a2 2 0 00-2 2v12l7-3.5 7 3.5V5a2 2 0 00-2-2H5z" />
    </svg>
  );
}

function DraftsIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="currentColor" viewBox="0 0 20 20">
      <path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793 3 14.172V17h2.828l8.38-8.379-2.83-2.828z" />
    </svg>
  );
}

function DocumentIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4" fill="currentColor" viewBox="0 0 20 20">
      <path d="M5 2a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7.414A2 2 0 0016.414 6L13 2.586A2 2 0 0011.586 2H5zm2 8a1 1 0 100 2h6a1 1 0 100-2H7zm0 3a1 1 0 100 2h4a1 1 0 100-2H7z" />
    </svg>
  );
}
