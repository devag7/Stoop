import { NewWorkspace } from '@/components/workspace/NewWorkspace';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'New workspace',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function NewWorkspacePage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <NewWorkspace workspaceSlug={workspaceSlug} />;
}
