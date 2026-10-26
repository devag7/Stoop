import { ProjectView } from '@/components/project/ProjectView';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Project',
};

interface PageProps {
  /** Next 15 hands route params in asynchronously. */
  params: Promise<{ workspaceSlug: string; projectId: string }>;
}

export default async function ProjectPage({ params }: PageProps) {
  const { workspaceSlug, projectId } = await params;
  return <ProjectView workspaceSlug={workspaceSlug} projectId={projectId} />;
}
