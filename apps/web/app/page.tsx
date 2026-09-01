import { WorkspaceEntry } from '@/components/WorkspaceEntry';

/**
 * The landing surface.
 *
 * Sign-in is not wired into the web app yet (better-auth lands in
 * `packages/auth` during this phase), so there is nothing here that can know
 * which workspace this browser belongs to. Rather than guess or link somewhere
 * that does not exist, the page states what it is and offers the one route that
 * definitely works: open a workspace by slug.
 */
export default function HomePage() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-16">
      <div className="flex flex-col gap-3">
        <p className="label-caps">Self-hosted work platform</p>
        <h1 className="font-display text-3xl font-bold tracking-tighter text-primary">
          Tasks, chat and docs as one graph.
        </h1>
        <p className="max-w-prose text-md leading-body text-secondary">
          One object graph behind every surface, one procedure layer in front of it, and an
          assistant that calls those procedures instead of guessing. Everything runs on your own
          machine.
        </p>
      </div>

      <WorkspaceEntry />
    </div>
  );
}
