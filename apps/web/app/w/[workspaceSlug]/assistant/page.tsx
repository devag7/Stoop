import { Assistant } from '@/components/ai/Assistant';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Assistant',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function AssistantPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <Assistant workspaceSlug={workspaceSlug} />;
}
