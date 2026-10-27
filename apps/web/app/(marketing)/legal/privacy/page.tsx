import { LegalPage } from '@/components/marketing/LegalPage';
import { CONTACT_EMAIL, OPERATOR } from '@/lib/marketing';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import type { Metadata } from 'next';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/legal/privacy');
}

export default async function PrivacyPage() {
  await requireCloud();
  return (
    <LegalPage
      path="/legal/privacy"
      intro={
        <p>
          This policy explains what the hosted Stoop service, run by {OPERATOR}, collects and why. A
          self-hosted install sends nothing to us.
        </p>
      }
      sections={[
        {
          heading: 'What we collect',
          body: (
            <>
              <p>
                <strong>Account details:</strong> your name, email address, profile picture if you
                add one, and a securely hashed password or a sign-in link.
              </p>
              <p>
                <strong>Workspace content:</strong> messages, files, documents, reactions and the
                other things your team creates. We hold these to run the service for you.
              </p>
              <p>
                <strong>Billing details:</strong> the plan, seat count and payment status of a
                workspace. Card and bank details are handled by Razorpay and never reach our
                servers.
              </p>
              <p>
                <strong>Technical data:</strong> server logs such as IP address, browser and errors,
                kept for security and debugging.
              </p>
            </>
          ),
        },
        {
          heading: 'What we do not do',
          body: (
            <p>
              We do not sell personal data, show ads, or use your content to train AI models. The
              product pages use no third-party tracking.
            </p>
          ),
        },
        {
          heading: 'Who processes data for us',
          body: (
            <p>
              Vercel (application hosting), Supabase (database and sign-in), Cloudflare (realtime
              connections, file storage and DNS), Resend (email) and Razorpay (payments). When your
              workspace adds an AI provider key, content you ask the assistant about is sent to that
              provider under its own terms.
            </p>
          ),
        },
        {
          heading: 'How long we keep it',
          body: (
            <p>
              Workspace content is kept until the workspace deletes it or closes. Deleted accounts
              and workspaces are removed from the live database, and from backups within 30 days.
              Billing records are kept as long as tax law requires.
            </p>
          ),
        },
        {
          heading: 'Your rights',
          body: (
            <p>
              You can see and correct your details in your profile, ask for a copy of your data, or
              ask us to delete it. Write to{' '}
              <a className="text-link hover:underline" href={`mailto:${CONTACT_EMAIL}`}>
                {CONTACT_EMAIL}
              </a>{' '}
              and we will answer within 30 days.
            </p>
          ),
        },
        {
          heading: 'Cookies',
          body: (
            <p>
              We use only the cookies needed to keep you signed in, and the browser's local storage
              for preferences such as the theme and unsent drafts.
            </p>
          ),
        },
      ]}
    />
  );
}
