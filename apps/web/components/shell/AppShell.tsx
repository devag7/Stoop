'use client';

import { NewMessage } from '@/components/chat/NewMessage';
import { NotificationToaster } from '@/components/inbox/NotificationToaster';
import { useOnlineUserIds } from '@/components/realtime/RealtimeProvider';
import { type Mode, ModeRail } from '@/components/shell/ModeRail';
import { Shortcuts } from '@/components/shell/Shortcuts';
import {
  NavCount,
  NavDivider,
  NavGroup,
  NavItem,
  NavSection,
  SubNav,
  SubNavHeader,
} from '@/components/shell/SidebarNav';
import { TopBar } from '@/components/shell/TopBar';
import { UserMenu } from '@/components/shell/UserMenu';
import { WorkspaceSwitcher } from '@/components/shell/WorkspaceSwitcher';
import { Avatar } from '@/components/ui/Avatar';
import { ThemeSwitch } from '@/components/ui/ThemeToggle';
import { useBackToClose } from '@/lib/back-to-close';
import { type ModeKey, modeFor } from '@/lib/navigation';
import { stepConversation } from '@/lib/shortcuts';
import { trpc } from '@/lib/trpc';
import { useSwipe } from '@/lib/use-swipe';
import {
  At,
  Bell,
  BookmarkSimple,
  ChatCircleText,
  ChatsCircle,
  FileText,
  GearSix,
  Hash,
  House,
  LockSimple,
  PaperPlaneTilt,
  Plus,
  Sparkle,
  SquaresFour,
  UserPlus,
  Users,
  UsersThree,
} from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';

/**
 * The application shell.
 *
 * A top bar holding search, a 68px rail of sections — Home, DMs, Activity
 * and Agents, with the workspace mark above and your own avatar below —
 * and a 260px brownstone sidebar listing what is inside the section you are
 * in. The working surface sits flush against both.
 *
 * Below the `md` breakpoint the rail and the sidebar leave the layout and
 * become a drawer behind the top bar's menu button, so a phone gets the whole
 * width for the conversation.
 *
 * It owns the workspace and channel queries rather than letting each
 * tier fetch them, so moving between pages does not refetch the navigation.
 */
export function AppShell({ slug, children }: { slug: string; children: ReactNode }) {
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const searchParams = useSearchParams();
  // The inbox's three views are query parameters rather than routes, because
  // they are one list filtered three ways, not three pages.
  const inboxView = searchParams?.get('view') ?? 'all';
  const inboxTab = searchParams?.get('tab') ?? null;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Navigating closes the drawer: on a phone, picking a channel means "show me
  // that channel", not "keep the menu open over it".
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the trigger.
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);
  // Android's Back closes the drawer rather than leaving the page.
  const drawerLinkClick = useBackToClose(drawerOpen, () => setDrawerOpen(false));
  // So does Escape, for a keyboard.
  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  // The drawer is a modal on a phone: focus goes into it (to the page you are
  // on, else the first link), the page behind is inert, and closing it hands
  // focus back to the menu button.
  const drawer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!drawerOpen) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = drawer.current;
    // The row you are on, else the section's first link (the list may still
    // be loading), else anything.
    const here =
      element?.querySelector<HTMLElement>('aside a[aria-current="page"]') ??
      element?.querySelector<HTMLElement>('aside a[href]') ??
      element?.querySelector<HTMLElement>('a[href]');
    here?.focus({ preventScroll: true });
    return () => {
      const focus = document.activeElement;
      const inside = focus === document.body || (focus && element?.contains(focus));
      if (inside && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [drawerOpen]);
  // Swipe it back to the left to close it, as it came in.
  useSwipe(drawer, {
    enabled: drawerOpen,
    onSwipe: (direction) => {
      if (direction === 'left') setDrawerOpen(false);
    },
    follow: 'left',
  });

  const workspace = trpc.workspace.bySlug.useQuery({ slug });
  const workspaceId = workspace.data?.id;
  const enabled = Boolean(workspaceId);

  // With the id, not `{}`. The procedure is workspace-scoped, and the active
  // workspace header is only set by an effect after the first render — so the
  // empty input was refused on every page load and the switcher never listed
  // anything.
  const workspaces = trpc.workspace.list.useQuery({ workspaceId }, { enabled });
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled });
  const unread = trpc.inbox.unreadCount.useQuery({ workspaceId }, { enabled });
  // Only the number is read here; the page itself fetches the list.
  const scheduled = trpc.scheduledMessage.list.useQuery({ workspaceId }, { enabled });
  const scheduledCount = scheduled.data?.items.length ?? 0;
  const online = useOnlineUserIds(workspaceId);

  const base = `/w/${slug}`;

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
            <Avatar
              id={channel.participants[0]?.userId}
              name={label}
              presence={
                channel.participants.some((person) => online.has(person.userId)) ? 'active' : 'away'
              }
              ringClassName={active ? 'ring-chrome-selected' : 'ring-chrome'}
              size="xs"
            />
          ) : channel.type === 'private' ? (
            // The lock says "private" without a word; the glyphs are hidden
            // from assistive tech because the link's name is the channel's name.
            <LockSimple aria-hidden="true" size={16} weight="bold" />
          ) : (
            <Hash aria-hidden="true" size={16} weight="bold" />
          )
        }
        active={active}
        unread={channel.hasUnread && !channel.isMuted && !active}
        trailing={<NavCount value={channel.unreadMentions} active={active} />}
      />
    );
  };

  // Alt+↑/↓ walks the sidebar's conversations in the order it lists them;
  // with Shift, only those with something new. Muted ones are skipped by the
  // unread walk, as they are by the bold.
  const sidebarOrder = [...starred, ...unstarred, ...direct].map((channel) => ({
    id: channel.id,
    hasUnread: channel.hasUnread && !channel.isMuted,
  }));
  const sidebarOrderRef = useRef(sidebarOrder);
  sidebarOrderRef.current = sidebarOrder;
  const activeChannelRef = useRef(activeChannelId);
  activeChannelRef.current = activeChannelId;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const next = stepConversation(
        sidebarOrderRef.current,
        activeChannelRef.current,
        event.key === 'ArrowDown' ? 1 : -1,
        event.shiftKey,
      );
      if (!next) return;
      event.preventDefault();
      router.push(`${base}/c/${next.id}`);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [router, base]);

  const unreadDirect = direct.filter(
    (channel) => channel.hasUnread && !channel.isMuted && channel.id !== activeChannelId,
  ).length;

  const modes: Mode[] = [
    {
      key: 'home',
      label: 'Home',
      href: base,
      icon: House,
      // Mentions only, summed across channels — the same thing the rows count.
      // A badge for "unread messages" would sit permanently at some number
      // nobody can clear, which teaches people to ignore badges.
      badge: named.reduce((total, channel) => total + channel.unreadMentions, 0),
    },
    {
      key: 'dms',
      label: 'DMs',
      href: `${base}/dms`,
      icon: ChatsCircle,
      // Conversations with something new. Unlike a channel, everything in a
      // direct message is addressed to you.
      badge: unreadDirect,
    },
    {
      key: 'activity',
      label: 'Activity',
      href: `${base}/inbox`,
      icon: Bell,
      badge: unread.data?.unread ?? 0,
    },
    { key: 'agents', label: 'Agents', href: `${base}/assistant`, icon: Sparkle },
  ];

  const workspaceName = workspace.data?.name ?? '';

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-topbar pb-[env(safe-area-inset-bottom)]">
      <TopBar
        onSearch={() => setPaletteOpen(true)}
        onMenu={() => setDrawerOpen((open) => !open)}
        menuOpen={drawerOpen}
        searchHint={`Search ${workspaceName || 'this workspace'}`}
      />

      <div className="relative flex min-h-0 flex-1">
        {drawerOpen ? (
          <button
            aria-label="Close navigation"
            className="absolute inset-0 z-30 bg-overlay md:hidden"
            onClick={() => setDrawerOpen(false)}
            type="button"
          />
        ) : null}
        <div
          {...(drawerOpen
            ? { role: 'dialog', 'aria-modal': true, 'aria-label': 'Navigation' }
            : {})}
          ref={drawer}
          className={cn(
            'z-40 h-full shrink-0 md:static md:flex',
            drawerOpen ? 'absolute inset-y-0 left-0 flex touch-pan-y shadow-xl' : 'hidden',
          )}
          // Any link closes it, including the page already open: tapping the
          // channel you are in, or an Activity view that only changes the
          // query, left the drawer over the page (found Dec 3).
          onClick={(event) => {
            if ((event.target as Element).closest('a')) setDrawerOpen(false);
          }}
          // A link followed from the open drawer takes its Back entry off
          // first, or going back afterwards cancels the navigation.
          onClickCapture={drawerLinkClick}
        >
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
            className="flex"
            label={`${SECTION_LABEL[mode]} navigation`}
            header={
              <SubNavHeader
                title={workspaceName || ' '}
                {...(mode === 'home' ? {} : { section: SECTION_LABEL[mode] })}
                action={
                  <>
                    <WorkspaceSwitcher
                      compact
                      current={workspace.data}
                      workspaces={workspaces.data?.workspaces ?? []}
                      canCreate={
                        workspace.data?.role === 'admin' || workspace.data?.role === 'owner'
                      }
                      createHref={`${base}/settings/new-workspace`}
                    />
                    <NewMessage variant="compose" workspaceId={workspaceId} workspaceSlug={slug} />
                  </>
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
                    icon={<ChatCircleText aria-hidden="true" size={18} />}
                    active={pathname.startsWith(`${base}/threads`)}
                  />
                  <NavItem
                    href={`${base}/inbox?tab=mentions`}
                    label="Mentions & reactions"
                    icon={<At aria-hidden="true" size={18} />}
                  />
                  <NavItem
                    href={`${base}/saved`}
                    label="Saved"
                    icon={<BookmarkSimple aria-hidden="true" size={18} />}
                    active={pathname.startsWith(`${base}/saved`)}
                  />
                  <NavItem
                    href={`${base}/drafts`}
                    label="Drafts & scheduled"
                    icon={<PaperPlaneTilt aria-hidden="true" size={18} />}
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
                    icon={<FileText aria-hidden="true" size={18} />}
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
                  {channels.isPending ? (
                    <NavPlaceholder rows={3} />
                  ) : channels.isError ? (
                    <NavFailed onRetry={() => void channels.refetch()} />
                  ) : (
                    <NavGroup>
                      {unstarred.map(conversationRow)}
                      <NavItem href={`${base}/c`} label="Add channels" icon={<AddTile />} />
                    </NavGroup>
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
                  <NavGroup>
                    {direct.map(conversationRow)}
                    <NavItem
                      href={`${base}/settings/people`}
                      label="Invite people"
                      icon={
                        <AddTile icon={<UserPlus aria-hidden="true" size={12} weight="bold" />} />
                      }
                    />
                  </NavGroup>
                </NavSection>

                <NavDivider />

                <NavGroup>
                  <NavItem
                    href={base}
                    label="Overview"
                    icon={<SquaresFour aria-hidden="true" size={18} />}
                    active={pathname === base}
                  />
                  <NavItem
                    href={`${base}/settings/people`}
                    label="People"
                    icon={<Users aria-hidden="true" size={18} />}
                    active={pathname.startsWith(`${base}/settings/people`)}
                  />
                  <NavItem
                    href={`${base}/settings/teams`}
                    label="Teams"
                    icon={<UsersThree aria-hidden="true" size={18} />}
                    active={pathname.startsWith(`${base}/settings/teams`)}
                  />
                  <NavItem
                    href={`${base}/settings/workspace`}
                    label="Settings"
                    icon={<GearSix aria-hidden="true" size={18} />}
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
                {channels.isPending ? (
                  <NavPlaceholder rows={3} />
                ) : channels.isError ? (
                  <NavFailed onRetry={() => void channels.refetch()} />
                ) : direct.length > 0 ? (
                  <NavGroup>{direct.map(conversationRow)}</NavGroup>
                ) : (
                  <p className="px-3 py-1 text-[13px] text-on-chrome-faint">
                    No conversations yet.
                  </p>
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
                  href={`${base}/settings/ai`}
                  label="Providers and keys"
                  active={pathname.startsWith(`${base}/settings/ai`)}
                />
              </NavGroup>
            ) : null}
          </SubNav>
        </div>

        <main
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface"
          // Behind the open drawer, out of reach of Tab and of a screen reader.
          inert={drawerOpen || undefined}
        >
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
  if (words.length === 0) return 'ST';
  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');
}

const NAV_WIDTHS = ['max-w-28', 'max-w-36', 'max-w-24'] as const;

/** Rows shaped like the sidebar's own: an icon, then a name. */
function NavPlaceholder({ rows }: { rows: number }) {
  return (
    <output className="flex flex-col gap-px">
      <span className="sr-only">Loading conversations</span>
      {Array.from({ length: rows }, (_, index) => `nav-placeholder-${index}`).map((key, index) => (
        <div aria-hidden="true" key={key} className="flex h-7 items-center gap-2 px-3">
          <span className="shimmer size-4 shrink-0 rounded bg-chrome-active" />
          <span
            className={cn(
              'shimmer h-3 w-full rounded-sm bg-chrome-active',
              NAV_WIDTHS[index % NAV_WIDTHS.length],
            )}
          />
        </div>
      ))}
    </output>
  );
}

/** The sidebar's list failed: say so in place, rather than showing no channels. */
function NavFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <p
      className="flex flex-wrap items-center gap-x-2 px-3 py-1 text-[13px] text-on-chrome-muted"
      role="alert"
    >
      Couldn’t load conversations.
      <button
        className="font-semibold text-on-chrome underline-offset-2 hover:underline"
        onClick={onRetry}
        type="button"
      >
        Try again
      </button>
    </p>
  );
}

/** A small + beside a section heading. */
function SectionLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      aria-label={label}
      className="flex size-6 items-center justify-center rounded-md text-on-chrome-muted transition-colors duration-fast ease-out hover:bg-chrome-hover hover:text-on-chrome pointer-coarse:size-10"
      href={href}
      title={label}
    >
      <Plus aria-hidden="true" size={14} weight="bold" />
    </Link>
  );
}

/** The small square in front of "Add channels" and "Invite people". */
function AddTile({ icon }: { icon?: ReactNode }) {
  return (
    <span className="flex size-5 items-center justify-center rounded bg-chrome-active text-on-chrome-muted">
      {icon ?? <Plus aria-hidden="true" size={12} weight="bold" />}
    </span>
  );
}
