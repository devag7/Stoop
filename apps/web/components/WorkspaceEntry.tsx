'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';

/**
 * The only route the app exposes today is the project view, so the landing page
 * takes you straight there. Once workspace and project pickers exist this is
 * replaced by a real navigation tree; until then it is a working door rather
 * than a link to a page that does not exist.
 */
export function WorkspaceEntry() {
  const router = useRouter();
  const slugId = useId();
  const projectId = useId();
  const [slug, setSlug] = useState('');
  const [project, setProject] = useState('');

  const ready = slug.trim().length > 0 && project.trim().length > 0;

  return (
    <form
      className="flex flex-col gap-4 rounded-xl border border-border-subtle bg-surface p-5 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        router.push(
          `/w/${encodeURIComponent(slug.trim())}/p/${encodeURIComponent(project.trim())}`,
        );
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={slugId} className="text-sm font-medium text-primary">
          Workspace
        </label>
        <input
          id={slugId}
          name="workspace"
          value={slug}
          autoComplete="off"
          spellCheck={false}
          placeholder="acme"
          onChange={(event) => setSlug(event.target.value)}
          className="h-9 rounded-md border border-border-default bg-surface px-2.5 text-sm text-primary"
        />
        <p className="text-xs text-tertiary">The workspace slug, as it appears in the URL.</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={projectId} className="text-sm font-medium text-primary">
          Project
        </label>
        <input
          id={projectId}
          name="project"
          value={project}
          autoComplete="off"
          spellCheck={false}
          placeholder="00000000-0000-0000-0000-000000000000"
          onChange={(event) => setProject(event.target.value)}
          className="h-9 rounded-md border border-border-default bg-surface px-2.5 font-mono text-sm text-primary"
        />
        <p className="text-xs text-tertiary">The project id.</p>
      </div>

      <button
        type="submit"
        disabled={!ready}
        className="h-9 self-start rounded-md bg-accent px-3.5 text-sm font-medium text-on-accent transition-colors duration-150 ease-out hover:bg-accent-hover disabled:bg-muted disabled:text-disabled"
      >
        Open project
      </button>
    </form>
  );
}
