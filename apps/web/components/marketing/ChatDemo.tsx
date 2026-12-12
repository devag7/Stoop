'use client';

import { Avatar } from '@/components/ui/Avatar';
import type { DEMO } from '@/lib/content/home';
import { ArrowClockwise, Hash, PaperPlaneRight } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

type Message = (typeof DEMO.messages)[number];

interface Frame {
  /** How many messages are on screen. */
  shown: number;
  /** Who is typing, shown under the conversation. */
  typing: string | null;
  /** What is in the composer, typed a letter at a time. */
  draft: string;
  /** How many of the messages carry their reaction yet. */
  reacted: number;
}

const TYPING_DOTS = [0, 150, 300] as const;

/**
 * The home page's conversation, played once as it scrolls into view.
 *
 * The server sends the finished conversation, so crawlers, readers without
 * JavaScript and anyone with reduced motion see it all, still. In a browser
 * that allows motion, a demo still below the fold is emptied after hydration
 * and plays when it is first seen: someone types, the message arrives, a
 * reaction answers it, and the last message is typed into the composer and
 * sent. It never loops; "Play again" replays it on request. Every message keeps
 * its space while hidden, so nothing on the page moves as it plays.
 */
export function ChatDemo({
  channel,
  messages,
}: {
  channel: string;
  messages: readonly Message[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const finished: Frame = {
    shown: messages.length,
    typing: null,
    draft: '',
    reacted: messages.length,
  };
  const [frame, setFrame] = useState<Frame>(finished);
  const [played, setPlayed] = useState(false);
  const [playing, setPlaying] = useState(false);
  // Kept while the typing line fades out, so the name goes with its dots.
  const lastTyper = useRef<string | null>(null);
  if (frame.typing) lastTyper.current = frame.typing;

  const stop = useCallback(() => {
    for (const timer of timers.current) window.clearTimeout(timer);
    timers.current = [];
  }, []);

  const play = useCallback(() => {
    stop();
    setPlayed(true);
    setPlaying(true);
    setFrame({ shown: 0, typing: null, draft: '', reacted: 0 });
    let at = 500;
    const later = (wait: number, change: (current: Frame) => Frame) => {
      at += wait;
      timers.current.push(window.setTimeout(() => setFrame(change), at));
    };
    messages.forEach((message, index) => {
      if ('typed' in message && message.typed) {
        for (let length = 1; length <= message.text.length; length += 1) {
          later(length === 1 ? 300 : 32, (current) => ({
            ...current,
            draft: message.text.slice(0, length),
          }));
        }
        later(380, (current) => ({ ...current, draft: '', shown: index + 1 }));
      } else {
        later(200, (current) => ({ ...current, typing: message.who }));
        later(1100, (current) => ({ ...current, typing: null, shown: index + 1 }));
      }
      if ('reaction' in message && message.reaction) {
        later(650, (current) => ({ ...current, reacted: index + 1 }));
      } else {
        later(0, (current) => ({ ...current, reacted: index + 1 }));
      }
      later(450, (current) => current);
    });
    timers.current.push(window.setTimeout(() => setPlaying(false), at));
  }, [messages, stop]);

  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Already on screen when the page loaded: leave it finished, with the
    // button to play it, rather than blank something being read.
    if (element.getBoundingClientRect().top < window.innerHeight) {
      setPlayed(true);
      return;
    }
    setFrame({ shown: 0, typing: null, draft: '', reacted: 0 });
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          play();
        }
      },
      { threshold: 0.45 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [play, stop]);

  return (
    <div className="flex flex-col gap-3" ref={box}>
      <figure className="overflow-hidden rounded-2xl border border-border-default bg-surface shadow-lg">
        <figcaption className="flex h-13 items-center gap-1.5 border-border-subtle border-b px-5 font-bold text-lg text-primary">
          <Hash aria-hidden="true" className="text-secondary" size={18} weight="bold" />
          {channel}
        </figcaption>
        <ol aria-busy={playing} className="flex flex-col gap-4 px-5 pt-5 pb-2">
          {messages.map((message, index) => {
            const visible = index < frame.shown;
            const reaction =
              'reaction' in message && message.reaction && index < frame.reacted
                ? message.reaction
                : null;
            return (
              <li
                aria-hidden={visible ? undefined : true}
                className={cn(
                  'flex gap-2',
                  !visible && 'invisible',
                  visible &&
                    played &&
                    ('typed' in message && message.typed ? 'animate-settle' : 'animate-arrive'),
                )}
                key={message.who}
              >
                <Avatar name={message.who} size="lg" />
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline gap-2">
                    <span className="font-bold text-message text-primary">{message.who}</span>
                    <span className="text-tertiary text-xs">{message.at}</span>
                  </p>
                  <p className="text-message text-primary leading-message">{message.text}</p>
                  {'reaction' in message && message.reaction ? (
                    <span
                      className={cn(
                        'mt-1 inline-flex h-6 items-center gap-1 rounded-full border px-2',
                        'border-border-subtle bg-sunken font-semibold text-secondary text-xs tabular-nums',
                        reaction ? played && 'animate-pop-in' : 'invisible',
                      )}
                    >
                      <span aria-hidden="true" className="text-base leading-none">
                        {message.reaction.glyph}
                      </span>
                      <span className="sr-only">{message.reaction.name},</span>
                      {message.reaction.count}
                      <span className="sr-only">
                        {message.reaction.count === 1 ? ' reaction' : ' reactions'}
                      </span>
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
        <p
          aria-hidden="true"
          className={cn(
            'flex h-6 items-center gap-1.5 px-5 font-medium text-secondary text-xs',
            'transition-opacity duration-fast ease-out',
            frame.typing ? 'opacity-100' : 'opacity-0',
          )}
        >
          <span className="flex items-center gap-0.5">
            {TYPING_DOTS.map((delay) => (
              <span
                className={cn('size-1 rounded-full bg-current', frame.typing && 'animate-typing')}
                key={delay}
                style={{ animationDelay: `${delay}ms` }}
              />
            ))}
          </span>
          {lastTyper.current ? `${lastTyper.current} is typing…` : ' '}
        </p>
        {/* Decoration: a picture of the composer, not a field to type in. */}
        <div aria-hidden="true" className="px-4 pb-4">
          <div className="flex h-11 items-center gap-2 rounded-xl border border-border-default bg-surface pr-1.5 pl-3.5">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-message',
                frame.draft ? 'text-primary' : 'text-tertiary',
              )}
            >
              {frame.draft || `Message #${channel}`}
            </span>
            <span
              className={cn(
                'flex size-8 items-center justify-center rounded-md transition-colors duration-fast ease-out',
                frame.draft ? 'bg-accent text-on-accent' : 'text-tertiary',
              )}
            >
              <PaperPlaneRight size={16} weight="fill" />
            </span>
          </div>
        </div>
      </figure>
      <div className="flex h-9 justify-end">
        {played && !playing ? (
          <button
            className="inline-flex animate-fade items-center gap-1.5 rounded-lg px-3 font-semibold text-secondary text-sm transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
            onClick={play}
            type="button"
          >
            <ArrowClockwise aria-hidden="true" size={16} weight="bold" />
            Play again
          </button>
        ) : null}
      </div>
    </div>
  );
}
