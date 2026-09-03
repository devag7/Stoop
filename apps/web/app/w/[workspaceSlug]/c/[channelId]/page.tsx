'use client';

import { ChannelView } from '@/components/chat/ChannelView';
import { useParams } from 'next/navigation';

export default function ChannelPage() {
  const params = useParams<{ workspaceSlug: string; channelId: string }>();
  return <ChannelView workspaceSlug={params.workspaceSlug} channelId={params.channelId} />;
}
