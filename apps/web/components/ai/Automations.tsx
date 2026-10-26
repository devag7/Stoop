'use client';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { trpc } from '@/lib/trpc';
import { type FormEvent, useState } from 'react';

/**
 * Rules that fire on a change and do one thing.
 *
 * The engine has been in since Phase 4 and nothing in the product could open
 * it. Like the scheduler, it was reachable only through the API.
 *
 * The form offers one trigger and one action, and no conditions. That is not
 * the router's limit — it accepts twenty conditions and ten actions — it is
 * the limit of what can be built here without a predicate editor, and a
 * half-built predicate editor is how you get a rule somebody believes is
 * narrower than it is. Rules with conditions can be created over the API and
 * are listed here in full, so nothing made elsewhere becomes invisible.
 *
 * Two actions the engine supports are absent from this list on purpose:
 * `post_message` needs a channel picker, and the ones the router itself
 * withholds (`call_webhook`, `run_agent`) are not offered anywhere.
 */

const TRIGGERS = [
  { value: 'work_item.created', label: 'An item is created' },
  { value: 'work_item.updated', label: 'An item is edited' },
  { value: 'work_item.state_changed', label: 'An item changes state' },
  { value: 'work_item.assigned', label: 'An item is assigned' },
  { value: 'work_item.commented', label: 'An item is commented on' },
] as const;

const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;

type TriggerType = (typeof TRIGGERS)[number]['value'];
type Priority = (typeof PRIORITIES)[number];
type ActionType = 'set_priority' | 'add_label' | 'unassign';

/** Exactly the three shapes `automation.create` accepts, and nothing wider. */
type RuleAction =
  | { type: 'set_priority'; params: { priority: Priority } }
  | { type: 'add_label'; params: { labelIds: string[] } }
  | { type: 'unassign'; params: Record<string, never> };

function describeTrigger(trigger: unknown): string {
  const type = (trigger as { type?: string })?.type;
  return TRIGGERS.find((entry) => entry.value === type)?.label ?? String(type ?? 'unknown');
}

function describeActions(actions: unknown): string {
  if (!Array.isArray(actions) || actions.length === 0) return 'does nothing';
  return actions.map((action) => String((action as { type?: string })?.type ?? '?')).join(', ');
}

export function Automations({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const enabled = Boolean(workspaceId);

  const rules = trpc.automation.list.useQuery({ workspaceId }, { enabled });
  const labels = trpc.label.list.useQuery({ workspaceId }, { enabled });

  const [name, setName] = useState('');
  const [triggerType, setTriggerType] = useState<TriggerType>('work_item.created');
  const [actionType, setActionType] = useState<ActionType>('set_priority');
  const [priority, setPriority] = useState<Priority>('high');
  const [labelId, setLabelId] = useState('');

  const refresh = () => {
    void utils.automation.list.invalidate();
  };

  const create = trpc.automation.create.useMutation({
    onSuccess: () => {
      setName('');
      refresh();
    },
  });
  const update = trpc.automation.update.useMutation({ onSuccess: refresh });
  const remove = trpc.automation.remove.useMutation({ onSuccess: refresh });

  const allLabels = labels.data?.labels ?? [];
  const actionIsReady = actionType !== 'add_label' || Boolean(labelId);

  function actionFor(): RuleAction {
    switch (actionType) {
      case 'set_priority':
        return { type: 'set_priority', params: { priority } };
      case 'add_label':
        return { type: 'add_label', params: { labelIds: [labelId] } };
      case 'unassign':
        return { type: 'unassign', params: {} };
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || !actionIsReady) return;

    const action = actionFor();

    create.mutate({
      workspaceId,
      name: name.trim(),
      trigger: { type: triggerType },
      actions: [action],
    });
  }

  return (
    <div className="mx-auto max-w-2xl space-y-10 p-6">
      <header>
        <h1 className="font-semibold text-lg text-primary">Automations</h1>
        <p className="mt-1 text-muted text-sm">
          A rule runs with the permissions of whoever created it, once per change, and never on a
          change another rule caused — so rules cannot chain, and there is no loop to bound.
        </p>
      </header>

      <section>
        <h2 className="mb-3 font-medium text-primary text-sm">Rules in this workspace</h2>
        {rules.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : rules.data && rules.data.length > 0 ? (
          <ul className="divide-y divide-border-subtle rounded-md border border-border-subtle">
            {rules.data.map((rule) => (
              <li className="flex flex-wrap items-start justify-between gap-3 p-3" key={rule.id}>
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-primary text-sm">
                    <span className="font-medium">{rule.name}</span>
                    {rule.isEnabled ? null : (
                      <span className="rounded-sm bg-muted px-1.5 py-0.5 text-tertiary text-2xs">
                        paused
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-muted text-xs">
                    When {describeTrigger(rule.trigger).toLowerCase()} →{' '}
                    {describeActions(rule.actions)}
                    {Array.isArray(rule.conditions) && rule.conditions.length > 0
                      ? ` · ${rule.conditions.length} condition(s)`
                      : ''}
                  </p>
                  <p className="mt-0.5 text-muted text-xs">
                    {rule.lastRunAt
                      ? `last fired ${rule.lastRunAt.toLocaleString()} · ${rule.lastRunStatus ?? 'unknown'}`
                      : 'has not fired yet'}
                    {rule.runCount > 0 ? ` · ${rule.runCount} runs` : ''}
                  </p>
                  {rule.lastRunError ? (
                    <p className="mt-1 text-danger text-xs">{rule.lastRunError}</p>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    disabled={!workspaceId || update.isPending}
                    onClick={() =>
                      workspaceId &&
                      update.mutate({ workspaceId, id: rule.id, isEnabled: !rule.isEnabled })
                    }
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {rule.isEnabled ? 'Pause' : 'Resume'}
                  </Button>
                  <Button
                    disabled={!workspaceId || remove.isPending}
                    onClick={() => workspaceId && remove.mutate({ workspaceId, id: rule.id })}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No automations"
            description="Label every item that arrives from intake, or clear the assignee when something goes back to the backlog."
          />
        )}
      </section>

      <form className="space-y-4" onSubmit={submit}>
        <h2 className="font-medium text-primary text-sm">Add a rule</h2>

        <TextField
          label="Name"
          onChange={(event) => setName(event.target.value)}
          placeholder="Escalate new bugs"
          required
          value={name}
        />

        <label className="block">
          <span className="mb-1 block text-secondary text-sm">When</span>
          <select
            className="w-full rounded-md border border-border-subtle bg-surface p-2 text-primary text-sm"
            onChange={(event) => setTriggerType(event.target.value as TriggerType)}
            value={triggerType}
          >
            {TRIGGERS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-secondary text-sm">Then</span>
          <select
            className="w-full rounded-md border border-border-subtle bg-surface p-2 text-primary text-sm"
            onChange={(event) => setActionType(event.target.value as ActionType)}
            value={actionType}
          >
            <option value="set_priority">Set the priority</option>
            <option value="add_label">Add a label</option>
            <option value="unassign">Clear the assignee</option>
          </select>
        </label>

        {actionType === 'set_priority' ? (
          <label className="block">
            <span className="mb-1 block text-secondary text-sm">Priority</span>
            <select
              className="w-full rounded-md border border-border-subtle bg-surface p-2 text-primary text-sm"
              onChange={(event) => setPriority(event.target.value as Priority)}
              value={priority}
            >
              {PRIORITIES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {actionType === 'add_label' ? (
          <label className="block">
            <span className="mb-1 block text-secondary text-sm">Label</span>
            <select
              className="w-full rounded-md border border-border-subtle bg-surface p-2 text-primary text-sm"
              onChange={(event) => setLabelId(event.target.value)}
              value={labelId}
            >
              <option value="">Choose a label</option>
              {allLabels.map((label) => (
                <option key={label.id} value={label.id}>
                  {label.name}
                </option>
              ))}
            </select>
            {allLabels.length === 0 ? (
              <span className="mt-1 block text-muted text-xs">
                This workspace has no labels yet.
              </span>
            ) : null}
          </label>
        ) : null}

        <p className="text-muted text-xs">
          The rule applies to every project. Narrowing it to one project, adding conditions, or
          posting to a channel are all things the API accepts and this form does not yet build.
        </p>

        {create.error ? <p className="text-danger text-sm">{create.error.message}</p> : null}

        <Button
          disabled={!workspaceId || create.isPending || !name.trim() || !actionIsReady}
          type="submit"
        >
          Add rule
        </Button>
      </form>
    </div>
  );
}
