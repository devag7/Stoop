import { DirectMessages } from '@/components/chat/DirectMessages';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Direct messages',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function DirectMessagesPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <DirectMessages workspaceSlug={workspaceSlug} />;
}
