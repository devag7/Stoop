'use client';

import { Avatar, initials } from '@/components/Avatar';
import type { HuddleParticipantFrame } from '@/lib/realtime/client';
import { cn } from '@sprintwire/ui';
import { useEffect, useMemo, useRef } from 'react';

import type { HuddleState } from '@/components/huddle/useHuddle';
import { useSpeaking } from '@/components/huddle/useSpeaking';

/**
 * A huddle, in the channel it belongs to.
 *
 * Deliberately a strip under the header rather than a window. A call that
 * covers the conversation makes people leave it to read what someone just
 * pasted, and the whole point of a huddle attached to a channel is that both
 * are in front of you at once.
 *
 * Three states, and they are the shape of the component:
 *
 *  1. **Nothing happening.** One headphones button in the channel header, and
 *     no strip at all. A permanent "Start a huddle" bar spends a whole row of
 *     the conversation on something nobody has done yet — and stacked under a
 *     bookmark bar it turns the top of every channel into a pile of thin
 *     strips.
 *  2. **A call is running and you are not in it.** A strip saying who is in it,
 *     with a Join button. This is how a huddle gets its second person.
 *  3. **You are in it.** Tiles, and the controls.
 */

/**
 * The header control that starts one.
 *
 * Takes the state rather than calling `useHuddle` itself, and that is
 * load-bearing: two calls to the hook are two independent copies of the same
 * call — two microphones, two meshes, and an error raised in one of them
 * invisible in the other. The first version of this did exactly that, and the
 * symptom was a Start button that silently did nothing while the failure sat
 * in a copy of the state nothing rendered.
 *
 * It lives in the header while the panel lives under it, so they cannot be one
 * component; sharing one hook's result is what keeps them one feature.
 */
export function HuddleButton({
  huddle,
  disabled,
}: {
  huddle: HuddleState;
  disabled?: boolean;
}) {
  if (huddle.roster.length > 0 || huddle.joined) return null;

  return (
    <button
      aria-label="Start a huddle"
      className={cn(
        'flex size-7 items-center justify-center rounded-md text-tertiary',
        'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
        'disabled:opacity-50',
      )}
      disabled={huddle.joining || disabled}
      onClick={() => void huddle.join()}
      title={huddle.error ?? 'Start a huddle'}
      type="button"
    >
      <HeadphonesIcon />
    </button>
  );
}

export interface HuddlePanelProps {
  /** The one `useHuddle` for this channel, shared with the header button. */
  huddle: HuddleState;
  /** userId → display name, from the member list. Ids are not a name. */
  names: Map<string, string>;
  meId: string | undefined;
  /** False while the workspace is still resolving. */
  ready: boolean;
}

export function HuddlePanel({ huddle, names, meId, ready }: HuddlePanelProps) {
  const { roster, peers, joined, joining, muted, sharing, error } = huddle;

  // People, not connections: one person in two tabs is one tile.
  const people = useMemo(() => collapse(roster), [roster]);
  const speakingLocal = useSpeaking(joined && !muted ? huddle.localStream : null);

  const screen = peers.find((peer) => peer.sharing && peer.stream);

  // Nothing to show until there is a call. The header's own button is what
  // starts one — see `HuddleButton` below.
  if (people.length === 0 && !joined) {
    return error ? (
      <output className="block border-border-subtle border-b px-4 py-1.5 text-danger text-2xs">
        {error}
      </output>
    ) : null;
  }

  return (
    <section
      aria-label="Huddle"
      className={cn(
        'border-border-subtle border-b',
        // The one place in the product with the brand blue as a surface: a live
        // call is the only state that should pull the eye away from the text
        // under it, and it should stop doing so the moment it ends.
        joined ? 'bg-accent-subtle' : 'bg-subtle',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
        <span className="flex items-center gap-1.5 font-medium text-2xs text-secondary uppercase tracking-caps">
          <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-success" />
          Huddle
        </span>

        <ul className="flex flex-wrap items-center gap-1.5">
          {people.map((person) => {
            const peer = peers.find((candidate) => candidate.userId === person.userId);
            const isMe = person.userId === meId;
            return (
              <li key={person.userId}>
                <Tile
                  connecting={Boolean(peer) && peer?.connection !== 'connected'}
                  muted={person.muted}
                  name={names.get(person.userId) ?? initials(person.userId)}
                  speaking={isMe ? speakingLocal : Boolean(peer?.stream)}
                  stream={peer?.stream ?? null}
                  sharing={person.sharing}
                />
              </li>
            );
          })}
        </ul>

        <span className="flex-1" />

        {joined ? (
          <div className="flex items-center gap-1.5">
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
            <button
              className="rounded-md bg-danger px-2.5 py-1 font-medium text-2xs text-on-accent transition-opacity duration-fast ease-out hover:opacity-90"
              onClick={huddle.leave}
              type="button"
            >
              Leave
            </button>
          </div>
        ) : (
          <button
            className="rounded-md bg-accent px-2.5 py-1 font-medium text-2xs text-on-accent transition-opacity duration-fast ease-out hover:opacity-90 disabled:opacity-60"
            disabled={joining || !ready}
            onClick={() => void huddle.join()}
            type="button"
          >
            {joining ? 'Joining…' : 'Join'}
          </button>
        )}
      </div>

      {error ? <output className="block px-4 pb-2 text-danger text-2xs">{error}</output> : null}

      {screen?.stream ? (
        <div className="px-4 pb-3">
          <ScreenShare
            name={names.get(screen.userId) ?? initials(screen.userId)}
            stream={screen.stream}
          />
        </div>
      ) : null}
    </section>
  );
}

/* -------------------------------------------------------------------------- */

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
        'flex items-center gap-1.5 rounded-full border py-0.5 pr-2 pl-0.5 text-2xs transition-colors duration-fast ease-out',
        speaking && !muted
          ? 'border-accent bg-surface text-primary'
          : 'border-transparent bg-surface/70 text-secondary',
      )}
      title={connecting ? `${name} — connecting` : name}
    >
      <Avatar className={cn('rounded-full', connecting && 'animate-pulse')} name={name} size="xs" />
      <span className="max-w-24 truncate">{name}</span>
      {muted ? (
        <span aria-label="muted" className="text-tertiary">
          <MicOffIcon />
        </span>
      ) : null}
      {sharing ? (
        <span aria-label="sharing their screen" className="text-accent">
          <ScreenIcon />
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

function ScreenShare({ stream, name }: { stream: MediaStream; name: string }) {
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

  return (
    <figure className="overflow-hidden rounded-lg border border-border-subtle bg-black">
      {/* biome-ignore lint/a11y/useMediaCaption: a live screen share has no caption track. */}
      <video className="max-h-96 w-full object-contain" playsInline ref={ref} />
      <figcaption className="border-border-subtle border-t bg-surface px-2 py-1 text-2xs text-tertiary">
        {name} is sharing their screen
      </figcaption>
    </figure>
  );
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
        'flex size-7 items-center justify-center rounded-md border transition-colors duration-fast ease-out',
        active
          ? danger
            ? 'border-danger bg-danger text-on-accent'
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

/* -------------------------------------------------------------------------- */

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

function HeadphonesIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="14" viewBox="0 0 16 16" width="14">
      <path
        d="M3 10V8a5 5 0 0 1 10 0v2M3 10h1.5a.5.5 0 0 1 .5.5v2a.5.5 0 0 1-.5.5H3a1 1 0 0 1-1-1v-1a1 1 0 0 1 1-1Zm10 0h-1.5a.5.5 0 0 0-.5.5v2a.5.5 0 0 0 .5.5H13a1 1 0 0 0 1-1v-1a1 1 0 0 0-1-1Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="12" viewBox="0 0 16 16" width="12">
      <path
        d="M8 2.5a1.75 1.75 0 0 1 1.75 1.75v3.5a1.75 1.75 0 0 1-3.5 0v-3.5A1.75 1.75 0 0 1 8 2.5ZM4 7.5a4 4 0 0 0 8 0M8 11.5v2"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}

function MicOffIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="12" viewBox="0 0 16 16" width="12">
      <path
        d="M3 3l10 10M9.75 4.25v-.1a1.75 1.75 0 0 0-3.5.1v3.5M4 7.5a4 4 0 0 0 6.2 3.33M8 11.5v2"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}

function ScreenIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="12" viewBox="0 0 16 16" width="12">
      <path
        d="M2.5 3.5h11v7h-11v-7ZM6 13h4"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}
