import { LegalPage } from '@/components/marketing/LegalPage';
import { CONTACT_EMAIL, OPERATOR } from '@/lib/marketing';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import type { Metadata } from 'next';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/legal/terms');
}

export default async function TermsPage() {
  await requireCloud();
  return (
    <LegalPage
      path="/legal/terms"
      intro={
        <p>
          These terms cover the hosted Stoop service at stoop.devshipit.com, run by {OPERATOR}. By
          creating an account or a workspace you agree to them. The self-hosted edition is covered
          by its open-source licence (Apache-2.0), not by these terms.
        </p>
      }
      sections={[
        {
          heading: 'The service',
          body: (
            <p>
              Stoop is team chat: channels, direct messages, threads, huddles, documents, workflows
              and an AI assistant. We may change or improve features over time. If we remove
              something a paid plan relies on, we will tell workspace owners before it happens.
            </p>
          ),
        },
        {
          heading: 'Accounts and workspaces',
          body: (
            <p>
              You are responsible for your account and for keeping your password safe. The person
              who creates a workspace is its owner and decides who is invited, which plan it is on,
              and what happens to its data. Owners and admins can remove members.
            </p>
          ),
        },
        {
          heading: 'Your content',
          body: (
            <p>
              Messages, files and documents belong to you and your workspace. We store and process
              them only to run the service for you. We do not sell your content and do not use it to
              train AI models. The AI assistant uses an AI provider key that your workspace
              supplies, and sends content to that provider only when someone in your workspace asks
              it to.
            </p>
          ),
        },
        {
          heading: 'Acceptable use',
          body: (
            <p>
              Do not use Stoop to break the law, to send spam, to share material you have no right
              to share, or to attack or overload the service or other people. We may suspend a
              workspace that does, and will tell its owner why.
            </p>
          ),
        },
        {
          heading: 'Plans and payment',
          body: (
            <p>
              Paid plans are charged per person per month, monthly or yearly, through Razorpay, at
              the prices shown on the pricing page when you subscribe. Taxes are added where the law
              requires them. If a payment fails, the workspace has a grace period before it moves to
              the Free plan. Moving to Free never deletes data; older history is hidden until the
              workspace upgrades again. Cancellation and refunds are covered in the cancellation and
              refund policy.
            </p>
          ),
        },
        {
          heading: 'Availability',
          body: (
            <p>
              We work to keep Stoop available and your data safe, and we keep backups. The service
              is provided as is, without a guarantee of uninterrupted availability. To the extent
              the law allows, our liability for any claim is limited to the amount the workspace
              paid us in the three months before it.
            </p>
          ),
        },
        {
          heading: 'Leaving',
          body: (
            <p>
              You can delete your account or workspace at any time. Workspace owners on Business can
              export their data. Because Stoop is open source, you can also move to running it
              yourself.
            </p>
          ),
        },
        {
          heading: 'Changes and contact',
          body: (
            <p>
              If these terms change in a way that matters, we will tell workspace owners by email
              before the change takes effect. These terms are governed by the laws of India.
              Questions:{' '}
              <a className="text-link hover:underline" href={`mailto:${CONTACT_EMAIL}`}>
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          ),
        },
      ]}
    />
  );
}
