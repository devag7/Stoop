import { DocumentList } from '@/components/documents/DocumentList';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Documents',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function DocumentsPage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <DocumentList workspaceSlug={workspaceSlug} />;
}
