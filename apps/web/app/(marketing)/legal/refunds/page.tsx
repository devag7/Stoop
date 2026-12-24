import { LegalPage } from '@/components/marketing/LegalPage';
import { CONTACT_EMAIL } from '@/lib/marketing';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import type { Metadata } from 'next';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/legal/refunds');
}

export default async function RefundsPage() {
  await requireCloud();
  return (
    <LegalPage
      path="/legal/refunds"
      intro={
        <p>
          How to cancel a paid Stoop plan, and when money is returned. Paid plans are not on sale
          yet: every workspace is on the Free plan and nothing is charged, so nothing on this page
          applies today. It describes how cancelling and refunds will work once paid plans are on
          sale.
        </p>
      }
      sections={[
        {
          heading: 'Cancelling',
          body: (
            <p>
              A workspace owner can cancel a paid plan at any time from the workspace's billing
              settings. The plan stays active until the end of the period already paid for, then the
              workspace moves to Free. No data is deleted.
            </p>
          ),
        },
        {
          heading: 'Refunds',
          body: (
            <>
              <p>
                If you are charged by mistake, charged twice, or cancel within 7 days of your first
                payment for a plan, write to{' '}
                <a className="text-link hover:underline" href={`mailto:${CONTACT_EMAIL}`}>
                  {CONTACT_EMAIL}
                </a>{' '}
                and we will refund that payment in full.
              </p>
              <p>
                Otherwise, payments for a period that has started are not refunded, and the plan
                runs to the end of that period.
              </p>
            </>
          ),
        },
        {
          heading: 'How refunds are paid',
          body: (
            <p>
              Refunds go back to the original payment method through Razorpay, usually within 5 to 7
              working days of approval, depending on your bank.
            </p>
          ),
        },
        {
          heading: 'Fewer people',
          body: (
            <p>
              Removing people from a workspace lowers the seat count from the next billing period.
            </p>
          ),
        },
      ]}
    />
  );
}
