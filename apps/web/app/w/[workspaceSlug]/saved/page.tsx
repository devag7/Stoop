import { SavedList } from '@/components/SavedList';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Saved',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function SavedPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <SavedList workspaceSlug={workspaceSlug} />;
}
