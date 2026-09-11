import { WorkspaceSettings } from '@/components/WorkspaceSettings';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Workspace settings',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function WorkspaceSettingsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <WorkspaceSettings workspaceSlug={workspaceSlug} />;
}
