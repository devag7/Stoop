import { describe, expect, it } from 'vitest';

import { realtimeConfigFromEnv, socketOrigin } from './config';

describe('where the sockets go', () => {
  it('stays on the app itself unless the hosted edition says otherwise', () => {
    expect(realtimeConfigFromEnv({})).toEqual({ edgeUrl: null });
    expect(realtimeConfigFromEnv({ EDGE_URL: 'https://rt.example.com' })).toEqual({
      edgeUrl: null,
    });
    expect(realtimeConfigFromEnv({ STOOP_HOSTED: 'true' })).toEqual({ edgeUrl: null });
  });

  it('uses the edge when hosted, by its origin only', () => {
    expect(
      realtimeConfigFromEnv({ STOOP_HOSTED: 'true', EDGE_URL: 'https://rt.example.com/' }),
    ).toEqual({ edgeUrl: 'https://rt.example.com' });
  });

  it('ignores an address that is not one', () => {
    expect(realtimeConfigFromEnv({ STOOP_HOSTED: 'true', EDGE_URL: 'not a url' })).toEqual({
      edgeUrl: null,
    });
  });

  it('turns an https origin into a wss one', () => {
    expect(socketOrigin('https://rt.example.com')).toBe('wss://rt.example.com');
    expect(socketOrigin('http://127.0.0.1:8787')).toBe('ws://127.0.0.1:8787');
  });
});
