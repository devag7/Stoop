'use client';

import { Skeleton } from '@/components/ui/Skeleton';
import { setActiveWorkspaceId, trpc } from '@/lib/trpc';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * The workspace's own name, description and clock.
 *
 * The timezone is the workspace's home zone. Nothing is computed from it today:
 * the times each person sees follow their own profile, and a scheduled agent
 * carries its own zone. It is kept because a team's home zone is what new
 * schedules should default to, and that is the next thing to read it.
 *
 * The address (slug) is deliberately not editable. Every link anybody has
 * shared — in chat, in email, in a bookmark — is built on it, and renaming it
 * would silently break all of them.
 */
export function WorkspaceSettings({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;
  const canManage = workspace.data?.role === 'admin' || workspace.data?.role === 'owner';

  useEffect(() => {
    setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [saved, setSaved] = useState(false);
  const logoPicker = useRef<HTMLInputElement>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [logoFailure, setLogoFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!workspace.data) return;
    setName(workspace.data.name);
    setDescription(workspace.data.description ?? '');
    setTimezone(workspace.data.timezone ?? 'UTC');
  }, [workspace.data]);

  // Every zone the browser knows, rather than a hand-kept list that is missing
  // somebody's city. Falls back to a short list where the API is unavailable.
  const zones = useMemo(() => {
    const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    return supported
      ? supported('timeZone')
      : ['UTC', 'Europe/London', 'America/New_York', 'Asia/Kolkata', 'Asia/Tokyo'];
  }, []);

  const imageUpload = trpc.attachment.imageUpload.useMutation();

  const update = trpc.workspace.update.useMutation({
    onSuccess: async () => {
      setSaved(true);
      await Promise.all([utils.workspace.bySlug.invalidate(), utils.workspace.list.invalidate()]);
    },
  });

  async function uploadLogo(chosen: FileList | null) {
    const file = chosen?.[0];
    if (!file || !workspaceId) return;
    setLogoFailure(null);
    setUploadingLogo(true);

    try {
      const target = await imageUpload.mutateAsync({
        workspaceId,
        kind: 'workspace_logo',
        mimeType: file.type || 'image/png',
        sizeBytes: file.size,
      });

      const response = await fetch(target.url, {
        method: 'PUT',
        body: file,
        headers: { 'content-type': file.type || 'image/png' },
      });
      if (!response.ok) throw new Error(`The logo did not upload (${response.status}).`);

      await update.mutateAsync({ workspaceId, logoUrl: target.path });
    } catch (error) {
      setLogoFailure(error instanceof Error ? error.message : 'That logo could not be saved.');
    } finally {
      setUploadingLogo(false);
      if (logoPicker.current) logoPicker.current.value = '';
    }
  }

  if (workspace.isPending) {
    return (
      <Page>
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-48 w-full" />
      </Page>
    );
  }

  const dirty =
    Boolean(workspace.data) &&
    (name.trim() !== workspace.data?.name ||
      description.trim() !== (workspace.data?.description ?? '') ||
      timezone !== (workspace.data?.timezone ?? 'UTC'));

  return (
    <Page>
      <header className="flex flex-col gap-1">
        <p className="label-caps">{workspaceSlug}</p>
        <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
          Workspace settings
        </h1>
      </header>

      <section className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-4">
        <h2 className="label-caps">Logo</h2>
        <div className="flex items-center gap-4">
          <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-brand font-black text-white text-lg">
            {workspace.data?.logoUrl ? (
              <img alt="" className="h-full w-full object-cover" src={workspace.data.logoUrl} />
            ) : (
              (workspace.data?.name ?? '?').slice(0, 1).toUpperCase()
            )}
          </span>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <button
                className="h-8 rounded-md border border-border-default px-2.5 font-bold text-secondary text-xs transition-colors duration-fast ease-out hover:bg-hover hover:text-primary disabled:opacity-50"
                disabled={!canManage || uploadingLogo}
                onClick={() => logoPicker.current?.click()}
                type="button"
              >
                {uploadingLogo
                  ? 'Uploading…'
                  : workspace.data?.logoUrl
                    ? 'Change logo'
                    : 'Upload a logo'}
              </button>
              {workspace.data?.logoUrl && canManage ? (
                <button
                  className="h-8 rounded-md px-2 text-tertiary text-xs transition-colors duration-fast ease-out hover:text-danger"
                  disabled={update.isPending}
                  onClick={() => workspaceId && update.mutate({ workspaceId, logoUrl: null })}
                  type="button"
                >
                  Remove
                </button>
              ) : null}
            </div>
            <p className="text-2xs text-tertiary">
              Shown on the rail beside every screen. A square image works best, up to 5MB.
            </p>
          </div>

          <input
            accept="image/*"
            aria-label="A logo for this workspace"
            className="hidden"
            onChange={(event) => void uploadLogo(event.target.files)}
            ref={logoPicker}
            type="file"
          />
        </div>
        {logoFailure ? <p className="text-danger text-xs">{logoFailure}</p> : null}
      </section>

      <form
        className="flex flex-col gap-4 rounded-lg border border-border-subtle bg-surface p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!workspaceId || !name.trim()) return;
          setSaved(false);
          update.mutate({
            workspaceId,
            name: name.trim(),
            description: description.trim() || null,
            timezone,
          });
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-2xs text-tertiary">Name</span>
          <input
            className={inputClass}
            disabled={!canManage}
            maxLength={200}
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
            value={name}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-2xs text-tertiary">Description</span>
          <textarea
            className={`${inputClass} min-h-20 resize-y`}
            disabled={!canManage}
            maxLength={2000}
            onChange={(event) => {
              setDescription(event.target.value);
              setSaved(false);
            }}
            placeholder="What this workspace is for."
            value={description}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-2xs text-tertiary">Timezone</span>
          <select
            className={inputClass}
            disabled={!canManage}
            onChange={(event) => {
              setTimezone(event.target.value);
              setSaved(false);
            }}
            value={timezone}
          >
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
          <span className="text-2xs text-tertiary">
            The workspace&rsquo;s home timezone. Each person sees times in their own, set in their
            profile.
          </span>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-2xs text-tertiary">Address</span>
          <input className={inputClass} disabled readOnly value={`/w/${workspaceSlug}`} />
          <span className="text-2xs text-tertiary">
            Fixed, so every link anybody has shared keeps working.
          </span>
        </label>

        <div className="flex items-center justify-end gap-3 border-border-subtle border-t pt-3">
          {update.error ? (
            <span className="text-danger text-xs">{update.error.message}</span>
          ) : null}
          {saved && !dirty ? <span className="text-success text-xs">Saved</span> : null}
          {canManage ? (
            <button
              className="rounded-md bg-accent px-3 py-1.5 font-medium text-on-accent text-sm disabled:opacity-50"
              disabled={!dirty || !name.trim() || update.isPending}
              type="submit"
            >
              {update.isPending ? 'Saving…' : 'Save changes'}
            </button>
          ) : (
            <span className="text-tertiary text-xs">Only admins can change these.</span>
          )}
        </div>
      </form>
    </Page>
  );
}

const inputClass =
  'rounded-md border border-border-subtle bg-surface px-2.5 py-1.5 text-primary text-sm outline-none placeholder:text-disabled focus:border-border-accent disabled:opacity-60';

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-10">{children}</div>;
}
