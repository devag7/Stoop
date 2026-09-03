import { AiKeySettings } from '@/components/AiKeySettings';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'AI settings',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function AiSettingsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <AiKeySettings workspaceSlug={workspaceSlug} />;
}
