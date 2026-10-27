import { People } from '@/components/workspace/People';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'People',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function PeoplePage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <People workspaceSlug={workspaceSlug} />;
}
