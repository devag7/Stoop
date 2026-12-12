import type { Faq } from './types';

export const INSTALL_COMMAND =
  'curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash';

export const SELF_HOST_ANSWER =
  'Stoop is a self-hosted Slack alternative you can run for free. The self-hosted edition is the same Apache-2.0 code as the hosted service, with every feature and no seat limits. One command installs it on a Linux server with Docker, and your messages and files never leave your server.';

export const INSTALL_STEPS: string[] = [
  'Take a Linux server with Docker installed (Ubuntu and Debian are tested), or a Mac for trying it out.',
  'Run the install command. It writes a configuration with fresh secrets, starts the containers and runs the database migrations.',
  'Open the address it prints, create the first account, and invite your team.',
  'Put it behind HTTPS before you use huddles: browsers only allow the microphone and camera on a secure page.',
];

export const PARTS: { title: string; body: string }[] = [
  { title: 'The app', body: 'Web interface, API, realtime and documents in one process.' },
  {
    title: 'Postgres',
    body: 'Every message and document, with row-level security per workspace.',
  },
  { title: 'File storage', body: 'S3-compatible storage for uploads, MinIO by default.' },
  {
    title: 'Sign-in',
    body: 'Accounts, passwords and email links, on the open-source Supabase Auth server.',
  },
];

export const SELF_HOST_PASSAGE =
  'The four containers are the whole system (a fifth, Valkey, is optional and only needed to run more than one copy of the app): there is no licence server, no telemetry and no call home, so an install keeps working if Stoop the company disappears. Updating means pulling a new image; the database migrations run by themselves when it starts. A small team fits comfortably on a server with 2 GB of memory; the stack idles at around 420 MB. Backups are one command that writes the database and the uploaded files into a single archive, and restoring is another. Huddles connect browsers to each other directly, so voice and shared screens never pass through the server; on strict office networks you may need to add a TURN server for calls to connect.';

export const SELF_HOST_FAQ: Faq[] = [
  {
    q: 'Is the self-hosted edition missing any features?',
    a: 'No. It is the same code as the hosted service with every plan limit switched off: unlimited history, six-person huddles, and unlimited storage, workflows and docs.',
  },
  {
    q: 'What does it cost to run?',
    a: 'Nothing to us. You pay only for the server. A small team fits on a 2 GB machine.',
  },
  {
    q: 'Does a self-hosted install send anything to Stoop?',
    a: 'No. There is no telemetry, no licence check and no call home. The AI assistant talks only to the provider whose key you add.',
  },
];
