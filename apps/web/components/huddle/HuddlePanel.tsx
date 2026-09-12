'use client';

import { type HuddleState, mediaAvailable } from '@/components/huddle/useHuddle';
import { cn } from '@sprintwire/ui';
import { useEffect, useState } from 'react';

/**
 * A huddle, in the channel it belongs to.
 *
 * Deliberately a strip under the header rather than a window. A call that
 * covers the conversation makes people leave it to read what someone just
 * pasted, and the whole point of a huddle attached to a channel is that both
 * are in front of you at once.
 *
 * Three states:
 *
 *  1. **Nothing happening.** One headphones button in the channel header, and
 *     nothing else. A permanent "Start a huddle" bar spends a whole row of the
 *     conversation on something nobody has done yet.
 *  2. **A call is running and you are not in it.** The floating window says who
 *     is in it and offers Join. This is how a huddle gets its second person.
 *  3. **You are in it.** Tiles, controls, and whatever is being shared.
 *
 * The window itself is `HuddleDock`; this file is only the control that starts
 * one, which lives in the channel header where the call is started from.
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
  /*
    Checked after mount rather than during render: the server has no
    `navigator`, and a button that renders enabled on the server and disabled in
    the browser is a hydration mismatch.
  */
  const [available, setAvailable] = useState(true);
  useEffect(() => setAvailable(mediaAvailable()), []);

  if (huddle.roster.length > 0 || huddle.joined) return null;

  const unavailable =
    'Huddles need https or localhost — this browser will not open a microphone on a plain http address.';

  return (
    <button
      aria-label="Start a huddle"
      className={cn(
        'flex size-7 items-center justify-center rounded-md text-tertiary',
        'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
        'disabled:opacity-50',
      )}
      disabled={huddle.joining || disabled || !available}
      onClick={() => void huddle.join()}
      title={available ? (huddle.error ?? 'Start a huddle') : unavailable}
      type="button"
    >
      <HeadphonesIcon />
    </button>
  );
}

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
