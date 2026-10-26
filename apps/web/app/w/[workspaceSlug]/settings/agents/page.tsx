import { ScheduledAgents } from '@/components/ai/ScheduledAgents';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Scheduled agents',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function ScheduledAgentsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <ScheduledAgents workspaceSlug={workspaceSlug} />;
}
