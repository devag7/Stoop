'use client';

import { WorkItemView } from '@/components/work-item/WorkItemView';
import { useParams } from 'next/navigation';

export default function WorkItemPage() {
  const params = useParams<{ workspaceSlug: string; workItemId: string }>();
  return <WorkItemView workspaceSlug={params.workspaceSlug} workItemId={params.workItemId} />;
}
