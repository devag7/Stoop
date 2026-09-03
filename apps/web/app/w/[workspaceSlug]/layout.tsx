import { AppShell } from '@/components/shell/AppShell';
import type { ReactNode } from 'react';

/**
 * Everything inside a workspace renders in the shell.
 *
 * Scoped to this segment rather than done in the root layout, because the
 * sign-in screens and the workspace picker have no workspace to build a
 * sidebar from — a shell there would be a frame around nothing.
 */
export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  return <AppShell slug={workspaceSlug}>{children}</AppShell>;
}
