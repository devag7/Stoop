import { Mark, Wordmark } from '@/components/shell/Mark';
import { ChatsCircle, Headphones, Sparkle } from '@phosphor-icons/react/dist/ssr';
import Link from 'next/link';
import { type ReactNode, Suspense } from 'react';

/**
 * The shell around sign-in and sign-up.
 *
 * Two halves on a wide screen: the form, and a brownstone panel saying in three
 * lines what the product is. On a phone the panel goes and the form gets the
 * whole width. The form side stays quiet — the job is to make one decision
 * obvious, not to sell the product to someone who is already signing in.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh bg-surface">
      <div className="flex flex-1 flex-col px-6 py-8 sm:px-10">
        <Link aria-label="Stoop home" className="self-start" href="/">
          <Wordmark />
        </Link>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-sm">
            {/*
              A boundary of its own for the page. On the live site the first
              render in the browser sometimes reached this part before its
              script had arrived, and with no boundary above it React threw
              the server's HTML away (#418, 1 load in 4 to 1 in 2, Dec 2).
              With one, React waits for this part alone.
            */}
            <Suspense fallback={null}>{children}</Suspense>
          </div>
        </div>
      </div>

      <aside className="relative hidden w-[46%] max-w-[640px] flex-col justify-between overflow-hidden bg-chrome p-12 text-on-chrome lg:flex">
        <Mark className="opacity-90" size={40} />
        <div className="flex flex-col gap-8">
          <p className="max-w-md font-brand font-bold text-5xl leading-[1.05] tracking-tighter">
            Where your team stops to talk.
          </p>
          <ul className="flex flex-col gap-4 text-md text-on-chrome-muted">
            <li className="flex items-center gap-3">
              <ChatsCircle aria-hidden="true" className="text-on-chrome" size={22} />
              Channels, threads and DMs, live for everyone
            </li>
            <li className="flex items-center gap-3">
              <Headphones aria-hidden="true" className="text-on-chrome" size={22} />
              Huddles with your voice and screen, one click away
            </li>
            <li className="flex items-center gap-3">
              <Sparkle aria-hidden="true" className="text-on-chrome" size={22} />
              An assistant that reads the room, and Claude over MCP
            </li>
          </ul>
        </div>
        <p className="text-on-chrome-faint text-sm">Open source. Free to host yourself.</p>
      </aside>
    </div>
  );
}
