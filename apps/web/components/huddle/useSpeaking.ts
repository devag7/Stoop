'use client';

import { useEffect, useState } from 'react';

/**
 * Whether this stream is currently carrying speech.
 *
 * Measured from the audio itself with an analyser node rather than inferred
 * from the mute button, because "is anyone talking" is the one thing in a call
 * that cannot be reported by the person talking — their own tab is the only
 * place the waveform exists before it is encoded.
 *
 * The threshold and the hold are the whole design. A bare amplitude test
 * flickers on every syllable gap, so the ring stays on for {@link HOLD_MS}
 * after the last frame above the threshold: long enough to survive the pause
 * between words, short enough that it goes out when someone stops.
 */

const THRESHOLD = 0.02;
const HOLD_MS = 400;
const SAMPLE_MS = 100;

export function useSpeaking(stream: MediaStream | null): boolean {
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    if (!stream || stream.getAudioTracks().length === 0) {
      setSpeaking(false);
      return;
    }

    // Guarded: `AudioContext` does not exist during a server render, and in a
    // test environment it does not exist at all. A missing meter is a ring that
    // never lights, which is a cosmetic loss and not a broken call.
    const Context =
      typeof window === 'undefined'
        ? undefined
        : (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
    if (!Context) return;

    const context = new Context();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const samples = new Float32Array(analyser.fftSize);
    let lastLoud = 0;

    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);

      // Root mean square, not peak: a single loud sample is a click, and a
      // click should not light the ring.
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const level = Math.sqrt(sum / samples.length);

      const now = Date.now();
      if (level > THRESHOLD) lastLoud = now;
      setSpeaking(now - lastLoud < HOLD_MS);
    }, SAMPLE_MS);

    return () => {
      clearInterval(timer);
      source.disconnect();
      analyser.disconnect();
      void context.close().catch(() => undefined);
      setSpeaking(false);
    };
  }, [stream]);

  return speaking;
}
