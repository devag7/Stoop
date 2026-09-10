import { Goals } from '@/components/Goals';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Goals',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function GoalsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <Goals workspaceSlug={workspaceSlug} />;
}
