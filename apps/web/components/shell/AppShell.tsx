'use client';

import { ThemeToggle } from '@/components/ThemeToggle';
import { CommandPalette } from '@/components/shell/CommandPalette';
import { SearchTrigger } from '@/components/shell/SearchTrigger';
import { NavGroup, NavItem, NavSection } from '@/components/shell/SidebarNav';
import { WorkspaceSwitcher } from '@/components/shell/WorkspaceSwitcher';
import { trpc } from '@/lib/trpc';
import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useState } from 'react';

/**
 * The application shell.
 *
 * Every workspace route renders inside this. Before it existed each page was a
 * bare centred column, which is the single reason the product read as a demo
 * rather than as a tool: there was nowhere to stand.
 *
 * The three-surface stack is deliberate and is what gives the interface depth
 * without a single decorative shadow — sidebar on `bg-sunken`, content on
 * `bg-canvas`, and anything that holds content on `bg-surface`. A sidebar that
 * shared the content surface would need a border to exist at all.
 *
 * It owns the workspace and project queries rather than letting the sidebar and
 * the breadcrumb each fetch them, so switching page does not refetch the nav.
 */
export function AppShell({ slug, children }: { slug: string; children: ReactNode }) {
  const pathname = usePathname();
  const [paletteOpen, setPaletteOpen] = useState(false);

  const workspace = trpc.workspace.bySlug.useQuery({ slug });
  const workspaceId = workspace.data?.id;

  const workspaces = trpc.workspace.list.useQuery({}, { enabled: Boolean(workspaceId) });
  const projects = trpc.project.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });

  const base = `/w/${slug}`;
  const projectMatch = /^\/w\/[^/]+\/p\/([^/]+)/.exec(pathname ?? '');
  const activeProjectId = projectMatch?.[1];
  const activeProject = projects.data?.projects.find((project) => project.id === activeProjectId);

  // A DM has no name by constraint — it is named after who is in it — so the
  // two are listed separately rather than sorted into one list where half the
  // rows would have to invent a title.
  const named = (channels.data?.channels ?? []).filter(
    (channel) => channel.type !== 'dm' && channel.type !== 'group_dm',
  );
  const direct = (channels.data?.channels ?? []).filter(
    (channel) => channel.type === 'dm' || channel.type === 'group_dm',
  );

  const channelMatch = /^\/w\/[^/]+\/c\/([^/]+)/.exec(pathname ?? '');
  const activeChannelId = channelMatch?.[1];
  const activeChannel = channels.data?.channels.find((channel) => channel.id === activeChannelId);

  return (
    <div className="flex h-dvh overflow-hidden bg-canvas">
      <aside className="hidden w-60 shrink-0 flex-col border-border-subtle border-r bg-sunken md:flex">
        <div className="flex flex-col gap-2 p-2">
          <WorkspaceSwitcher
            current={workspace.data}
            workspaces={workspaces.data?.workspaces ?? []}
          />
          <SearchTrigger onOpen={() => setPaletteOpen(true)} />
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-2">
          <NavGroup>
            <NavItem
              href={`${base}/inbox`}
              label="Inbox"
              icon={<InboxIcon />}
              active={pathname === `${base}/inbox`}
            />
            <NavItem
              href={`${base}/d`}
              label="Documents"
              icon={<DocumentIcon />}
              active={pathname?.startsWith(`${base}/d`) ?? false}
            />
            <NavItem
              href={`${base}/assistant`}
              label="Assistant"
              icon={<AssistantIcon />}
              active={pathname === `${base}/assistant`}
            />
          </NavGroup>

          <div className="flex flex-col gap-1">
            <NavSection label="Channels" />
            {channels.isLoading ? (
              <NavPlaceholder rows={2} />
            ) : named.length > 0 ? (
              <NavGroup>
                {named.map((channel) => (
                  <NavItem
                    key={channel.id}
                    href={`${base}/c/${channel.id}`}
                    label={channel.name ?? 'channel'}
                    icon={<span className="font-mono text-2xs">#</span>}
                    active={channel.id === activeChannelId}
                  />
                ))}
              </NavGroup>
            ) : (
              <NavItem href={`${base}/c`} label="No channels yet" />
            )}
          </div>

          {direct.length > 0 ? (
            <div className="flex flex-col gap-1">
              <NavSection label="Direct" />
              <NavGroup>
                {direct.map((channel) => (
                  <NavItem
                    key={channel.id}
                    href={`${base}/c/${channel.id}`}
                    label={nameOfDirect(channel)}
                    icon={<span className="font-mono text-2xs">@</span>}
                    active={channel.id === activeChannelId}
                  />
                ))}
              </NavGroup>
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <NavSection label="Projects" />
            {projects.isLoading ? (
              <NavPlaceholder rows={3} />
            ) : projects.data?.projects.length ? (
              <NavGroup>
                {projects.data.projects.map((project) => (
                  <NavItem
                    key={project.id}
                    href={`${base}/p/${project.id}`}
                    label={project.name}
                    icon={<ProjectGlyph name={project.key ?? project.name} />}
                    active={project.id === activeProjectId}
                  />
                ))}
              </NavGroup>
            ) : (
              <p className="px-2 py-1 text-tertiary text-xs">No projects yet.</p>
            )}
          </div>
        </div>

        <div className="flex items-center justify-center border-border-subtle border-t p-2">
          <ThemeToggle />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-3 border-border-subtle border-b bg-surface px-4">
          <Breadcrumb
            base={base}
            workspaceName={workspace.data?.name}
            section={sectionFor(
              pathname,
              base,
              activeProject?.name,
              activeChannel?.name ?? undefined,
            )}
          />
        </header>

        <main className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</main>
      </div>

      <CommandPalette
        workspaceId={workspaceId}
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  );
}

/**
 * Where you are, as a path rather than as a title.
 *
 * It names the workspace and the section only. Repeating the page's own
 * heading here would be two of the same sentence stacked, which is the thing
 * breadcrumbs are usually guilty of.
 */
function Breadcrumb({
  base,
  workspaceName,
  section,
}: {
  base: string;
  workspaceName: string | undefined;
  section: string | undefined;
}) {
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
      <Link
        href={base}
        className={cn(
          'truncate rounded-sm transition-colors duration-fast ease-out',
          section ? 'text-tertiary hover:text-secondary' : 'font-medium text-primary',
        )}
      >
        {workspaceName ?? ' '}
      </Link>
      {section ? (
        <>
          <span aria-hidden="true" className="text-tertiary">
            /
          </span>
          <span className="truncate font-medium text-primary">{section}</span>
        </>
      ) : null}
    </nav>
  );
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

function sectionFor(
  pathname: string | null,
  base: string,
  projectName: string | undefined,
  channelName: string | undefined,
): string | undefined {
  if (!pathname || pathname === base) return undefined;
  if (pathname.startsWith(`${base}/inbox`)) return 'Inbox';
  if (pathname.startsWith(`${base}/d`)) return 'Documents';
  if (pathname.startsWith(`${base}/p/`)) return projectName;
  if (pathname === `${base}/c`) return 'Channels';
  if (pathname.startsWith(`${base}/c/`)) return channelName ? `#${channelName}` : undefined;
  return undefined;
}

function NavPlaceholder({ rows }: { rows: number }) {
  return (
    <div className="flex flex-col gap-px" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => `nav-placeholder-${index}`).map((key) => (
        <div key={key} className="flex h-7 items-center px-2">
          <span className="h-3 w-full max-w-32 animate-pulse rounded-sm bg-muted" />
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

function InboxIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1.75 7.5h3l1 1.75h2.5l1-1.75h3" />
      <path d="M2.6 2.5h8.8l1.35 5v3.25a1 1 0 0 1-1 1H2.25a1 1 0 0 1-1-1V7.5z" />
    </svg>
  );
}

function DocumentIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 1.75h5L11 4.5v7.75H3z" />
      <path d="M8 1.75V4.5h3M5 7.5h4M5 9.75h4" />
    </svg>
  );
}

/** A spark. Distinct from the search glyph so the two are not one shape twice. */
function AssistantIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 16 16" width="16">
      <path
        d="M8 1.5 9.4 5.6 13.5 7 9.4 8.4 8 12.5 6.6 8.4 2.5 7 6.6 5.6 8 1.5Z"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.3"
      />
      <path
        d="M12.5 11v3M11 12.5h3"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}
