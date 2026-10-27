import { CaretDown } from '@phosphor-icons/react/dist/ssr';

export const FAQ: { q: string; a: string }[] = [
  {
    q: 'Is Stoop really open source?',
    a: 'Yes. The whole product is Apache-2.0: the app, the realtime server, the AI tools and the self-host installer. The hosted version at stoop.devshipit.com runs the same code.',
  },
  {
    q: 'Can I host it myself for free?',
    a: 'Yes, with every feature and no limits. One command installs it on any Linux server with Docker. You run it, you keep the data, and you pay nothing to us.',
  },
  {
    q: 'What does the AI assistant cost?',
    a: 'Nothing from us. You bring your own key from Anthropic, Google or any OpenAI-compatible provider, set a spending cap, and pay that provider directly. Claude can also reach your workspace over MCP.',
  },
  {
    q: 'How does paying work?',
    a: 'Per person, per month, through Razorpay. Pay in rupees or dollars, monthly or yearly with 20% off. Cancel any time and the workspace drops to Free at the end of the period. Nothing is deleted.',
  },
  {
    q: 'What happens to messages older than 90 days on Free?',
    a: 'They are kept, just hidden. Upgrade and the whole history is visible again, search included.',
  },
  {
    q: 'Can I move my team over from Slack?',
    a: 'Not yet. An importer is planned once there is demand for it; tell us if you need one.',
  },
];

export function Faq() {
  return (
    <div className="divide-y divide-border-default border-border-default border-y">
      {FAQ.map((item) => (
        <details className="group py-5" key={item.q}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-6 font-semibold text-md text-primary [&::-webkit-details-marker]:hidden">
            {item.q}
            <CaretDown
              aria-hidden="true"
              className="shrink-0 text-secondary transition-transform duration-fast group-open:rotate-180"
              size={18}
            />
          </summary>
          <p className="mt-3 max-w-2xl text-md text-secondary leading-body">{item.a}</p>
        </details>
      ))}
    </div>
  );
}
