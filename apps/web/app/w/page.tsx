'use client';

import { Wordmark } from '@/components/shell/Mark';
import { LoadFailed } from '@/components/ui/LoadFailed';
import { Skeleton } from '@/components/ui/Skeleton';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { CreateWorkspaceForm } from '@/components/workspace/CreateWorkspaceForm';
import { useSession } from '@/lib/auth-client';
import { trpc } from '@/lib/trpc';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Where sign-in lands.
 *
 * One server call decides what happens next — no workspace, exactly one, or a
 * choice. Keeping that decision on the server means the client cannot show a
 * workspace the user is not actually a member of.
 */
export default function WorkspacesPage() {
  const router = useRouter();
  const { data: session, isPending: sessionLoading } = useSession();

  useEffect(() => {
    if (!sessionLoading && !session) router.replace('/sign-in?next=/w');
  }, [session, sessionLoading, router]);

  const status = trpc.onboarding.status.useQuery(undefined, { enabled: Boolean(session) });

  // Exactly one workspace is not a choice — go straight there.
  useEffect(() => {
    const only = status.data?.workspaces;
    if (only?.length === 1 && only[0]) router.replace(`/w/${only[0].slug}`);
  }, [status.data, router]);

  if (sessionLoading || status.isLoading) {
    return (
      <Shell>
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-24 w-full" />
      </Shell>
    );
  }

  if (status.error) {
    return (
      <Shell>
        <LoadFailed
          error={status.error}
          onRetry={() => void status.refetch()}
          what="your workspaces"
        />
      </Shell>
    );
  }

  if (status.data?.needsWorkspace) {
    return (
      <Shell>
        <div className="flex flex-col gap-2">
          <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
            Create your workspace
          </h1>
          <p className="max-w-prose text-secondary leading-body">
            A workspace holds your team, your channels and your documents. It starts with #general,
            where everyone you invite will land.
          </p>
        </div>
        <CreateWorkspaceForm onCreated={(slug) => router.push(`/w/${slug}`)} />
      </Shell>
    );
  }

  return (
    <Shell>
      <h1 className="font-display font-semibold text-2xl text-primary tracking-tight">
        Your workspaces
      </h1>
      <ul className="flex flex-col gap-2">
        {status.data?.workspaces.map((workspace) => (
          <li key={workspace.id}>
            <Link
              href={`/w/${workspace.slug}`}
              className="flex items-center justify-between rounded-lg border border-border-subtle bg-surface px-4 py-3 transition-colors hover:bg-hover"
            >
              <span className="flex flex-col">
                <span className="font-medium text-primary">{workspace.name}</span>
                <span className="font-mono text-tertiary text-xs">/{workspace.slug}</span>
              </span>
              <span className="label-caps">{workspace.role}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-border-subtle border-b bg-surface px-4">
        <Wordmark />
        <ThemeToggle />
      </header>
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-16">{children}</div>
    </div>
  );
}
