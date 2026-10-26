'use client';

import { Composer } from '@/components/chat/Composer';
import { MessageList } from '@/components/chat/MessageList';
import { useTopic } from '@/components/realtime/RealtimeProvider';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { Activity } from '@/components/work-item/Activity';
import { Backlinks } from '@/components/work-item/Backlinks';
import { PriorityBadge } from '@/components/work-item/PriorityBadge';
import { Relations } from '@/components/work-item/Relations';
import { StateDot } from '@/components/work-item/StateDot';
import { TaskFiles } from '@/components/work-item/TaskFiles';
import { TimeTracker } from '@/components/work-item/TimeTracker';
import { TaskSummary, WorkItemDetails } from '@/components/work-item/WorkItemDetails';
import { trpc } from '@/lib/trpc';
import { type StateGroup, identifierFor } from '@/lib/work-items';
import { topics } from '@sprintwire/realtime';
import Link from 'next/link';
import { useMemo, useState } from 'react';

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
  const [copied, setCopied] = useState(false);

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
      <header className="flex min-h-[50px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-border-subtle border-b px-5 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {item.data.project ? (
            <>
              <Link
                className="shrink-0 font-bold text-secondary text-sm transition-colors duration-fast ease-out hover:text-primary hover:underline"
                href={`/w/${workspaceSlug}/p/${item.data.projectId}`}
              >
                {item.data.project.name}
              </Link>
              <span aria-hidden="true" className="text-tertiary">
                /
              </span>
            </>
          ) : null}
          <span className="shrink-0 font-mono text-tertiary text-xs">{identifier}</span>
          <h1 className="min-w-0 truncate font-black text-[15px] text-primary">
            {item.data.title}
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {item.data.state ? (
            <span className="flex items-center gap-1.5 rounded-full bg-hover px-2.5 py-1 font-bold text-secondary text-xs">
              <StateDot group={item.data.state.group as StateGroup} />
              {item.data.state.name}
            </span>
          ) : null}
          <PriorityBadge priority={item.data.priority} />
          <button
            className="flex h-7 items-center rounded-md border border-border-subtle px-2.5 font-bold text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
            onClick={() => {
              void navigator.clipboard?.writeText(window.location.href).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
            type="button"
          >
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>
      </header>

      {/*
        The conversation on the left, the fields on the right — the arrangement
        every tracker people already know uses, and for the same reason: the
        thread is what is read and the fields are what is changed.
      */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto">
            <TaskSummary
              description={item.data.description}
              title={item.data.title}
              workItemId={workItemId}
              workspaceId={workspaceId}
            />

            {origin.length > 0 ? (
              <section className="border-border-subtle border-b bg-sunken px-4 py-3">
                <h2 className="label-caps">Came out of</h2>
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
                <h2 className="label-caps">Mentioned in</h2>
                <ul className="mt-1.5 flex flex-col gap-1.5">
                  {mentions.map((link) => (
                    <li key={link.messageId}>
                      <Conversation link={link} slug={workspaceSlug} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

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

            <TimeTracker workItemId={workItemId} workspaceId={workspaceId} />

            <Activity
              projectId={item.data.projectId}
              workItemId={workItemId}
              workspaceId={workspaceId}
            />

            <div className="flex items-center gap-2 px-4 pt-4">
              <h2 className="label-caps">Comments</h2>
              {(thread.data?.messages.length ?? 0) > 0 ? (
                <span className="rounded-full bg-hover px-1.5 font-bold text-[11px] text-secondary tabular-nums">
                  {thread.data?.messages.length}
                </span>
              ) : null}
            </div>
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
            estimatePointId={item.data.estimatePointId}
            labelIds={item.data.labelIds}
            priority={item.data.priority}
            projectId={item.data.projectId}
            startDate={item.data.startDate}
            stateId={item.data.stateId}
            targetDate={item.data.targetDate}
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
