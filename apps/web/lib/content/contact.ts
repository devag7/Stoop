import { CONTACT_EMAIL } from '../marketing';

export const CONTACT_ANSWER = `Email ${CONTACT_EMAIL} about anything to do with Stoop: the product, a plan, a payment, your data or a security problem. A person reads every message and replies within two working days.`;

export const CONTACT_TOPICS: { title: string; body: string }[] = [
  {
    title: 'Product and support',
    body: 'Questions about how something works, a bug you have found, or a feature your team needs. Say which workspace and, for a bug, what you did and what happened.',
  },
  {
    title: 'Plans and payments',
    body: 'Changing plan, an invoice, a failed payment or a refund. Payments are handled by Razorpay; we never see your card details.',
  },
  {
    title: 'Your data',
    body: 'Seeing, exporting or deleting what we hold about you. The privacy policy explains what we collect and why.',
  },
  {
    title: 'Security',
    body: 'If you have found a vulnerability, email us before telling anyone else and we will work with you on a fix. Our security contact is also published at /.well-known/security.txt.',
  },
];
