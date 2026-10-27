import { requireCloud } from '@/lib/require-cloud';
import { Database, HardDrives, Lightning, Package } from '@phosphor-icons/react/dist/ssr';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Self-host',
  description: 'Run Stoop on your own server for free, with every feature and no limits.',
};

const INSTALL =
  'curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash';

export default async function SelfHostPage() {
  await requireCloud();
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-16 px-4 py-16 sm:px-6">
      <header className="flex flex-col gap-4">
        <h1 className="font-brand font-bold text-5xl text-primary tracking-tighter sm:text-6xl">
          Run Stoop yourself.
        </h1>
        <p className="max-w-2xl text-lg text-secondary leading-body">
          The same code as the hosted service, Apache-2.0 licensed, with every feature and no seat
          limits. You keep the server and the data; nothing is sent to us.
        </p>
      </header>

      <section className="flex flex-col gap-4">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">Install</h2>
        <p className="text-md text-secondary leading-body">
          On a Linux server with Docker, or a Mac for trying it out. The installer writes a
          configuration with fresh secrets, starts the containers and runs the database migrations.
        </p>
        <pre className="whitespace-pre-wrap break-all rounded-2xl bg-rail p-5 font-mono text-on-chrome text-sm leading-relaxed">
          <code>{INSTALL}</code>
        </pre>
      </section>

      <section className="flex flex-col gap-6">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">What runs</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Part icon={<Package size={22} />} title="The app">
            Web interface, API, realtime and documents in one process.
          </Part>
          <Part icon={<Database size={22} />} title="Postgres">
            Every message and document, with row-level security per workspace.
          </Part>
          <Part icon={<HardDrives size={22} />} title="File storage">
            S3-compatible storage for uploads, MinIO by default.
          </Part>
          <Part icon={<Lightning size={22} />} title="Valkey">
            Presence, typing indicators, huddle signalling and rate limits.
          </Part>
        </div>
        <p className="text-sm text-tertiary">
          A small team fits comfortably on a 2 GB server. Backups are a single command that writes
          the database and the files to one archive.
        </p>
      </section>
    </div>
  );
}

function Part({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-4 rounded-2xl border border-border-default bg-surface p-6">
      <span
        aria-hidden="true"
        className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent-subtle text-accent-subtle-text"
      >
        {icon}
      </span>
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold text-md text-primary">{title}</h3>
        <p className="text-secondary text-sm leading-body">{children}</p>
      </div>
    </div>
  );
}
