import { Teams } from '@/components/workspace/Teams';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Teams',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function TeamsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <Teams workspaceSlug={workspaceSlug} />;
}
