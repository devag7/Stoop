'use client';

import type { HuddleState } from '@/components/huddle/useHuddle';
import { useSpeaking } from '@/components/huddle/useSpeaking';
import { Avatar, initials } from '@/components/ui/Avatar';
import type { HuddleParticipantFrame } from '@/lib/realtime/client';
import { Microphone, MicrophoneSlash, Minus, Monitor } from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * On a phone the dock sits at the top, under the channel header. In the
 * bottom-left corner it covered the attach, emoji and @ buttons and most of
 * the message box on a 390px screen (found Dec 3).
 */
const ON_A_PHONE = 'max-md:top-[calc(6rem+env(safe-area-inset-top))] max-md:bottom-auto';

/**
 * A huddle, as a window over the corner of the page.
 *
 * It used to be a strip under the channel header, on the reasoning that a call
 * belongs to the conversation it is in. That is true of *where the call lives*
 * and wrong about where its controls go: the strip pushed the whole timeline
 * down whenever somebody joined, its tiles had nowhere to grow, and a shared
 * screen squeezed into a row of the conversation is a shared screen nobody can
 * read.
 *
 * So: a floating panel, bottom-left, over the conversation and never in its
 * flow. It can be collapsed to a single pill while the call continues, and a
 * shared screen can be opened to the full window — which is the state people
 * actually want while somebody is walking through a design.
 */

export interface HuddleDockProps {
  huddle: HuddleState;
  /** userId → display name, from the member list. Ids are not a name. */
  names: Map<string, string>;
  meId: string | undefined;
  /** What the call is attached to, for the window's title. */
  channelName: string;
  /** False while the workspace is still resolving. */
  ready: boolean;
}

export function HuddleDock({ huddle, names, meId, channelName, ready }: HuddleDockProps) {
  const { roster, peers, joined, joining, muted, sharing, error } = huddle;
  const [collapsed, setCollapsed] = useState(false);
  // On a phone, a huddle you have not joined starts as the small pill: the
  // full card would cover the top of the conversation for a call you may
  // never join.
  // biome-ignore lint/correctness/useExhaustiveDependencies: decided once, when the dock first appears.
  useEffect(() => {
    if (!joined && window.matchMedia('(max-width: 767.98px)').matches) setCollapsed(true);
  }, []);
  const [theatre, setTheatre] = useState(false);

  // People, not connections: one person in two tabs is one tile.
  const people = useMemo(() => collapse(roster), [roster]);
  const speakingLocal = useSpeaking(joined && !muted ? huddle.localStream : null);

  // Somebody else's screen if there is one, otherwise this tab's own — the
  // person sharing should see what they are showing, which is how you notice
  // you have shared the wrong window.
  const remoteScreen = peers.find((peer) => peer.sharing && peer.stream);
  const screen = remoteScreen?.stream ?? (sharing ? huddle.localScreen : null);
  const screenOwner = remoteScreen
    ? (names.get(remoteScreen.userId) ?? initials(remoteScreen.userId))
    : 'You';

  // The call ended while its screen was open, or nobody is sharing any more.
  useEffect(() => {
    if (!screen && theatre) setTheatre(false);
  }, [screen, theatre]);

  // Full screen is a modal: Escape leaves it, focus starts on "Exit full
  // screen" and returns to what opened it.
  const exitTheatre = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!theatre) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    exitTheatre.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTheatre(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [theatre]);

  if (people.length === 0 && !joined) {
    return error ? (
      <output
        className={cn(
          'fixed bottom-4 left-4 z-40 rounded-lg bg-danger-solid px-3 py-2 text-on-accent text-xs shadow-lg',
          ON_A_PHONE,
          'max-md:inset-x-3',
        )}
      >
        {error}
      </output>
    ) : null;
  }

  if (collapsed) {
    return (
      <section
        aria-label="Huddle"
        className={cn(
          'fixed bottom-4 left-4 z-40 flex items-center gap-2 rounded-full border border-border-subtle bg-surface-raised py-1.5 pr-2 pl-3 shadow-lg',
          ON_A_PHONE,
          'max-md:right-3 max-md:left-auto',
        )}
      >
        <LiveDot />
        <span className="font-bold text-primary text-xs">{people.length} in a huddle</span>
        <button
          className="rounded-full px-2 py-1 font-bold text-[11px] text-secondary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
          onClick={() => setCollapsed(false)}
          type="button"
        >
          Open
        </button>
        {joined ? (
          <button
            className="rounded-full bg-danger-solid px-2.5 py-1 font-bold text-[11px] text-on-accent transition-opacity duration-fast ease-out hover:opacity-90"
            onClick={huddle.leave}
            type="button"
          >
            Leave
          </button>
        ) : null}
      </section>
    );
  }

  return (
    <>
      {theatre && screen ? (
        <div
          aria-label={`${screenOwner}'s screen`}
          aria-modal="true"
          className="fixed inset-0 z-[60] flex flex-col bg-black/95 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
          // biome-ignore lint/a11y/useSemanticElements: full-screen and themed black; Escape and focus are handled above.
          role="dialog"
        >
          <div className="flex shrink-0 items-center gap-3 px-4 py-3">
            <LiveDot />
            <span className="font-bold text-sm text-white">{screenOwner} is sharing</span>
            <span className="flex-1" />
            <button
              className="flex h-8 items-center rounded-md border border-white/25 px-3 font-bold text-white text-xs transition-colors duration-fast ease-out hover:bg-white/10"
              onClick={() => setTheatre(false)}
              ref={exitTheatre}
              type="button"
            >
              Exit full screen
            </button>
          </div>
          <div className="min-h-0 flex-1 px-4 pb-4">
            <Screen className="h-full w-full object-contain" stream={screen} />
          </div>
        </div>
      ) : null}

      <section
        aria-label="Huddle"
        className={cn(
          'fixed bottom-4 left-4 z-40 flex w-[320px] flex-col overflow-hidden rounded-xl',
          'border border-border-subtle bg-surface-raised shadow-xl',
          ON_A_PHONE,
          'max-md:inset-x-3 max-md:w-auto',
        )}
      >
        <header className="flex items-center gap-2 border-border-subtle border-b px-3 py-2">
          <LiveDot />
          <span className="min-w-0 flex-1 truncate font-black text-primary text-xs">
            Huddle · {channelName}
          </span>
          {joined ? <Elapsed /> : null}
          <button
            aria-label="Collapse the huddle"
            className="flex size-6 items-center justify-center rounded-md text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary"
            onClick={() => setCollapsed(true)}
            title="Collapse"
            type="button"
          >
            <Minus aria-hidden="true" size={14} weight="bold" />
          </button>
        </header>

        {screen ? (
          <div className="relative bg-black">
            <Screen className="max-h-44 w-full object-contain" stream={screen} />
            <div className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/70 to-transparent px-2 py-1.5">
              <span className="truncate font-bold text-[11px] text-white">
                {screenOwner === 'You' ? 'You are sharing' : `${screenOwner} is sharing`}
              </span>
              <span className="flex-1" />
              <button
                className="rounded-md border border-white/30 px-2 py-0.5 font-bold text-[11px] text-white transition-colors duration-fast ease-out hover:bg-white/15"
                onClick={() => setTheatre(true)}
                type="button"
              >
                Full screen
              </button>
            </div>
          </div>
        ) : null}

        <ul className="flex flex-wrap gap-1.5 p-3">
          {people.map((person) => {
            const peer = peers.find((candidate) => candidate.userId === person.userId);
            const isMe = person.userId === meId;
            return (
              <li key={person.userId}>
                <Tile
                  connecting={Boolean(peer) && peer?.connection !== 'connected'}
                  muted={person.muted}
                  name={isMe ? 'You' : (names.get(person.userId) ?? initials(person.userId))}
                  sharing={person.sharing}
                  speaking={isMe ? speakingLocal : Boolean(peer?.stream)}
                  stream={peer?.stream ?? null}
                />
              </li>
            );
          })}
        </ul>

        {error ? (
          <output className="block px-3 pb-2 text-danger text-[11px]">{error}</output>
        ) : null}

        <div className="flex items-center gap-1.5 border-border-subtle border-t bg-surface px-3 py-2">
          {joined ? (
            <>
              <Control
                active={muted}
                danger={muted}
                label={muted ? 'Unmute' : 'Mute'}
                onClick={huddle.toggleMute}
              >
                {muted ? <MicOffIcon /> : <MicIcon />}
              </Control>
              <Control
                active={sharing}
                label={sharing ? 'Stop sharing' : 'Share screen'}
                onClick={() => void huddle.toggleShare()}
              >
                <ScreenIcon />
              </Control>
              <span className="flex-1" />
              <button
                className="rounded-md bg-danger-solid px-3 py-1.5 font-bold text-[11px] text-on-accent transition-opacity duration-fast ease-out hover:opacity-90"
                onClick={huddle.leave}
                type="button"
              >
                Leave
              </button>
            </>
          ) : (
            <>
              <span className="flex-1 text-[11px] text-secondary">
                {people.length === 1 ? 'One person is' : `${people.length} people are`} in this
                huddle
              </span>
              <button
                className="rounded-md bg-accent px-3 py-1.5 font-bold text-[11px] text-on-accent transition-opacity duration-fast ease-out hover:opacity-90 disabled:opacity-60"
                disabled={joining || !ready}
                onClick={() => void huddle.join()}
                type="button"
              >
                {joining ? 'Joining…' : 'Join'}
              </button>
            </>
          )}
        </div>
      </section>
    </>
  );
}

/* -------------------------------------------------------------------------- */

function LiveDot() {
  return (
    <span aria-hidden="true" className="flex size-2 shrink-0">
      <span className="size-2 animate-pulse rounded-full bg-success" />
    </span>
  );
}

/** How long this tab has been in the call. */
function Elapsed() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);

  const minutes = Math.floor(seconds / 60);
  return (
    <span className="font-mono text-[11px] text-tertiary tabular-nums">
      {minutes}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

function Tile({
  name,
  muted,
  sharing,
  speaking,
  connecting,
  stream,
}: {
  name: string;
  muted: boolean;
  sharing: boolean;
  speaking: boolean;
  connecting: boolean;
  stream: MediaStream | null;
}) {
  return (
    <span
      className={cn(
        'flex items-center gap-1.5 rounded-full border py-0.5 pr-2 pl-0.5 text-[11px] transition-colors duration-fast ease-out',
        speaking && !muted
          ? 'border-accent bg-accent-subtle text-primary'
          : 'border-border-subtle bg-surface text-secondary',
      )}
      title={connecting ? `${name} — connecting` : name}
    >
      <Avatar className={cn('rounded-full', connecting && 'animate-pulse')} name={name} size="xs" />
      <span className="max-w-24 truncate font-bold">{name}</span>
      {muted ? (
        <span className="text-tertiary">
          <MicOffIcon />
          <span className="sr-only">, muted</span>
        </span>
      ) : null}
      {sharing ? (
        <span className="text-accent">
          <ScreenIcon />
          <span className="sr-only">, sharing their screen</span>
        </span>
      ) : null}
      {stream ? <Audio peer={name} stream={stream} /> : null}
    </span>
  );
}

/**
 * A peer's audio.
 *
 * `srcObject` cannot be expressed in JSX — it takes a `MediaStream`, not a URL —
 * so the element is rendered empty and the stream attached in an effect. It is
 * hidden rather than absent because an `<audio>` that is not in the document
 * does not reliably play in every browser.
 */
function Audio({ stream, peer }: { stream: MediaStream; peer: string }) {
  const ref = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.srcObject = stream;
    // Autoplay policy blocks this until the page has been interacted with.
    // Joining a huddle is a click, so by the time there is a stream to play
    // there has been one — but a rejected promise here must not be unhandled.
    void element.play().catch(() => undefined);
    return () => {
      element.srcObject = null;
    };
  }, [stream]);

  // `data-peer` is how the end-to-end test finds a specific participant's
  // audio: the element only exists once `ontrack` has fired, so its presence is
  // proof that media arrived rather than that a connection was attempted.
  //
  // biome-ignore lint/a11y/useMediaCaption: live peer audio has no track to caption.
  return <audio autoPlay className="hidden" data-peer={peer} ref={ref} />;
}

/** A live video stream, attached through a ref for the same reason as audio. */
function Screen({ stream, className }: { stream: MediaStream; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.srcObject = stream;
    void element.play().catch(() => undefined);
    return () => {
      element.srcObject = null;
    };
  }, [stream]);

  // Muted, and deliberately: the audio of the call already arrives on the peer
  // connections above. Playing it again from the video element is an echo.
  return <video className={className} muted playsInline ref={ref} />;
}

function Control({
  children,
  label,
  active,
  danger,
  onClick,
}: {
  children: React.ReactNode;
  label: string;
  active?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      className={cn(
        'flex size-8 items-center justify-center rounded-md border transition-colors duration-fast ease-out',
        active
          ? danger
            ? 'border-danger-solid bg-danger-solid text-on-accent'
            : 'border-accent bg-accent text-on-accent'
          : 'border-border-subtle bg-surface text-secondary hover:text-primary',
      )}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}

/** One row per person, however many tabs they have open. */
function collapse(roster: HuddleParticipantFrame[]): HuddleParticipantFrame[] {
  const byUser = new Map<string, HuddleParticipantFrame>();
  for (const participant of roster) {
    const existing = byUser.get(participant.userId);
    if (!existing) {
      byUser.set(participant.userId, participant);
      continue;
    }
    // Unmuted anywhere is unmuted: the tab that is talking is the one that
    // matters, and showing someone as muted while they are audible is worse
    // than the reverse.
    byUser.set(participant.userId, {
      ...existing,
      muted: existing.muted && participant.muted,
      sharing: existing.sharing || participant.sharing,
    });
  }
  return [...byUser.values()];
}

/* -------------------------------------------------------------------------- */
/*  Icons                                                                      */
/* -------------------------------------------------------------------------- */

function MicIcon() {
  return <Microphone aria-hidden="true" size={15} />;
}

function MicOffIcon() {
  return <MicrophoneSlash aria-hidden="true" size={15} />;
}

function ScreenIcon() {
  return <Monitor aria-hidden="true" size={15} />;
}
