import { ThreadsList } from '@/components/threads/ThreadsList';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Threads',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function ThreadsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <ThreadsList workspaceSlug={workspaceSlug} />;
}
