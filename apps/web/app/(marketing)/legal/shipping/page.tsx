import { LegalPage } from '@/components/marketing/LegalPage';
import { CONTACT_EMAIL } from '@/lib/marketing';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import type { Metadata } from 'next';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/legal/shipping');
}

export default async function ShippingPage() {
  await requireCloud();
  return (
    <LegalPage
      path="/legal/shipping"
      intro={
        <p>
          Stoop is software used online. Nothing physical is shipped. Paid plans are not on sale
          yet, so every workspace is on the Free plan, which works as soon as you sign up.
        </p>
      }
      sections={[
        {
          heading: 'How the service is delivered',
          body: (
            <p>
              A paid plan takes effect on the workspace as soon as the payment is confirmed,
              normally within a minute. There is no shipping, and no shipping charge.
            </p>
          ),
        },
        {
          heading: 'If a plan does not activate',
          body: (
            <p>
              If you have paid and the workspace still shows the old plan after 30 minutes, write to{' '}
              <a className="text-link hover:underline" href={`mailto:${CONTACT_EMAIL}`}>
                {CONTACT_EMAIL}
              </a>{' '}
              with the workspace name and the Razorpay payment ID, and we will fix it.
            </p>
          ),
        },
      ]}
    />
  );
}
