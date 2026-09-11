'use client';

import { EmptyState } from '@/components/EmptyState';
import { PriorityIcon } from '@/components/PriorityIcon';
import { useTopic } from '@/components/RealtimeProvider';
import { Skeleton } from '@/components/Skeleton';
import { StateDot } from '@/components/StateDot';
import { Composer } from '@/components/chat/Composer';
import { MessageList } from '@/components/chat/MessageList';
import { Activity } from '@/components/work-item/Activity';
import { Backlinks } from '@/components/work-item/Backlinks';
import { Relations } from '@/components/work-item/Relations';
import { TaskFiles } from '@/components/work-item/TaskFiles';
import { TimeTracker } from '@/components/work-item/TimeTracker';
import { WorkItemDetails } from '@/components/work-item/WorkItemDetails';
import { trpc } from '@/lib/trpc';
import { type StateGroup, identifierFor } from '@/lib/work-items';
import { topics } from '@sprintwire/realtime';
import Link from 'next/link';
import { useMemo } from 'react';

/**
 * One work item, and the conversation attached to it.
 *
 * The comments here are not a comment system. They are the same `messages`
 * rows, in a thread owned by this item instead of by a channel, rendered by the
 * same component the channel uses. That is the claim the product is built on,
 * and this page is where it either shows or does not: if these had needed their
 * own table, their own list component and their own realtime event, the
 * unification would be a slogan.
 */
export function WorkItemView({
  workspaceSlug,
  workItemId,
}: {
  workspaceSlug: string;
  workItemId: string;
}) {
  const utils = trpc.useUtils();

  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const ready = Boolean(workspaceId);

  const item = trpc.workItem.byId.useQuery({ workspaceId, id: workItemId }, { enabled: ready });

  const threadInput = useMemo(() => ({ workspaceId, workItemId }), [workspaceId, workItemId]);
  const thread = trpc.message.list.useQuery(threadInput, { enabled: ready });
  const links = trpc.message.linksFor.useQuery(threadInput, { enabled: ready });

  // The item's own topic already carries state changes and moves; a comment on
  // it arrives on the same one, so this page needs no knowledge of chat.
  useTopic(workspaceId ? topics.workItem(workspaceId, workItemId) : undefined, () => {
    void utils.message.list.invalidate(threadInput);
    void utils.workItem.byId.invalidate({ workspaceId, id: workItemId });
  });

  const send = trpc.message.send.useMutation({
    async onSuccess() {
      await utils.message.list.invalidate(threadInput);
    },
  });

  if (workspace.isLoading || item.isLoading) {
    return (
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (item.error || !item.data) {
    return (
      <div className="p-6">
        <EmptyState
          title="Work item not found"
          description="It may have been deleted, or it may belong to a workspace you are not in."
        />
      </div>
    );
  }

  const identifier = identifierFor(item.data.project?.key ?? '?', item.data.sequence);
  const origin = links.data?.links.filter((link) => link.linkType === 'created_from') ?? [];
  const mentions = links.data?.links.filter((link) => link.linkType === 'mentioned_in') ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-border-subtle border-b px-4">
        <span className="font-mono text-2xs text-tertiary">{identifier}</span>
        <h1 className="truncate font-medium text-primary text-sm">{item.data.title}</h1>
        <span className="ml-auto flex items-center gap-3">
          <PriorityIcon priority={item.data.priority} />
          {item.data.state ? (
            <span className="flex items-center gap-1.5 text-secondary text-xs">
              <StateDot group={item.data.state.group as StateGroup} />
              {item.data.state.name}
            </span>
          ) : null}
        </span>
      </header>

      {/*
        The conversation on the left, the fields on the right — the arrangement
        every tracker people already know uses, and for the same reason: the
        thread is what is read and the fields are what is changed.
      */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto">
            <TimeTracker workItemId={workItemId} workspaceId={workspaceId} />

            <Activity
              projectId={item.data.projectId}
              workItemId={workItemId}
              workspaceId={workspaceId}
            />

            <Relations
              canEdit
              workItemId={workItemId}
              workspaceId={workspaceId}
              workspaceSlug={workspaceSlug}
            />

            <TaskFiles workItemId={workItemId} workspaceId={workspaceId} />

            <Backlinks
              workItemId={workItemId}
              workspaceId={workspaceId}
              workspaceSlug={workspaceSlug}
            />

            {origin.length > 0 ? (
              <section className="border-border-subtle border-b bg-sunken px-4 py-3">
                <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">
                  Came out of
                </h2>
                <ul className="mt-1.5 flex flex-col gap-1.5">
                  {origin.map((link) => (
                    <li key={link.messageId}>
                      <Conversation link={link} slug={workspaceSlug} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {mentions.length > 0 ? (
              <section className="border-border-subtle border-b px-4 py-3">
                <h2 className="font-mono text-2xs text-tertiary uppercase tracking-caps">
                  Mentioned in
                </h2>
                <ul className="mt-1.5 flex flex-col gap-1.5">
                  {mentions.map((link) => (
                    <li key={link.messageId}>
                      <Conversation link={link} slug={workspaceSlug} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <MessageList messages={thread.data?.messages ?? []} links={thread.data?.links ?? []} />
          </div>

          <Composer
            channelName={identifier}
            draftKey={`work-item:${workItemId}`}
            onSend={async (body) => {
              await send.mutateAsync({ workspaceId, workItemId, body });
            }}
          />
        </div>

        <div className="min-h-0 overflow-y-auto">
          <WorkItemDetails
            archived={Boolean(item.data.archivedAt)}
            assigneeIds={item.data.assigneeIds}
            cycleId={item.data.cycleId}
            moduleIds={item.data.moduleIds}
            description={item.data.description}
            estimatePointId={item.data.estimatePointId}
            labelIds={item.data.labelIds}
            priority={item.data.priority}
            projectId={item.data.projectId}
            startDate={item.data.startDate}
            stateId={item.data.stateId}
            targetDate={item.data.targetDate}
            title={item.data.title}
            workItemId={workItemId}
            workspaceId={workspaceId}
            workspaceSlug={workspaceSlug}
          />
        </div>
      </div>
    </div>
  );
}

/** One message this item came out of, or was named in. */
function Conversation({
  link,
  slug,
}: {
  link: {
    messageId: string;
    channelId: string | null;
    body: string;
    authorName: string | null;
    createdAt: Date | string;
  };
  slug: string;
}) {
  const body = (
    <>
      <span className="font-medium text-primary">{link.authorName ?? 'Someone'}</span>
      <span className="truncate text-secondary">{link.body}</span>
    </>
  );

  return link.channelId ? (
    <Link
      href={`/w/${slug}/c/${link.channelId}`}
      className="flex items-baseline gap-2 rounded-md px-2 py-1 text-xs transition-colors duration-fast ease-out hover:bg-hover"
    >
      {body}
    </Link>
  ) : (
    <span className="flex items-baseline gap-2 px-2 py-1 text-xs">{body}</span>
  );
}
