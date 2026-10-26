import { DraftsAndScheduled } from '@/components/drafts/DraftsAndScheduled';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Drafts & scheduled',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function DraftsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <DraftsAndScheduled workspaceSlug={workspaceSlug} />;
}
