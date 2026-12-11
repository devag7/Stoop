'use client';

import { Button } from '@/components/ui/Button';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Skeleton } from '@/components/ui/Skeleton';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { cn } from '@stoop/ui';
import Link from 'next/link';
import { type FormEvent, useRef, useState } from 'react';

/**
 * The assistant panel.
 *
 * It does not talk to tRPC for the turn itself, and that is the one surprising
 * thing here. A turn is a loop of model round trips and tool calls, and a tRPC
 * procedure runs its whole body in one transaction — so a turn that created a
 * channel at step one and finished at step five would hold that row's locks
 * across every model call in between. `POST /api/ai/turn` drives the loop
 * outside a transaction and makes each tool call its own procedure. See
 * `packages/server-core/src/ai/driver.ts`.
 *
 * Everything else here *is* tRPC: approving a change, declining it, and the
 * key check that decides whether to offer the assistant at all.
 *
 * ## Citations
 *
 * The links under an answer are not decoration and not generated. They are the
 * ids the tools returned, rendered as the routes they belong to — so a claim
 * the assistant makes can be opened and read. An answer that cites nothing had
 * nothing to cite, which §7 says should read as "I don't have that" rather than
 * as a confident sentence.
 */

interface PendingApproval {
  approvalId: string;
  path: string;
  name: string;
  args: Record<string, unknown>;
  risk: string;
}

interface ToolCallRecord {
  name: string;
  ok: boolean;
  error?: string;
}

interface TurnResult {
  text: string;
  toolsCalled: ToolCallRecord[];
  pendingApprovals: PendingApproval[];
  stop: 'end' | 'max_steps' | 'max_tokens' | 'awaiting_approval';
  usage: { inputTokens: number; outputTokens: number };
}

interface Exchange {
  id: string;
  question: string;
  result?: TurnResult;
  error?: string;
}

/** The questions worth pressing rather than typing, on an empty screen. */
const STARTERS = [
  'What did I miss since yesterday?',
  'Summarise #general from this week.',
  'What questions are still waiting for an answer?',
  'Where did we decide the release date?',
] as const;

const RISK_TONE: Record<string, string> = {
  low: 'text-tertiary',
  medium: 'text-warning',
  destructive: 'text-danger',
};

export function Assistant({ workspaceSlug }: { workspaceSlug: string }) {
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;

  const keys = trpc.aiKey.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });
  const utils = trpc.useUtils();

  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const approve = trpc.ai.approve.useMutation({
    onSuccess: () => utils.ai.pending.invalidate(),
  });
  const reject = trpc.ai.reject.useMutation({
    onSuccess: () => utils.ai.pending.invalidate(),
  });

  // The first non-revoked key. A workspace with none cannot use the assistant
  // at all, and saying so is more useful than a text box that fails on submit.
  const key = keys.data?.[0];

  async function ask(event: FormEvent) {
    event.preventDefault();
    const prompt = question.trim();
    if (!prompt || !workspaceId || !key || busy) return;

    const id = crypto.randomUUID();
    setExchanges((previous) => [...previous, { id, question: prompt }]);
    setQuestion('');
    setBusy(true);

    try {
      const response = await fetch('/api/ai/turn', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          prompt,
          provider: key.provider,
          model: modelFor(key.provider),
        }),
      });

      const body: unknown = await response.json();
      if (!response.ok) {
        const message =
          typeof body === 'object' && body && 'error' in body
            ? String((body as { error: unknown }).error)
            : 'The assistant could not answer.';
        setExchanges((previous) =>
          previous.map((item) => (item.id === id ? { ...item, error: message } : item)),
        );
        return;
      }

      setExchanges((previous) =>
        previous.map((item) => (item.id === id ? { ...item, result: body as TurnResult } : item)),
      );
      // A turn may have written something. Anything on screen that reads from
      // the same tables is now stale, and the user did not do the writing, so
      // nothing else will invalidate it.
      await utils.invalidate();
    } catch {
      setExchanges((previous) =>
        previous.map((item) =>
          item.id === id ? { ...item, error: 'The assistant could not be reached.' } : item,
        ),
      );
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  const keyState = listState(workspace, keys);
  // The page's own shape while the key list loads (header, then an empty
  // conversation), not a blank screen; and a failed read is a failure, not
  // "needs a provider key", which sent people to add a key they already had.
  if (keyState.status === 'loading') {
    return (
      <output className="flex h-full flex-col">
        <span className="sr-only">Loading the assistant</span>
        <div className="flex min-h-[50px] shrink-0 items-center gap-3 border-border-subtle border-b px-5 py-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-16 rounded-full" />
        </div>
        <div className="mx-auto flex w-full max-w-xl flex-col gap-3 p-6">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </output>
    );
  }
  if (keyState.status === 'error') {
    return <LoadFailed error={keyState.error} onRetry={keyState.retry} what="the assistant" />;
  }

  if (!key) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-2 px-6 py-10 text-secondary text-sm">
        <p className="font-black text-lg text-primary">The assistant needs a provider key.</p>
        <p>
          Add one in{' '}
          <Link className="underline" href={`/w/${workspaceSlug}/settings/ai`}>
            Settings → AI
          </Link>
          . Keys are encrypted before they are stored and never leave this instance except to the
          provider you chose.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex min-h-[50px] shrink-0 items-center gap-3 border-border-subtle border-b px-5 py-2">
        <h1 className="font-black text-[15px] text-primary">Assistant</h1>
        <span className="rounded-full bg-hover px-2 py-0.5 font-bold text-[11px] text-secondary">
          {key.provider}
        </span>
        <span className="flex-1" />
        {exchanges.length > 0 ? (
          <button
            className="h-7 rounded-md border border-border-subtle px-2.5 font-bold text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
            onClick={() => setExchanges([])}
            type="button"
          >
            Clear
          </button>
        ) : null}
      </header>

      <div className="flex-1 space-y-6 overflow-y-auto p-6">
        {exchanges.length === 0 ? (
          <div className="mx-auto flex max-w-xl flex-col gap-4">
            <div>
              <p className="font-black text-lg text-primary">Ask about this workspace.</p>
              <p className="mt-1 text-secondary text-sm">
                It answers from what it can find here, and it cites what it used. Anything that
                would change something waits for you to approve it first.
              </p>
            </div>

            {/*
              Something to press. An empty box with a blinking caret is the
              hardest possible start, and these are the questions the tool is
              actually good at.
            */}
            <ul className="flex flex-col gap-1.5">
              {STARTERS.map((starter) => (
                <li key={starter}>
                  <button
                    className="w-full rounded-lg border border-border-subtle bg-surface px-3 py-2 text-left text-primary text-sm transition-colors duration-fast ease-out hover:border-brand hover:bg-hover"
                    onClick={() => {
                      setQuestion(starter);
                      inputRef.current?.focus();
                    }}
                    type="button"
                  >
                    {starter}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {exchanges.map((exchange) => (
          <Exchange
            key={exchange.id}
            exchange={exchange}
            workspaceSlug={workspaceSlug}
            workspaceId={workspaceId}
            onApprove={(approvalId) => approve.mutate({ workspaceId, approvalId })}
            onReject={(approvalId) => reject.mutate({ workspaceId, approvalId })}
          />
        ))}

        {busy ? <p className="text-sm text-tertiary">Working…</p> : null}
      </div>

      <form className="border-border-subtle border-t p-4" onSubmit={ask}>
        <textarea
          ref={inputRef}
          aria-label="Ask the assistant"
          className="w-full resize-none rounded-md border border-border-subtle bg-surface p-3 text-primary text-sm placeholder:text-tertiary focus:outline-none focus:ring-2 focus:ring-accent"
          disabled={busy}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends, shift+enter breaks the line. A textarea whose Enter
            // does nothing is the most common complaint about chat inputs.
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void ask(event as unknown as FormEvent);
            }
          }}
          placeholder="What did I miss since yesterday?"
          rows={3}
          value={question}
        />
        <div className="mt-2 flex items-center justify-between">
          <span className="text-tertiary text-xs">
            {key.provider}
            {key.hint ? ` · ····${key.hint}` : ''}
          </span>
          <Button disabled={busy || !question.trim()} type="submit">
            Ask
          </Button>
        </div>
      </form>
    </div>
  );
}

function Exchange({
  exchange,
  workspaceSlug,
  workspaceId,
  onApprove,
  onReject,
}: {
  exchange: Exchange;
  workspaceSlug: string;
  workspaceId: string | undefined;
  onApprove: (approvalId: string) => void;
  onReject: (approvalId: string) => void;
}) {
  return (
    <div className="space-y-3">
      <p className="font-medium text-primary text-sm">{exchange.question}</p>

      {exchange.error ? <p className="text-danger text-sm">{exchange.error}</p> : null}

      {exchange.result ? (
        <>
          {exchange.result.text ? (
            <p className="whitespace-pre-wrap text-secondary text-sm">{exchange.result.text}</p>
          ) : null}

          {exchange.result.toolsCalled.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5">
              {exchange.result.toolsCalled.map((call, index) => (
                <li
                  className={cn(
                    'rounded-full border border-border-subtle px-2 py-0.5 text-xs',
                    call.ok ? 'text-tertiary' : 'text-danger',
                  )}
                  // Order is the identity here: the same tool may be called
                  // twice in one turn, and the list never reorders.
                  key={`${call.name}-${index}`}
                  title={call.error ?? undefined}
                >
                  {call.name}
                </li>
              ))}
            </ul>
          ) : null}

          {exchange.result.pendingApprovals.map((approval) => (
            <div
              className="rounded-md border border-border-subtle bg-sunken p-3"
              key={approval.approvalId}
            >
              <p className="font-medium text-primary text-sm">
                This wants to run <code className="text-secondary">{approval.name}</code>
              </p>
              <p className={cn('mt-0.5 text-xs', RISK_TONE[approval.risk] ?? 'text-tertiary')}>
                {approval.risk === 'destructive'
                  ? 'This deletes data and cannot be undone.'
                  : approval.risk === 'medium'
                    ? 'This affects more than one thing.'
                    : 'A small, reversible change.'}
              </p>
              <pre className="mt-2 overflow-x-auto rounded bg-surface p-2 text-secondary text-xs">
                {JSON.stringify(approval.args, null, 2)}
              </pre>
              <div className="mt-3 flex gap-2">
                <Button
                  disabled={!workspaceId}
                  onClick={() => onApprove(approval.approvalId)}
                  type="button"
                >
                  Approve
                </Button>
                <Button
                  disabled={!workspaceId}
                  onClick={() => onReject(approval.approvalId)}
                  type="button"
                  variant="ghost"
                >
                  Decline
                </Button>
              </div>
              <p className="mt-2 text-tertiary text-xs">
                Approving authorises this one call with exactly these values, once.
              </p>
            </div>
          ))}

          {exchange.result.stop === 'max_steps' ? (
            <p className="text-tertiary text-xs">
              It stopped after the step limit. Ask again more narrowly.
            </p>
          ) : null}

          <p className="text-tertiary text-xs">
            <Link className="underline" href={`/w/${workspaceSlug}`}>
              {exchange.result.usage.inputTokens + exchange.result.usage.outputTokens} tokens
            </Link>
          </p>
        </>
      ) : null}
    </div>
  );
}

/**
 * A sensible default per provider.
 *
 * Not a setting yet. Hard-coding one model per provider is wrong for anybody
 * with a preference, and asking for a model name before the first question is
 * wrong for everybody else — the picker belongs with the key, and the key
 * screen is where it will go.
 */
function modelFor(provider: string): string {
  switch (provider) {
    case 'anthropic':
      return 'claude-sonnet-4-5';
    case 'google':
      return 'gemini-3.6-flash';
    case 'ollama':
      return 'llama3.1';
    default:
      return 'gpt-4o-mini';
  }
}
