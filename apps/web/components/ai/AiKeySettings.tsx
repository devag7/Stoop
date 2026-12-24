'use client';

import { SearchIndex } from '@/components/ai/SearchIndex';
import { Button } from '@/components/ui/Button';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Page, PageBody, PageHeader, PageSection } from '@/components/ui/Page';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { listState } from '@/lib/list-state';
import { trpc } from '@/lib/trpc';
import { Key } from '@phosphor-icons/react';
import { type FormEvent, useState } from 'react';

/**
 * Provider keys.
 *
 * The screen is mostly a warning label, and deliberately so. A key typed here
 * is encrypted under a key derived for that row before it reaches a column, and
 * no procedure can read it back — this page cannot show it either, which is why
 * the list holds four characters and a date rather than a masked field that
 * suggests the value is one click away.
 *
 * Revoking does not delete. The row is the trail somebody follows after a
 * credential leaks: who added it, and when it was last used.
 */

const PROVIDERS = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    note: 'Claude. No embeddings — pair with another for search.',
  },
  { id: 'openai', name: 'OpenAI', note: 'Chat and embeddings.' },
  {
    id: 'google',
    name: 'Google',
    note: 'Gemini. Embeddings are 768-wide and cannot be indexed here.',
  },
  { id: 'openrouter', name: 'OpenRouter', note: 'Many models behind one key.' },
  { id: 'ollama', name: 'Ollama', note: 'Local. No key needed — set the base URL.' },
  { id: 'azure_openai', name: 'Azure OpenAI', note: 'Needs your resource URL as the base URL.' },
] as const;

type Provider = (typeof PROVIDERS)[number]['id'];

export function AiKeySettings({ workspaceSlug }: { workspaceSlug: string }) {
  return (
    <Page>
      <PageHeader icon={<Key size={20} />} title="AI provider keys" />
      <PageBody variant="form">
        <ProviderKeys workspaceSlug={workspaceSlug} />
        <SearchIndex workspaceSlug={workspaceSlug} />
        <ApiTokens workspaceSlug={workspaceSlug} />
      </PageBody>
    </Page>
  );
}

function ProviderKeys({ workspaceSlug }: { workspaceSlug: string }) {
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const utils = trpc.useUtils();

  const keys = trpc.aiKey.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });
  const keyState = listState(workspace, keys);

  /**
   * Cancel, then invalidate. The page's first read of the list can still be in
   * flight when a quick person's save succeeds, and React Query joins a first
   * load that has no data yet instead of starting over: the list came back
   * from before the key existed, and the new key never appeared (the e2e
   * suite's "flaky" key test, Oct 2026).
   */
  const refreshKeys = async () => {
    await utils.aiKey.list.cancel();
    await utils.aiKey.list.invalidate();
  };

  const [provider, setProvider] = useState<Provider>('anthropic');
  const [key, setKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [label, setLabel] = useState('default');
  // A cap and the two prices that make it computable. The API refuses a budget
  // without them, so they belong on the same form — a control that can only be
  // refused is not a control.
  const [inputPrice, setInputPrice] = useState('');
  const [outputPrice, setOutputPrice] = useState('');
  const [budget, setBudget] = useState('');

  const create = trpc.aiKey.create.useMutation({
    onSuccess: async () => {
      // Cleared immediately: the value is of no further use to this page, and
      // a credential sitting in a React state tree is a credential in a heap
      // snapshot.
      setKey('');
      setBaseUrl('');
      setInputPrice('');
      setOutputPrice('');
      setBudget('');
      await refreshKeys();
    },
  });

  const revoke = trpc.aiKey.revoke.useMutation({
    onSuccess: refreshKeys,
  });

  const [editing, setEditing] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newCap, setNewCap] = useState('');

  const update = trpc.aiKey.update.useMutation({
    onSuccess: async () => {
      // The replacement credential is cleared for the same reason as on create.
      setNewKey('');
      setEditing(null);
      await refreshKeys();
    },
  });

  function startEditing(entry: { id: string; label: string; monthlyBudgetUsd: unknown }) {
    if (editing === entry.id) {
      setEditing(null);
      setNewKey('');
      return;
    }
    setEditing(entry.id);
    setNewLabel(entry.label);
    setNewKey('');
    setNewCap(entry.monthlyBudgetUsd ? String(entry.monthlyBudgetUsd) : '');
  }

  function saveEdit(id: string) {
    if (!workspaceId) return;
    const cap = Number(newCap);
    update.mutate({
      workspaceId,
      id,
      ...(newLabel.trim() ? { label: newLabel.trim() } : {}),
      // Sent only when typed. The stored key cannot be shown to edit, so an
      // empty box means "keep it", never "replace it with nothing".
      ...(newKey.trim() ? { key: newKey.trim() } : {}),
      monthlyBudgetUsd: newCap.trim() && Number.isFinite(cap) && cap > 0 ? cap : null,
    });
  }

  const selected = PROVIDERS.find((entry) => entry.id === provider);
  const needsKey = provider !== 'ollama';

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId) return;

    const config: Record<string, unknown> = {};
    if (baseUrl.trim()) config.baseUrl = baseUrl.trim();
    const prices = pricesFromForm(inputPrice, outputPrice);
    if (prices) Object.assign(config, prices);

    const cap = Number(budget);

    create.mutate({
      workspaceId,
      provider,
      label: label.trim() || 'default',
      key: key.trim(),
      ...(Object.keys(config).length > 0 ? { config } : {}),
      ...(budget.trim() && Number.isFinite(cap) && cap > 0 ? { monthlyBudgetUsd: cap } : {}),
      isDefault: (keys.data ?? []).length === 0,
    });
  }

  return (
    <>
      <PageSection
        description="Encrypted before they are stored, and never returned by any read. Only this instance ever holds them, and only the provider you choose ever sees them."
        title="Keys in this workspace"
      >
        {keyState.status === 'loading' ? (
          <ListSkeleton flush label="Loading keys" lines={2} rows={2} trailing />
        ) : keyState.status === 'error' ? (
          <LoadFailed error={keyState.error} onRetry={keyState.retry} size="sm" what="the keys" />
        ) : keys.data && keys.data.length > 0 ? (
          <ul>
            {keys.data.map((entry) => (
              <li className="border-border-subtle border-b py-2.5 last:border-b-0" key={entry.id}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-base text-primary">
                      {entry.provider}
                      {entry.isDefault ? ' · default' : ''}
                    </p>
                    <p className="text-secondary text-xs">
                      {entry.label}
                      {entry.hint ? ` · ends ${entry.hint}` : ' · no credential'}
                      {entry.lastUsedAt
                        ? ` · last used ${entry.lastUsedAt.toLocaleDateString()}`
                        : ''}
                      {entry.monthlyBudgetUsd
                        ? ` · capped at $${entry.monthlyBudgetUsd}/month`
                        : ' · uncapped'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {entry.isDefault ? null : (
                      <Button
                        disabled={!workspaceId || update.isPending}
                        onClick={() =>
                          workspaceId &&
                          update.mutate({ workspaceId, id: entry.id, isDefault: true })
                        }
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Make default
                      </Button>
                    )}
                    <Button
                      onClick={() => startEditing(entry)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {editing === entry.id ? 'Cancel' : 'Edit'}
                    </Button>
                    <Button
                      disabled={!workspaceId || revoke.isPending}
                      onClick={() => workspaceId && revoke.mutate({ workspaceId, id: entry.id })}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Revoke
                    </Button>
                  </div>
                </div>

                {editing === entry.id ? (
                  <form
                    className="mt-3 flex flex-col gap-3 rounded-lg bg-sunken p-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      saveEdit(entry.id);
                    }}
                  >
                    <TextField
                      label="Label"
                      onChange={(event) => setNewLabel(event.target.value)}
                      value={newLabel}
                    />
                    <TextField
                      autoComplete="off"
                      label="Replace the key"
                      onChange={(event) => setNewKey(event.target.value)}
                      placeholder="Leave blank to keep the current one"
                      type="password"
                      value={newKey}
                    />
                    <TextField
                      inputMode="decimal"
                      label="Monthly cap in USD"
                      onChange={(event) => setNewCap(event.target.value)}
                      placeholder="Blank for no cap"
                      value={newCap}
                    />
                    {update.error ? (
                      <p className="text-danger text-sm">{update.error.message}</p>
                    ) : null}
                    <Button disabled={!workspaceId || update.isPending} type="submit">
                      Save changes
                    </Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-secondary text-sm">
            None yet. The assistant is unavailable until there is one.
          </p>
        )}
        {update.error && !editing ? (
          <p className="text-danger text-sm">{update.error.message}</p>
        ) : null}
      </PageSection>

      <PageSection title="Add a key">
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <label className="flex flex-col gap-1.5">
            <span className="font-medium text-primary text-sm">Provider</span>
            <select
              className="h-9 w-full rounded-md border border-border-default bg-surface px-2 text-base text-primary outline-none focus:border-accent"
              onChange={(event) => setProvider(event.target.value as Provider)}
              value={provider}
            >
              {PROVIDERS.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
            {selected ? <span className="text-secondary text-xs">{selected.note}</span> : null}
          </label>

          <TextField
            label="Label"
            onChange={(event) => setLabel(event.target.value)}
            value={label}
          />

          {needsKey ? (
            <TextField
              autoComplete="off"
              label="API key"
              onChange={(event) => setKey(event.target.value)}
              placeholder="sk-…"
              type="password"
              value={key}
            />
          ) : null}

          <TextField
            label="Base URL"
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder={provider === 'ollama' ? 'http://localhost:11434' : 'Optional'}
            value={baseUrl}
          />

          <fieldset className="flex flex-col gap-3 rounded-lg border border-border-subtle p-3">
            <legend className="px-1 font-semibold text-secondary text-xs">
              Spending (optional)
            </legend>
            <p className="text-secondary text-xs">
              A cap is enforced in dollars, so it needs prices — this instance does not ship a price
              list, because provider pricing changes and a stale table would cap the wrong number.
              Copy both figures from your provider&rsquo;s pricing page. Leave all three blank for
              an uncapped key.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                inputMode="decimal"
                label="Input $ / million tokens"
                onChange={(event) => setInputPrice(event.target.value)}
                placeholder="3.00"
                value={inputPrice}
              />
              <TextField
                inputMode="decimal"
                label="Output $ / million tokens"
                onChange={(event) => setOutputPrice(event.target.value)}
                placeholder="15.00"
                value={outputPrice}
              />
            </div>
            <TextField
              inputMode="decimal"
              label="Monthly cap in USD"
              onChange={(event) => setBudget(event.target.value)}
              placeholder="20.00"
              value={budget}
            />
            {budget.trim() && !pricesFromForm(inputPrice, outputPrice) ? (
              <p className="text-danger text-xs">
                Both prices are needed before a cap can be enforced.
              </p>
            ) : null}
          </fieldset>

          {create.error ? <p className="text-danger text-sm">{create.error.message}</p> : null}

          <div>
            <Button
              disabled={!workspaceId || create.isPending || (needsKey && !key.trim())}
              type="submit"
            >
              Add key
            </Button>
          </div>
        </form>
      </PageSection>
    </>
  );
}

/**
 * The two prices, as the API expects them, or `null` if either is missing.
 *
 * The field names are the API's contract, not a display detail — `spend.ts`
 * reads exactly these two keys out of the stored configuration. Both or
 * neither, because a key priced on input alone produces a cost that is
 * quietly too low.
 */
function pricesFromForm(input: string, output: string): Record<string, number> | null {
  const inputUsd = Number(input);
  const outputUsd = Number(output);
  if (!input.trim() || !output.trim()) return null;
  if (!Number.isFinite(inputUsd) || !Number.isFinite(outputUsd)) return null;
  if (inputUsd < 0 || outputUsd < 0) return null;
  return { inputUsdPerMillionTokens: inputUsd, outputUsdPerMillionTokens: outputUsd };
}

/**
 * Tokens for Claude Desktop and Claude Code.
 *
 * The plaintext is shown once and never again — no read path can reconstruct
 * it, so this screen genuinely cannot show it a second time. That is worth
 * saying out loud on the screen rather than leaving the user to discover it by
 * navigating away.
 *
 * A token acts as an *agent*, not as you: narrower than your own role, and
 * every change it proposes waits for you to approve it here. Said plainly,
 * because a credential that looked like full account access would be a
 * different decision to hand out.
 */
function ApiTokens({ workspaceSlug }: { workspaceSlug: string }) {
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const utils = trpc.useUtils();

  const tokens = trpc.apiToken.list.useQuery({ workspaceId }, { enabled: Boolean(workspaceId) });
  const tokenState = listState(workspace, tokens);

  /** Cancel, then invalidate, for the same reason as `refreshKeys` above. */
  const refreshTokens = async () => {
    await utils.apiToken.list.cancel();
    await utils.apiToken.list.invalidate();
  };

  const [name, setName] = useState('Claude Desktop');
  const [minted, setMinted] = useState<string | null>(null);

  const create = trpc.apiToken.create.useMutation({
    onSuccess: async (result) => {
      setMinted(result.token);
      await refreshTokens();
    },
  });

  const revoke = trpc.apiToken.revoke.useMutation({
    onSuccess: refreshTokens,
  });

  return (
    <PageSection
      description="For Claude Desktop and Claude Code. A token acts as an assistant rather than as you — narrower than your own role, and every change it proposes waits here for your approval."
      title="API tokens"
    >
      {minted ? (
        <div className="rounded-lg border border-border-subtle bg-sunken p-3">
          <p className="font-medium text-primary text-sm">
            Copy this now. It cannot be shown again.
          </p>
          <pre className="mt-2 overflow-x-auto rounded bg-surface p-2 text-secondary text-xs">
            {minted}
          </pre>
          <p className="mt-2 text-secondary text-xs">
            The Stoop MCP server is not published on npm yet, so Claude runs it from a copy of the
            Stoop repository. Clone it, then run <code>pnpm install</code> and{' '}
            <code>pnpm --filter @stoop/mcp build</code>. Add this to{' '}
            <code>claude_desktop_config.json</code>, with the path changed to your copy:
          </p>
          <pre className="mt-1 overflow-x-auto rounded bg-surface p-2 text-secondary text-xs">
            {JSON.stringify(
              {
                mcpServers: {
                  stoop: {
                    command: 'node',
                    args: ['/path/to/stoop/apps/mcp/dist/index.js'],
                    env: {
                      STOOP_URL:
                        typeof window === 'undefined' ? 'https://…' : window.location.origin,
                      STOOP_TOKEN: minted,
                      STOOP_WORKSPACE_ID: workspaceId ?? '',
                    },
                  },
                },
              },
              null,
              2,
            )}
          </pre>
          <Button
            className="mt-3"
            onClick={() => setMinted(null)}
            size="sm"
            type="button"
            variant="secondary"
          >
            Done
          </Button>
        </div>
      ) : null}

      {tokenState.status === 'loading' ? (
        <ListSkeleton flush label="Loading tokens" lines={2} rows={2} trailing />
      ) : tokenState.status === 'error' ? (
        <LoadFailed
          error={tokenState.error}
          onRetry={tokenState.retry}
          size="sm"
          what="the tokens"
        />
      ) : tokens.data && tokens.data.length > 0 ? (
        <ul>
          {tokens.data.map((token) => (
            <li
              className="flex items-center justify-between gap-3 border-border-subtle border-b py-2.5 last:border-b-0"
              key={token.id}
            >
              <div className="min-w-0">
                <p className="font-semibold text-base text-primary">{token.name}</p>
                <p className="text-secondary text-xs">
                  {token.prefix}…
                  {token.lastUsedAt
                    ? ` · last used ${token.lastUsedAt.toLocaleDateString()}`
                    : ' · never used'}
                </p>
              </div>
              <Button
                disabled={!workspaceId || revoke.isPending}
                onClick={() => workspaceId && revoke.mutate({ workspaceId, id: token.id })}
                size="sm"
                type="button"
                variant="ghost"
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-secondary text-sm">None yet.</p>
      )}

      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!workspaceId) return;
          create.mutate({ workspaceId, name: name.trim() || 'Claude Desktop' });
        }}
      >
        <div className="flex-1">
          <TextField
            label="What is it for"
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        </div>
        <Button disabled={!workspaceId || create.isPending} type="submit">
          Create token
        </Button>
      </form>

      {create.error ? <p className="text-danger text-sm">{create.error.message}</p> : null}
    </PageSection>
  );
}
