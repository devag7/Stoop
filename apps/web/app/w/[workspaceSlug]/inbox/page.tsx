import { Inbox, type InboxView } from '@/components/inbox/Inbox';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Inbox',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<{ view?: string }>;
}

const VIEWS = new Set<InboxView>(['all', 'unread', 'archived']);

/** An unknown `view` falls back to everything rather than 404ing on a typo. */
function viewFrom(value: string | undefined): InboxView {
  return VIEWS.has(value as InboxView) ? (value as InboxView) : 'all';
}

export default async function InboxPage({ params, searchParams }: PageProps) {
  const [{ workspaceSlug }, { view }] = await Promise.all([params, searchParams]);
  return <Inbox workspaceSlug={workspaceSlug} view={viewFrom(view)} />;
}
