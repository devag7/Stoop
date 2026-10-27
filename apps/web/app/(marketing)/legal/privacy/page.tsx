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
              We do not sell personal data, show ads, or use your content to train AI models.
              Nothing measures what you do inside a workspace.
            </p>
          ),
        },
        {
          heading: 'Visits to these public pages',
          body: (
            <>
              <p>
                <strong>Vercel Web Analytics</strong> counts visits to the public pages (home,
                pricing, the comparison, self-hosting, contact and these policies). It sets no
                cookies and keeps no personal data: we see page addresses, referring sites,
                countries and device types in aggregate.
              </p>
              <p>
                <strong>Google Analytics</strong> runs only if you choose Allow in the banner. It
                sets cookies to tell one visit from another, with Google's advertising features
                switched off. Choose No thanks, or change your answer any time from Cookie settings
                at the foot of the page, and it never loads.
              </p>
              <p>
                Neither runs inside Stoop itself, on the sign-in pages, or in the installed app, and
                both receive page addresses without anything after a question mark.
              </p>
            </>
          ),
        },
        {
          heading: 'Who processes data for us',
          body: (
            <p>
              Vercel (application hosting and visit counts), Supabase (database and sign-in),
              Cloudflare (realtime connections, file storage and DNS), Resend (email), Razorpay
              (payments) and, only with your consent, Google (Google Analytics). When your workspace
              adds an AI provider key, content you ask the assistant about is sent to that provider
              under its own terms.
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
              We use the cookies needed to keep you signed in, and the browser's local storage for
              preferences such as the theme, unsent drafts and your analytics answer. Google
              Analytics cookies are set only after you allow them on the public pages.
            </p>
          ),
        },
      ]}
    />
  );
}
