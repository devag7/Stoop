import { Inbox } from '@/components/Inbox';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Inbox',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function InboxPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <Inbox workspaceSlug={workspaceSlug} />;
}
