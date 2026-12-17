import { describe, expect, it, vi } from "vitest";

import type { Env } from "./env.js";
import { createIceProvider } from "./ice.js";
import { MAX_SLEEP_MS, MIN_SLEEP_MS, nextWake } from "./ticker-schedule.js";

const NOW = Date.UTC(2026, 9, 1, 12);

describe("when the ticker wakes next", () => {
  it("sleeps until the next thing is due", () => {
    expect(
      nextWake(
        { nextDueAt: new Date(NOW + 20_000).toISOString(), more: false },
        NOW,
      ),
    ).toBe(NOW + 20_000);
  });
  it("never sleeps longer than a minute, so a missed poke costs at most that", () => {
    expect(
      nextWake(
        { nextDueAt: new Date(NOW + 3_600_000).toISOString(), more: false },
        NOW,
      ),
    ).toBe(NOW + MAX_SLEEP_MS);
    expect(nextWake({ nextDueAt: null, more: false }, NOW)).toBe(
      NOW + MAX_SLEEP_MS,
    );
  });
  it("comes straight back when the pass ran out of time, or something is already overdue", () => {
    expect(nextWake({ nextDueAt: null, more: true }, NOW)).toBe(
      NOW + MIN_SLEEP_MS,
    );
    expect(
      nextWake(
        { nextDueAt: new Date(NOW - 5_000).toISOString(), more: false },
        NOW,
      ),
    ).toBe(NOW + MIN_SLEEP_MS);
  });
});

const baseEnv = {
  APP_ORIGIN: "",
  API_ORIGIN: "",
  EDGE_INTERNAL_KEY: "",
  EDGE_TICKET_PUBLIC_KEY: "",
} as Env;

describe("ICE servers", () => {
  it("defaults to Cloudflare STUN, with no TURN and no network call", async () => {
    let calls = 0;
    const ice = createIceProvider(baseEnv, async () => {
      calls += 1;
      return new Response("{}");
    });
    expect(await ice()).toEqual([{ urls: "stun:stun.cloudflare.com:3478" }]);
    expect(calls).toBe(0);
  });

  it("adds short-lived TURN credentials when configured, and caches them", async () => {
    let calls = 0;
    let clock = NOW;
    const turn = {
      urls: ["turn:turn.cloudflare.com:3478"],
      username: "u",
      credential: "c",
    };
    const ice = createIceProvider(
      { ...baseEnv, TURN_KEY_ID: "key", TURN_KEY_API_TOKEN: "token" },
      async (_url, init) => {
        calls += 1;
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer token",
        );
        return Response.json({ iceServers: [turn] });
      },
      () => clock,
    );
    expect(await ice()).toEqual([
      { urls: "stun:stun.cloudflare.com:3478" },
      turn,
    ]);
    await ice();
    expect(calls).toBe(1);
    clock += 13 * 60 * 60 * 1000;
    await ice();
    expect(calls).toBe(2);
  });

  it("leaves no timer running once the TURN answer is read, so the hub can sleep", async () => {
    vi.useFakeTimers();
    let timersDuringCall = -1;
    try {
      const ice = createIceProvider(
        { ...baseEnv, TURN_KEY_ID: "key", TURN_KEY_API_TOKEN: "token" },
        async () => {
          timersDuringCall = vi.getTimerCount();
          return Response.json({ iceServers: [] });
        },
      );
      await ice();
      expect(timersDuringCall).toBe(1); // the call does have a timeout...
      expect(vi.getTimerCount()).toBe(0); // ...and it is cleared once answered
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to STUN when TURN is down, rather than breaking the huddle", async () => {
    const ice = createIceProvider(
      { ...baseEnv, TURN_KEY_ID: "key", TURN_KEY_API_TOKEN: "token" },
      async () => new Response("nope", { status: 500 }),
    );
    expect(await ice()).toEqual([{ urls: "stun:stun.cloudflare.com:3478" }]);
  });

  it("uses the operator’s own list when given, and ignores a malformed one", async () => {
    const own = [{ urls: "stun:stun.example.org:3478" }];
    expect(
      await createIceProvider({
        ...baseEnv,
        ICE_SERVERS: JSON.stringify(own),
      })(),
    ).toEqual(own);
    expect(
      await createIceProvider({ ...baseEnv, ICE_SERVERS: "{oops" })(),
    ).toEqual([{ urls: "stun:stun.cloudflare.com:3478" }]);
  });
});
