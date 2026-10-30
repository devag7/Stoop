import { describe, expect, it } from 'vitest';

import { createClient } from './client.js';

/**
 * What the client asks Postgres for, read back from postgres-js's own resolved
 * options. Nothing connects: these are decisions made before the first query.
 */
describe('the database client', () => {
  const url = 'postgres://u:p@127.0.0.1:1/db';

  it('lets the URL ask for TLS, as a managed provider’s does', () => {
    // An explicit `ssl: false` used to win over `?sslmode=require`, so a
    // Supabase connection string would have connected without TLS.
    expect(createClient(`${url}?sslmode=require`).options.ssl).toBe('require');
  });

  it('still lets code turn TLS off for a local stack', () => {
    expect(createClient(`${url}?sslmode=require`, { ssl: false }).options.ssl).toBe(false);
  });

  it('prepares statements on a direct connection', () => {
    expect(createClient(url, { poolMode: 'session' }).options.prepare).toBe(true);
  });

  it('never names a prepared statement behind a transaction pooler', () => {
    // The next transaction may run on another server connection, where the
    // statement does not exist ("prepared statement … does not exist").
    expect(createClient(url, { poolMode: 'transaction' }).options.prepare).toBe(false);
  });
});
