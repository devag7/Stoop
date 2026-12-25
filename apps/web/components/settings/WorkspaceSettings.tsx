'use client';

import { WorkspaceExport } from '@/components/settings/WorkspaceExport';
import { Button } from '@/components/ui/Button';
import { Page, PageBody, PageHeader, PageSection } from '@/components/ui/Page';
import { Skeleton } from '@/components/ui/Skeleton';
import { trpc } from '@/lib/trpc';
import { GearSix } from '@phosphor-icons/react';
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

  const dirty =
    Boolean(workspace.data) &&
    (name.trim() !== workspace.data?.name ||
      description.trim() !== (workspace.data?.description ?? '') ||
      timezone !== (workspace.data?.timezone ?? 'UTC'));

  return (
    <Page>
      <PageHeader
        icon={<GearSix size={20} />}
        subtitle={workspaceSlug}
        title="Workspace settings"
      />
      <PageBody variant="form">
        {workspace.isPending ? (
          <div className="flex flex-col gap-4">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : (
          <>
            <PageSection
              description="Shown on the rail beside every screen. A square image works best, up to 5MB."
              title="Logo"
            >
              <div className="flex items-center gap-4">
                <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-brand font-bold text-lg text-on-accent">
                  {workspace.data?.logoUrl ? (
                    <img
                      alt=""
                      className="h-full w-full object-cover"
                      src={workspace.data.logoUrl}
                    />
                  ) : (
                    (workspace.data?.name ?? '?').slice(0, 1).toUpperCase()
                  )}
                </span>

                <div className="flex items-center gap-2">
                  <Button
                    disabled={!canManage || uploadingLogo}
                    onClick={() => logoPicker.current?.click()}
                    size="sm"
                    variant="secondary"
                  >
                    {uploadingLogo
                      ? 'Uploading…'
                      : workspace.data?.logoUrl
                        ? 'Change logo'
                        : 'Upload a logo'}
                  </Button>
                  {workspace.data?.logoUrl && canManage ? (
                    <Button
                      className="hover:text-danger"
                      disabled={update.isPending}
                      onClick={() => workspaceId && update.mutate({ workspaceId, logoUrl: null })}
                      size="sm"
                      variant="ghost"
                    >
                      Remove
                    </Button>
                  ) : null}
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
              {logoFailure ? <p className="text-danger text-sm">{logoFailure}</p> : null}
            </PageSection>

            <PageSection title="Details">
              <form
                className="flex flex-col gap-4"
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
                <label className="flex flex-col gap-1.5">
                  <span className={labelClass}>Name</span>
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

                <label className="flex flex-col gap-1.5">
                  <span className={labelClass}>Description</span>
                  <textarea
                    className={`${inputClass} h-auto min-h-20 resize-y py-2`}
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

                <label className="flex flex-col gap-1.5">
                  <span className={labelClass}>Timezone</span>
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
                  <span className="text-secondary text-xs">
                    The workspace&rsquo;s home timezone. Each person sees times in their own, set in
                    their profile.
                  </span>
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className={labelClass}>Address</span>
                  <input className={inputClass} disabled readOnly value={`/w/${workspaceSlug}`} />
                  <span className="text-secondary text-xs">
                    Fixed, so every link anybody has shared keeps working.
                  </span>
                </label>

                <div className="flex items-center gap-3 pt-1">
                  {canManage ? (
                    <Button
                      disabled={!dirty || !name.trim()}
                      loading={update.isPending}
                      type="submit"
                    >
                      Save changes
                    </Button>
                  ) : (
                    <span className="text-secondary text-sm">Only admins can change these.</span>
                  )}
                  {saved && !dirty ? <span className="text-success text-sm">Saved</span> : null}
                  {update.error ? (
                    <span className="text-danger text-sm">{update.error.message}</span>
                  ) : null}
                </div>
              </form>
            </PageSection>

            {canManage && workspaceId ? (
              <WorkspaceExport workspaceId={workspaceId} workspaceSlug={workspaceSlug} />
            ) : null}
          </>
        )}
      </PageBody>
    </Page>
  );
}

const labelClass = 'font-medium text-primary text-sm';

const inputClass =
  'h-9 rounded-md border border-border-default bg-surface px-2.5 text-base text-primary outline-none placeholder:text-tertiary focus:border-border-accent disabled:opacity-60';
