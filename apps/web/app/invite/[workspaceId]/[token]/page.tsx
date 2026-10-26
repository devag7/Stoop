import { AcceptInvitation } from '@/components/workspace/AcceptInvitation';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Join a workspace',
  // An invitation link is a bearer credential. It must never be indexed, and
  // a crawler following one is a crawler spending somebody's invitation.
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ workspaceId: string; token: string }>;
}

export default async function InvitePage({ params }: PageProps) {
  const { workspaceId, token } = await params;
  return <AcceptInvitation token={token} workspaceId={workspaceId} />;
}
