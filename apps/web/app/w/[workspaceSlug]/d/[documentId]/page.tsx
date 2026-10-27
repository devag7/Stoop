import { DocumentView } from '@/components/documents/DocumentView';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Document',
};

interface PageProps {
  /** Next 15 hands route params in asynchronously. */
  params: Promise<{ workspaceSlug: string; documentId: string }>;
}

export default async function DocumentPage({ params }: PageProps) {
  const { workspaceSlug, documentId } = await params;
  return <DocumentView workspaceSlug={workspaceSlug} documentId={documentId} />;
}
