'use client';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, PageSection } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { Clock } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { type FormEvent, useState } from 'react';

/**
 * Agents that run on a schedule.
 *
 * The router, the scheduler, the claim function and the delivery path have all
 * been in since Phase 4, and until now nothing in the product could reach
 * them: an operator had to create an agent through the API or over MCP. A
 * feature the README advertises and the interface cannot open is a feature
 * most people will never learn exists.
 *
 * Two fields the API accepts are deliberately absent here.
 *
 * `autoApproveTools` is stored and honoured by nothing — the scheduler
 * explains why at length, and offering a switch that does nothing is worse
 * than offering none.
 *
 * `toolAllowlist` is left empty, which means "every tool the run-as user could
 * call anyway". Narrowing it further is a real thing to want, but the honest
 * control for it is a list of the workspace's exposed tools, and inventing a
 * free-text field where a typo silently removes a capability is not that.
 */

/** Enough of a cron vocabulary to cover what people actually schedule. */
const PRESETS = [
  { label: 'Every weekday at 09:00', value: '0 9 * * 1-5' },
  { label: 'Every day at 09:00', value: '0 9 * * *' },
  { label: 'Every Monday at 09:00', value: '0 9 * * 1' },
  { label: 'Every Friday at 17:00', value: '0 17 * * 5' },
  { label: 'Every hour', value: '0 * * * *' },
];

export function ScheduledAgents({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const enabled = Boolean(workspaceId);

  const agents = trpc.agent.list.useQuery({ workspaceId }, { enabled });
  const channels = trpc.channel.list.useQuery({ workspaceId }, { enabled });
  const state = listState(workspace, agents);

  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [cronExpression, setCronExpression] = useState(PRESETS[0]?.value ?? '0 9 * * 1-5');
  const [timezone, setTimezone] = useState('UTC');
  const [channelId, setChannelId] = useState('');
  // Deleting an agent throws away its schedule and its history, and the button
  // sat one click away from doing it.
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const refresh = () => {
    void utils.agent.list.invalidate();
  };

  const create = trpc.agent.create.useMutation({
    onSuccess: () => {
      setName('');
      setPrompt('');
      refresh();
    },
  });
  const update = trpc.agent.update.useMutation({ onSuccess: refresh });
  const runNow = trpc.agent.runNow.useMutation({ onSuccess: refresh });
  const remove = trpc.agent.remove.useMutation({ onSuccess: refresh });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId) return;
    create.mutate({
      workspaceId,
      name: name.trim(),
      prompt: prompt.trim(),
      cronExpression,
      timezone: timezone.trim() || 'UTC',
      // Where the run reports to. Without a target a scheduled run happens and
      // nobody hears about it, including the approvals it is waiting on, so a
      // channel is the default worth steering people to.
      ...(channelId
        ? { deliveryTarget: 'channel' as const, deliveryChannelId: channelId }
        : { deliveryTarget: 'none' as const }),
    });
  }

  const named = (channels.data?.channels ?? []).filter(
    (channel) => channel.type !== 'dm' && channel.type !== 'group_dm',
  );

  return (
    <Page>
      <PageHeader icon={<Clock size={20} />} subtitle="Automation" title="Scheduled agents" />
      <PageBody variant="form">
        <PageSection
          description="An agent runs your prompt on a schedule, with your permissions, narrowed because it acts as an agent. Anything it wants to change waits for you to approve it — an unattended run has nobody to ask, so it proposes and reports instead of writing."
          title="Agents in this workspace"
        >
          {state.status === 'loading' ? (
            <ListSkeleton flush label="Loading agents" lines={2} rows={3} trailing />
          ) : state.status === 'error' ? (
            <LoadFailed error={state.error} onRetry={state.retry} size="sm" what="the agents" />
          ) : agents.data && agents.data.length > 0 ? (
            <ul>
              {agents.data.map((agent) => (
                <li
                  className="flex flex-wrap items-start justify-between gap-3 border-border-subtle border-b py-3 last:border-b-0"
                  key={agent.id}
                >
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-base text-primary">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          agent.isEnabled ? 'bg-success' : 'bg-tertiary',
                        )}
                      />
                      <span className="font-bold">{agent.name}</span>
                      {agent.isEnabled ? null : (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-semibold text-2xs text-secondary">
                          Paused
                        </span>
                      )}
                    </p>
                    {/*
                    The schedule in words. `0 9 * * 1-5` is precise and unreadable,
                    and the preset that made it is right there to say it plainly.
                  */}
                    <p className="mt-1 text-secondary text-xs">
                      {describeSchedule(agent.cronExpression)} · {agent.timezone}
                    </p>
                    <p className="mt-0.5 text-tertiary text-xs">
                      {agent.lastRunAt
                        ? `Last run ${agent.lastRunAt.toLocaleString()} · ${agent.lastRunStatus ?? 'unknown'}`
                        : 'Has not run yet'}
                      {agent.runCount > 0
                        ? ` · ${agent.runCount} ${agent.runCount === 1 ? 'run' : 'runs'}`
                        : ''}
                    </p>
                    {agent.lastRunError ? (
                      <p className="mt-1 text-danger text-xs">{agent.lastRunError}</p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      disabled={!workspaceId || runNow.isPending}
                      onClick={() => workspaceId && runNow.mutate({ workspaceId, id: agent.id })}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Run now
                    </Button>
                    <Button
                      disabled={!workspaceId || update.isPending}
                      onClick={() =>
                        workspaceId &&
                        update.mutate({ workspaceId, id: agent.id, isEnabled: !agent.isEnabled })
                      }
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {agent.isEnabled ? 'Pause' : 'Resume'}
                    </Button>
                    {confirmDelete === agent.id ? (
                      <>
                        <Button
                          disabled={!workspaceId || remove.isPending}
                          onClick={() => {
                            if (!workspaceId) return;
                            remove.mutate({ workspaceId, id: agent.id });
                            setConfirmDelete(null);
                          }}
                          size="sm"
                          type="button"
                          variant="danger"
                        >
                          Delete for good
                        </Button>
                        <Button
                          onClick={() => setConfirmDelete(null)}
                          size="sm"
                          type="button"
                          variant="ghost"
                        >
                          Keep
                        </Button>
                      </>
                    ) : (
                      <Button
                        disabled={!workspaceId || remove.isPending}
                        onClick={() => setConfirmDelete(agent.id)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Delete…
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={<Clock size={24} />}
              title="No scheduled agents"
              description="A standup digest at 09:00, or a Friday sweep for items that went stale. The agent posts what it found and asks before it changes anything."
            />
          )}
        </PageSection>

        <PageSection title="Add an agent">
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <TextField
              label="Name"
              onChange={(event) => setName(event.target.value)}
              placeholder="Standup digest"
              required
              value={name}
            />

            <label className="flex flex-col gap-1.5">
              <span className={FIELD_LABEL}>Prompt</span>
              <textarea
                className={cn(
                  'min-h-24 w-full rounded-md border border-border-default bg-surface px-2.5 py-2',
                  'text-base text-primary outline-none placeholder:text-tertiary focus:border-accent',
                )}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="Summarise yesterday in #general: decisions, open questions, and anything waiting on someone."
                value={prompt}
              />
              <span className="text-secondary text-xs">
                Written for the agent, not for a person. Say what to look at and what to produce.
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className={FIELD_LABEL}>Schedule</span>
              <select
                className={SELECT}
                onChange={(event) => setCronExpression(event.target.value)}
                value={cronExpression}
              >
                {PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
                {PRESETS.every((preset) => preset.value !== cronExpression) ? (
                  <option value={cronExpression}>{cronExpression}</option>
                ) : null}
              </select>
            </label>

            <TextField
              hint="An IANA name — the schedule is evaluated in this zone, so a 09:00 digest arrives at 09:00 where the team is."
              label="Time zone"
              onChange={(event) => setTimezone(event.target.value)}
              placeholder="Europe/London"
              value={timezone}
            />

            <label className="flex flex-col gap-1.5">
              <span className={FIELD_LABEL}>Report to</span>
              <select
                className={SELECT}
                onChange={(event) => setChannelId(event.target.value)}
                value={channelId}
              >
                <option value="">Nowhere — the run is recorded but not posted</option>
                {named.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    #{channel.name}
                  </option>
                ))}
              </select>
              <span className="text-secondary text-xs">
                Also where it says what is waiting for approval. A run that stops at an approval
                nobody was told about looks like a run that did nothing.
              </span>
            </label>

            {create.error ? <p className="text-danger text-sm">{create.error.message}</p> : null}

            <div>
              <Button
                disabled={!workspaceId || create.isPending || !name.trim() || !prompt.trim()}
                type="submit"
              >
                Add agent
              </Button>
            </div>
          </form>
        </PageSection>
      </PageBody>
    </Page>
  );
}

const FIELD_LABEL = 'font-medium text-primary text-sm';

const SELECT =
  'h-9 w-full rounded-md border border-border-default bg-surface px-2 text-base text-primary outline-none focus:border-accent';

/** A cron expression in words, when it is one of the ones this screen offers. */
function describeSchedule(cronExpression: string): string {
  return PRESETS.find((preset) => preset.value === cronExpression)?.label ?? cronExpression;
}
