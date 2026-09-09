import { Automations } from '@/components/Automations';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Automations',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function AutomationsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <Automations workspaceSlug={workspaceSlug} />;
}
