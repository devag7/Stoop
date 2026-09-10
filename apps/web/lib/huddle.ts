/**
 * The mesh. One `RTCPeerConnection` per other participant, and the rules that
 * keep two browsers from talking over each other while they set one up.
 *
 * ## Who offers
 *
 * WebRTC negotiation is not symmetric: if both ends send an offer at the same
 * moment, both reject the other's and neither connects — "glare". The usual
 * fixes are perfect negotiation with a polite/impolite role, or a rule that
 * picks one side. This picks one side, by comparing connection ids: the peer
 * with the lexicographically smaller id makes the offer, the other waits.
 *
 * That is enough because both ends learn about each other from the same roster,
 * so both compute the same answer to "whose turn is it" without exchanging
 * another message. It is also stable across a re-join, which matters — a
 * reconnecting tab must not swap roles and re-offer to a connection that is
 * already up.
 *
 * ## What is *not* here
 *
 * No media ever reaches the server, so there is nothing to record, nothing to
 * transcribe, and nothing to leak from a compromised backend. That is a
 * property of the mesh, not a promise in a settings page.
 */

import type { HuddleParticipantFrame, RealtimeClient, RtcFrame } from './realtime/client';

export interface HuddlePeer {
  connectionId: string;
  userId: string;
  stream: MediaStream | null;
  /** Reported by the peer about itself. */
  muted: boolean;
  sharing: boolean;
  /** The peer connection's own view of whether audio can flow. */
  connection: RTCPeerConnectionState;
}

export interface MeshCallbacks {
  onPeers: (peers: HuddlePeer[]) => void;
  onError: (message: string) => void;
}

export interface Mesh {
  /** Reconcile the peer connections against a roster. */
  setRoster(participants: HuddleParticipantFrame[]): void;
  /** Handle one inbound offer, answer, candidate or departure. */
  accept(frame: RtcFrame): Promise<void>;
  /** Replace what every peer receives — used when screen sharing starts or stops. */
  replaceOutbound(stream: MediaStream): Promise<void>;
  close(): void;
}

interface PeerState {
  connection: RTCPeerConnection;
  userId: string;
  stream: MediaStream | null;
  muted: boolean;
  sharing: boolean;
  /**
   * Candidates that arrived before the description they belong to.
   *
   * Trickle ICE means candidates and the offer race, and `addIceCandidate`
   * throws if no remote description is set yet. Dropping them is a call that
   * connects on a good network and fails on a slow one — the worst kind of bug
   * to reproduce — so they are held and applied once the description lands.
   */
  pending: RTCIceCandidateInit[];
}

export function createMesh(options: {
  client: RealtimeClient;
  workspaceId: string;
  channelId: string;
  /** This tab's microphone, already captured. */
  local: MediaStream;
  callbacks: MeshCallbacks;
}): Mesh {
  const { client, workspaceId, channelId, callbacks } = options;
  let local = options.local;
  const peers = new Map<string, PeerState>();
  let closed = false;

  const me = () => client.connectionId();

  function report(): void {
    callbacks.onPeers(
      [...peers.entries()].map(([connectionId, peer]) => ({
        connectionId,
        userId: peer.userId,
        stream: peer.stream,
        muted: peer.muted,
        sharing: peer.sharing,
        connection: peer.connection.connectionState,
      })),
    );
  }

  function iOffer(theirId: string): boolean {
    const myId = me();
    if (!myId) return false;
    return myId < theirId;
  }

  function open(theirId: string, userId: string): PeerState {
    const existing = peers.get(theirId);
    if (existing) return existing;

    const connection = new RTCPeerConnection({
      iceServers: client.iceServers(),
      // Trickle everything. Waiting for ICE gathering to finish before sending
      // the offer adds seconds to every call on a network with no STUN reply to
      // wait for, and buys nothing the candidates that follow do not.
      iceCandidatePoolSize: 0,
    });

    const state: PeerState = {
      connection,
      userId,
      stream: null,
      muted: false,
      sharing: false,
      pending: [],
    };
    peers.set(theirId, state);

    for (const track of local.getTracks()) connection.addTrack(track, local);

    connection.onicecandidate = (event) => {
      if (!event.candidate) return;
      client.rtc(workspaceId, channelId, theirId, 'candidate', event.candidate.toJSON());
    };

    connection.ontrack = (event) => {
      // The stream the peer attached, not one assembled from loose tracks:
      // audio and any screen track arrive together and stay associated.
      state.stream = event.streams[0] ?? new MediaStream([event.track]);
      report();
    };

    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'failed') {
        // Nothing to retry here that ICE has not already retried. Say so rather
        // than leaving a silent tile: without a TURN server this is what a
        // symmetric NAT looks like, and the operator needs to know that.
        callbacks.onError(
          'Could not reach one participant directly. A TURN server is needed on this network.',
        );
      }
      report();
    };

    connection.onnegotiationneeded = () => {
      if (!iOffer(theirId)) return;
      void offer(theirId, state);
    };

    return state;
  }

  async function offer(theirId: string, state: PeerState): Promise<void> {
    try {
      const description = await state.connection.createOffer();
      await state.connection.setLocalDescription(description);
      client.rtc(workspaceId, channelId, theirId, 'offer', description);
    } catch (error) {
      callbacks.onError(describe(error));
    }
  }

  async function drain(state: PeerState): Promise<void> {
    const held = state.pending;
    state.pending = [];
    for (const candidate of held) {
      try {
        await state.connection.addIceCandidate(candidate);
      } catch {
        // A candidate that no longer applies is not an error worth showing:
        // the connection either came up on another one or has already failed.
      }
    }
  }

  function close(theirId: string): void {
    const state = peers.get(theirId);
    if (!state) return;
    peers.delete(theirId);
    state.connection.onicecandidate = null;
    state.connection.ontrack = null;
    state.connection.onconnectionstatechange = null;
    state.connection.onnegotiationneeded = null;
    state.connection.close();
  }

  return {
    setRoster(participants) {
      if (closed) return;
      const myId = me();
      const live = new Set<string>();

      for (const participant of participants) {
        if (participant.connectionId === myId) continue;
        live.add(participant.connectionId);

        const state = open(participant.connectionId, participant.userId);
        state.muted = participant.muted;
        state.sharing = participant.sharing;
      }

      // Anyone no longer on the roster. Closing here is what makes a
      // participant who closed their laptop disappear rather than linger as a
      // tile with no audio.
      for (const id of [...peers.keys()]) if (!live.has(id)) close(id);

      report();
    },

    async accept(frame) {
      if (closed) return;
      if (frame.kind === 'left') {
        close(frame.from);
        report();
        return;
      }

      const state = peers.get(frame.from) ?? open(frame.from, frame.fromUserId);

      try {
        if (frame.kind === 'offer') {
          await state.connection.setRemoteDescription(frame.payload as RTCSessionDescriptionInit);
          await drain(state);
          const answer = await state.connection.createAnswer();
          await state.connection.setLocalDescription(answer);
          client.rtc(workspaceId, channelId, frame.from, 'answer', answer);
          return;
        }

        if (frame.kind === 'answer') {
          // An answer for a negotiation that already completed is a duplicate
          // from a reconnect; applying it would tear down a working connection.
          if (state.connection.signalingState !== 'have-local-offer') return;
          await state.connection.setRemoteDescription(frame.payload as RTCSessionDescriptionInit);
          await drain(state);
          return;
        }

        const candidate = frame.payload as RTCIceCandidateInit;
        if (!state.connection.remoteDescription) {
          state.pending.push(candidate);
          return;
        }
        await state.connection.addIceCandidate(candidate);
      } catch (error) {
        callbacks.onError(describe(error));
      }
    },

    async replaceOutbound(stream) {
      local = stream;
      const tracks = stream.getTracks();

      for (const state of peers.values()) {
        for (const track of tracks) {
          const sender = state.connection
            .getSenders()
            .find((candidate) => candidate.track?.kind === track.kind);
          // `replaceTrack` where a sender exists, `addTrack` where one does not.
          // Only the second renegotiates, which is why starting a screen share
          // costs one round of signalling and muting costs none.
          if (sender) await sender.replaceTrack(track);
          else state.connection.addTrack(track, stream);
        }
      }
    },

    close() {
      closed = true;
      for (const id of [...peers.keys()]) close(id);
      report();
    },
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'the call failed';
}
