import { Intake } from '@/components/intake/Intake';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Intake',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function IntakePage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <Intake workspaceSlug={workspaceSlug} />;
}
