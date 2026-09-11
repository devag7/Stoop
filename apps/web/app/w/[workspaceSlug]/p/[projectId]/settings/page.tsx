import { ProjectSettings } from '@/components/project/ProjectSettings';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Project settings',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string; projectId: string }>;
}

export default async function ProjectSettingsPage({ params }: PageProps) {
  const { workspaceSlug, projectId } = await params;
  return <ProjectSettings projectId={projectId} workspaceSlug={workspaceSlug} />;
}
