import { ProfileSettings } from '@/components/settings/ProfileSettings';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Your profile',
};

interface PageProps {
  params: Promise<{ workspaceSlug: string }>;
}

export default async function ProfilePage({ params }: PageProps) {
  const { workspaceSlug } = await params;
  return <ProfileSettings workspaceSlug={workspaceSlug} />;
}
