'use client';

import { AccountSecurity } from '@/components/settings/AccountSecurity';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Page, PageBody, PageHeader, PageSection } from '@/components/ui/Page';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { trpc } from '@/lib/trpc';
import { UserCircle } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Your own account, in the one place you would look for it.
 *
 * Until now there was nowhere at all: no way to change your name, no way to put
 * a face beside your messages, and no way to sign out — which made every
 * avatar in the product a coloured square of somebody's initials for good.
 *
 * The picture goes to object storage exactly as an attachment does — browser
 * straight to the bucket with a short-lived signed URL — and the column keeps
 * the path this server serves rather than a link that expires.
 */
export function ProfileSettings({ workspaceSlug }: { workspaceSlug: string }) {
  const utils = trpc.useUtils();
  const workspace = trpc.workspace.bySlug.useQuery({ slug: workspaceSlug });
  const workspaceId = workspace.data?.id;

  const me = trpc.user.me.useQuery();
  const picker = useRef<HTMLInputElement>(null);

  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [saved, setSaved] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!me.data) return;
    setName(me.data.name);
    setDisplayName(me.data.displayName ?? '');
    setTimezone(me.data.timezone ?? 'UTC');
  }, [me.data]);

  // Every zone the browser knows, rather than a hand-kept list missing
  // somebody's city.
  const zones = useMemo(() => {
    const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    return supported
      ? supported('timeZone')
      : ['UTC', 'Europe/London', 'America/New_York', 'Asia/Kolkata', 'Asia/Tokyo'];
  }, []);

  const refresh = async () => {
    await Promise.all([utils.user.me.invalidate(), utils.workspace.members.invalidate()]);
  };

  const update = trpc.user.updateProfile.useMutation({
    onSuccess: async () => {
      setSaved(true);
      await refresh();
    },
  });
  const imageUpload = trpc.attachment.imageUpload.useMutation();

  async function uploadPicture(chosen: FileList | null) {
    const file = chosen?.[0];
    if (!file || !workspaceId) return;
    setFailure(null);
    setUploading(true);

    try {
      const target = await imageUpload.mutateAsync({
        workspaceId,
        kind: 'avatar',
        mimeType: file.type || 'image/png',
        sizeBytes: file.size,
      });

      const response = await fetch(target.url, {
        method: 'PUT',
        body: file,
        headers: { 'content-type': file.type || 'image/png' },
      });
      if (!response.ok) throw new Error(`The picture did not upload (${response.status}).`);

      await update.mutateAsync({ image: target.path });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'That picture could not be saved.');
    } finally {
      setUploading(false);
      if (picker.current) picker.current.value = '';
    }
  }

  const dirty =
    Boolean(me.data) &&
    (name.trim() !== me.data?.name ||
      displayName.trim() !== (me.data?.displayName ?? '') ||
      timezone !== (me.data?.timezone ?? 'UTC'));

  return (
    <Page>
      <PageHeader icon={<UserCircle size={20} />} subtitle={me.data?.email} title="Your profile" />
      <PageBody variant="form">
        {me.isPending ? (
          <div className="flex flex-col gap-4">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : (
          <>
            <PageSection
              description="This is what colleagues see beside everything you write."
              title="Picture"
            >
              <div className="flex items-center gap-4">
                <Avatar
                  className="rounded-xl"
                  id={me.data?.id}
                  image={me.data?.image}
                  name={me.data?.displayName || me.data?.name}
                  size="lg"
                />
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-2">
                    <Button
                      disabled={!workspaceId || uploading}
                      loading={uploading}
                      onClick={() => picker.current?.click()}
                      size="sm"
                      variant="secondary"
                    >
                      {me.data?.image ? 'Change picture' : 'Upload a picture'}
                    </Button>
                    {me.data?.image ? (
                      <Button
                        className="hover:text-danger"
                        disabled={update.isPending}
                        onClick={() => update.mutate({ image: null })}
                        size="sm"
                        variant="ghost"
                      >
                        Remove
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-secondary text-xs">A square image works best. Up to 5MB.</p>
                </div>
                <input
                  accept="image/*"
                  aria-label="A picture of you"
                  className="hidden"
                  onChange={(event) => void uploadPicture(event.target.files)}
                  ref={picker}
                  type="file"
                />
              </div>
              {failure ? <p className="text-danger text-sm">{failure}</p> : null}
            </PageSection>

            <PageSection title="Details">
              <form
                className="flex flex-col gap-4"
                onSubmit={(event: FormEvent) => {
                  event.preventDefault();
                  if (!name.trim()) return;
                  setSaved(false);
                  update.mutate({
                    name: name.trim(),
                    displayName: displayName.trim() || null,
                    timezone,
                  });
                }}
              >
                <TextField
                  label="Full name"
                  maxLength={200}
                  onChange={(event) => setName(event.target.value)}
                  required
                  value={name}
                />

                <TextField
                  hint="What colleagues see. Leave it empty to use your full name."
                  label="Display name"
                  maxLength={200}
                  onChange={(event) => setDisplayName(event.target.value)}
                  value={displayName}
                />

                <label className="flex flex-col gap-1.5">
                  <span className="font-medium text-primary text-sm">Timezone</span>
                  <select
                    className={cn(
                      'h-9 rounded-md border border-border-default bg-surface px-2 text-base text-primary',
                      'outline-none focus:border-accent',
                    )}
                    onChange={(event) => setTimezone(event.target.value)}
                    value={timezone}
                  >
                    {zones.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone}
                      </option>
                    ))}
                  </select>
                  <span className="text-secondary text-xs">
                    Due dates and reminders are shown in this zone.
                  </span>
                </label>

                {update.error ? (
                  <p className="text-danger text-sm">{update.error.message}</p>
                ) : null}

                <div className="flex items-center gap-3 pt-1">
                  <Button disabled={!dirty} loading={update.isPending} type="submit">
                    Save changes
                  </Button>
                  {saved && !dirty ? <span className="text-secondary text-sm">Saved.</span> : null}
                </div>
              </form>
            </PageSection>

            {me.data ? (
              <AccountSecurity email={me.data.email} workspaceSlug={workspaceSlug} />
            ) : null}
          </>
        )}
      </PageBody>
    </Page>
  );
}
