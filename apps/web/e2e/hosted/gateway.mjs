/**
 * A stand-in for the front of a Supabase project, for the hosted e2e stack.
 *
 * Supabase serves its sign-in server (GoTrue) under `/auth/v1` behind a
 * gateway that turns the project's secret key into a service-role token, lets
 * browsers in from other origins, and tells GoTrue who the caller is. The app
 * and the browser talk to this exactly as they would to a real project; GoTrue
 * signs with the same ES256 key this signs service tokens with, so the app
 * checks every token against the published key set, as it does on Supabase.
 *
 * Settings, all required:
 *   GATEWAY_PORT            where to listen (127.0.0.1)
 *   GATEWAY_UPSTREAM        GoTrue's own address
 *   GATEWAY_SECRET_KEY      the stand-in for `sb_secret_…`
 *   E2E_GOTRUE_JWT_KEYS     GoTrue's GOTRUE_JWT_KEYS (a JSON array of private JWKs)
 *
 * Plain Node: no packages, so it runs before anything is built.
 */

import { createPrivateKey, sign } from 'node:crypto';
import { createServer } from 'node:http';

const port = Number(process.env.GATEWAY_PORT);
const upstream = process.env.GATEWAY_UPSTREAM;
const secretKey = process.env.GATEWAY_SECRET_KEY;
const keys = JSON.parse(process.env.E2E_GOTRUE_JWT_KEYS ?? '[]');
if (!port || !upstream || !secretKey || keys.length === 0) {
  console.error(
    'gateway: GATEWAY_PORT, GATEWAY_UPSTREAM, GATEWAY_SECRET_KEY and E2E_GOTRUE_JWT_KEYS are required',
  );
  process.exit(1);
}

const jwk = keys[0];
const privateKey = createPrivateKey({ key: jwk, format: 'jwk' });
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A short service-role token, signed the way GoTrue signs its own. */
function serviceToken() {
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: 'ES256', kid: jwk.kid, typ: 'JWT' })}.${b64({
    role: 'service_role',
    iat: now,
    exp: now + 300,
  })}`;
  const signature = sign('sha256', Buffer.from(head), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${head}.${signature.toString('base64url')}`;
}

const HOP_BY_HOP = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'host',
  'keep-alive',
  'transfer-encoding',
]);

function corsHeaders(request) {
  const origin = request.headers.origin;
  if (!origin) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers':
      request.headers['access-control-request-headers'] ??
      'authorization, apikey, content-type, x-client-info',
    'access-control-expose-headers': 'x-supabase-api-version, x-request-id',
    vary: 'Origin',
  };
}

createServer(async (request, response) => {
  try {
    const url = request.url ?? '/';
    if (!url.startsWith('/auth/v1/') && url !== '/auth/v1') {
      response.writeHead(404).end();
      return;
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, corsHeaders(request)).end();
      return;
    }

    // The project's keys stop here, as on Supabase: the secret key becomes a
    // service-role token, the publishable key goes nowhere.
    const presented = request.headers.apikey;
    const headers = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (!HOP_BY_HOP.has(name) && name !== 'apikey' && typeof value === 'string') {
        headers[name] = value;
      }
    }
    if (presented === secretKey || headers.authorization === `Bearer ${secretKey}`) {
      headers.authorization = `Bearer ${serviceToken()}`;
    }
    headers['x-stoop-client-ip'] = request.socket.remoteAddress ?? '127.0.0.1';

    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const answer = await fetch(`${upstream}${url.slice('/auth/v1'.length) || '/'}`, {
      method: request.method,
      headers,
      body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
      redirect: 'manual',
    });

    const out = { ...corsHeaders(request) };
    for (const [name, value] of answer.headers) {
      if (!HOP_BY_HOP.has(name)) out[name] = value;
    }
    response.writeHead(answer.status, out);
    response.end(Buffer.from(await answer.arrayBuffer()));
  } catch (error) {
    console.error('gateway:', error);
    if (!response.headersSent) response.writeHead(502);
    response.end();
  }
}).listen(port, '127.0.0.1', () =>
  console.log(`gateway: /auth/v1 on 127.0.0.1:${port} → ${upstream}`),
);
