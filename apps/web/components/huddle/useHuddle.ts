'use client';

import { type HuddlePeer, type Mesh, createMesh } from '@/lib/huddle';
import type { HuddleParticipantFrame } from '@/lib/realtime/client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useRealtime } from '@/components/realtime/RealtimeProvider';

/**
 * One channel's huddle, from this tab's point of view.
 *
 * Two states that look alike and are not: **watching** — the roster is known
 * and this tab is not in it, which is how a "2 people are in a huddle" banner
 * appears to someone who has not joined — and **joined**, which is the only
 * state that has touched the microphone.
 *
 * Nothing asks for a microphone until someone presses Join. A page that
 * requests one on mount trains people to click Block, and then the feature is
 * dead for that browser until they go and find the site permission again.
 */

export interface HuddleState {
  /** Everyone the server says is in the call, this tab included. */
  roster: HuddleParticipantFrame[];
  /** The peers this tab actually holds a connection to. */
  peers: HuddlePeer[];
  joined: boolean;
  joining: boolean;
  muted: boolean;
  sharing: boolean;
  error: string | null;
  join: () => Promise<void>;
  leave: () => void;
  toggleMute: () => void;
  toggleShare: () => Promise<void>;
  /** This tab's own outbound stream, for a local level meter. */
  localStream: MediaStream | null;
  /**
   * What this tab is sharing, if anything.
   *
   * Exposed so the person sharing sees their own screen. Without it the one
   * participant who cannot tell what everybody else is looking at is the one
   * who picked the window — which is how a call spends a minute on the wrong
   * one.
   */
  localScreen: MediaStream | null;
}

/**
 * Whether this browser will hand out a microphone or a screen at all.
 *
 * `navigator.mediaDevices` does not exist outside a secure context, and a page
 * served over plain HTTP to anything but localhost is not one. That is a
 * browser rule, not a setting — so a laptop reached at `http://192.168.1.42:3001`
 * by a colleague has no microphone available to it however the permissions are
 * configured.
 */
export function mediaAvailable(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

/**
 * Why it is not available, said in terms of what to do about it.
 *
 * The old message for this case was "No microphone is available", which sends
 * somebody to their sound settings to look for a fault that is not there.
 */
function insecureContextMessage(): string {
  const here = typeof location === 'undefined' ? '' : location.origin;
  const port = typeof location === 'undefined' ? '' : location.port ? `:${location.port}` : '';
  return [
    'Huddles need a secure connection.',
    here ? `This page is on ${here},` : 'This page is not on https,',
    `and browsers only allow a microphone over https or on localhost. Open http://localhost${port} on this machine, or serve the app over https.`,
  ].join(' ');
}

export function useHuddle(workspaceId: string | undefined, channelId: string): HuddleState {
  const { client } = useRealtime();

  const [roster, setRoster] = useState<HuddleParticipantFrame[]>([]);
  const [peers, setPeers] = useState<HuddlePeer[]>([]);
  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  const [muted, setMuted] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [localScreen, setLocalScreen] = useState<MediaStream | null>(null);

  const meshRef = useRef<Mesh | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const screenRef = useRef<MediaStream | null>(null);
  const joinedRef = useRef(false);

  /**
   * Watch the roster whether or not this tab is in the call.
   *
   * The `roster` frame is a read and costs nothing; asking for it on mount is
   * what makes a huddle discoverable to the second person.
   */
  useEffect(() => {
    if (!client || !workspaceId) return;

    const stop = client.onHuddle((frame) => {
      if (frame.workspaceId !== workspaceId || frame.channelId !== channelId) return;
      setRoster(frame.participants);
      meshRef.current?.setRoster(frame.participants);
    });

    client.huddle('roster', workspaceId, channelId);

    return () => {
      stop();
      setRoster([]);
    };
  }, [client, workspaceId, channelId]);

  useEffect(() => {
    if (!client) return;
    return client.onRtc((frame) => {
      if (frame.workspaceId !== workspaceId || frame.channelId !== channelId) return;
      void meshRef.current?.accept(frame);
    });
  }, [client, workspaceId, channelId]);

  useEffect(() => {
    if (!client) return;
    return client.onError((problem) => {
      if (problem.code !== 'huddle_full' && problem.code !== 'unavailable') return;
      setError(problem.message);
      setJoining(false);
    });
  }, [client]);

  const teardown = useCallback(() => {
    meshRef.current?.close();
    meshRef.current = null;

    // Stopping the tracks is what turns the browser's recording indicator off.
    // Leaving them live after a call has ended is the single most alarming
    // thing a product like this can do.
    for (const track of micRef.current?.getTracks() ?? []) track.stop();
    for (const track of screenRef.current?.getTracks() ?? []) track.stop();
    micRef.current = null;
    screenRef.current = null;

    joinedRef.current = false;
    setJoined(false);
    setJoining(false);
    setSharing(false);
    setMuted(false);
    setPeers([]);
    setLocalStream(null);
    setLocalScreen(null);
  }, []);

  const leave = useCallback(() => {
    if (client && workspaceId && joinedRef.current) {
      client.huddle('leave', workspaceId, channelId);
    }
    teardown();
  }, [client, workspaceId, channelId, teardown]);

  const join = useCallback(async () => {
    if (!client || !workspaceId || joinedRef.current || joining) return;
    setError(null);
    setJoining(true);

    if (!mediaAvailable()) {
      setJoining(false);
      setError(insecureContextMessage());
      return;
    }

    let microphone: MediaStream;
    try {
      microphone = await withTimeout(
        navigator.mediaDevices.getUserMedia({
          audio: {
            // The three that make a laptop speaker and its own microphone
            // survivable in one room. Without echo cancellation a huddle is a
            // feedback loop the first time two people are on the same call.
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        }),
      );
    } catch (problem) {
      setJoining(false);
      setError(
        problem instanceof DOMException && problem.name === 'NotAllowedError'
          ? 'This browser is blocking the microphone for this site.'
          : problem instanceof Error && problem.message === 'timeout'
            ? 'The microphone did not respond. Check which device this browser is using.'
            : problem instanceof DOMException && problem.name === 'NotFoundError'
              ? 'This computer has no microphone the browser can see.'
              : 'The microphone could not be started.',
      );
      return;
    }

    micRef.current = microphone;
    setLocalStream(microphone);

    meshRef.current = createMesh({
      client,
      workspaceId,
      channelId,
      local: microphone,
      callbacks: { onPeers: setPeers, onError: setError },
    });

    joinedRef.current = true;
    setJoined(true);
    setJoining(false);
    client.huddle('join', workspaceId, channelId, { muted: false, sharing: false });
  }, [client, workspaceId, channelId, joining]);

  const toggleMute = useCallback(() => {
    const next = !muted;
    setMuted(next);
    // Disabling the track rather than removing it: the peer connection stays
    // negotiated, so unmuting is instant instead of a second round of
    // signalling — and the track still exists, so nobody's tile disappears.
    for (const track of micRef.current?.getAudioTracks() ?? []) track.enabled = !next;
    if (client && workspaceId && joinedRef.current) {
      client.huddle('update', workspaceId, channelId, { muted: next });
    }
  }, [muted, client, workspaceId, channelId]);

  const toggleShare = useCallback(async () => {
    if (!meshRef.current || !micRef.current) return;

    if (sharing) {
      for (const track of screenRef.current?.getTracks() ?? []) track.stop();
      screenRef.current = null;
      setSharing(false);
      setLocalScreen(null);
      // The outbound stream still carries the screen's video sender, and a
      // stopped track sends nothing — so every peer kept the last frame on
      // screen until the call ended. Putting the microphone-only stream back
      // replaces that sender with silence of the right shape.
      await meshRef.current.replaceOutbound(new MediaStream(micRef.current.getAudioTracks()));
      if (client && workspaceId)
        client.huddle('update', workspaceId, channelId, { sharing: false });
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError(insecureContextMessage());
      return;
    }

    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      screenRef.current = screen;

      // The browser's own "Stop sharing" button ends the track without telling
      // this component. Without this listener the UI keeps claiming a share is
      // running that stopped a minute ago.
      const [video] = screen.getVideoTracks();
      video?.addEventListener('ended', () => {
        screenRef.current = null;
        setSharing(false);
        setLocalScreen(null);
        // Same restoration as the explicit stop above: the browser's own
        // button ends the track, and the sender it was on has to go back to
        // carrying the microphone.
        const microphone = micRef.current;
        if (microphone) {
          void meshRef.current?.replaceOutbound(new MediaStream(microphone.getAudioTracks()));
        }
        if (client && workspaceId) {
          client.huddle('update', workspaceId, channelId, { sharing: false });
        }
      });

      const combined = new MediaStream([
        ...micRef.current.getAudioTracks(),
        ...screen.getVideoTracks(),
      ]);
      await meshRef.current.replaceOutbound(combined);
      setSharing(true);
      setLocalScreen(screen);
      if (client && workspaceId) client.huddle('update', workspaceId, channelId, { sharing: true });
    } catch {
      // The picker was dismissed. Not an error worth showing — the person
      // changed their mind, which is the picker working.
      setSharing(false);
      setLocalScreen(null);
    }
  }, [sharing, client, workspaceId, channelId]);

  // Leaving the page is leaving the call.
  useEffect(() => () => leave(), [leave]);

  return {
    roster,
    peers,
    joined,
    joining,
    muted,
    sharing,
    error,
    join,
    leave,
    toggleMute,
    toggleShare,
    localStream,
    localScreen,
  };
}

/**
 * `getUserMedia` does not always answer.
 *
 * The specification says it resolves or rejects; in practice a permission
 * prompt nobody is looking at, or a device that has gone away, leaves the
 * promise pending forever. Without this the Join button sits at "Starting…"
 * with no error and no call — which is exactly what a browser configured with
 * an auto-granted prompt and no device behind it does, and it looks like a
 * button that is simply broken.
 *
 * Ten seconds is long enough for somebody to find the permission dialog and
 * short enough that nobody concludes the feature does not work.
 */
const MEDIA_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), MEDIA_TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
