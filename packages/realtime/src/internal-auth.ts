/**
 * Signed requests between the app and the edge.
 *
 * In hosted mode two services call each other over the public internet: the
 * app tells the edge about committed events, and the edge asks the app whether
 * a user may watch a channel, or to load and save a document. Neither call may
 * be forgeable by anyone else on the internet.
 *
 * Each request carries `x-stoop-signature: t=<unix seconds>,v1=<hex>`,
 * an HMAC-SHA256 over `t.METHOD.path.body` with a secret both sides hold. The
 * timestamp bounds replay to a five-minute window; the method and path stop a
 * signature for one endpoint being replayed at another.
 *
 * WebCrypto only, so it runs in Node and in a Worker.
 */

export const SIGNATURE_HEADER = 'x-stoop-signature';

/** How far apart the two clocks may be, and how long a captured request stays replayable. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** Spelled from `crypto.subtle` so the same types hold under Node's and the Workers' typings. */
type CryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const encoder = new TextEncoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function fromHex(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]*$/.test(hex) || hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function payload(timestamp: number, method: string, path: string, body: string): Uint8Array {
  return encoder.encode(`${timestamp}.${method.toUpperCase()}.${path}.${body}`);
}

export interface SignInput {
  method: string;
  /** Path only, no origin and no query string: `/internal/publish`. */
  path: string;
  body: string;
  now?: number;
}

export async function signInternalRequest(secret: string, input: SignInput): Promise<string> {
  if (secret.length < 32)
    throw new Error('internal-auth: the shared secret must be at least 32 characters.');
  const t = Math.floor((input.now ?? Date.now()) / 1000);
  const mac = new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      await hmacKey(secret),
      payload(t, input.method, input.path, input.body),
    ),
  );
  return `t=${t},v1=${toHex(mac)}`;
}

export async function verifyInternalRequest(
  secret: string,
  header: string | null | undefined,
  input: SignInput,
): Promise<boolean> {
  if (!header || secret.length < 32) return false;
  const parts = new Map<string, string>();
  for (const piece of header.split(',')) {
    const eq = piece.indexOf('=');
    if (eq > 0) parts.set(piece.slice(0, eq).trim(), piece.slice(eq + 1).trim());
  }
  const t = Number(parts.get('t'));
  const mac = fromHex(parts.get('v1') ?? '');
  if (!Number.isInteger(t) || !mac) return false;
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  if (Math.abs(now - t) > SIGNATURE_TOLERANCE_SECONDS) return false;
  // `verify` compares in constant time, which a string comparison would not.
  return crypto.subtle.verify(
    'HMAC',
    await hmacKey(secret),
    mac,
    payload(t, input.method, input.path, input.body),
  );
}

/** Sign and send. Small enough to share between the app and the edge. */
export async function signedFetch(
  secret: string,
  url: string,
  body: unknown,
  init: {
    fetch?: typeof fetch;
    timeoutMs?: number;
    /**
     * Sent as well, never instead: the content type and signature always win.
     * For a platform's own gate in front of the app, such as Vercel's
     * deployment-protection bypass.
     */
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const text = JSON.stringify(body);
  const target = new URL(url);
  const signature = await signInternalRequest(secret, {
    method: 'POST',
    path: target.pathname,
    body: text,
  });
  const doFetch = init.fetch ?? fetch;
  // Not AbortSignal.timeout: its timer runs to the end even after the call has
  // answered. Inside a Durable Object a pending timer stops it from sleeping, so
  // the ticker's 290-second timeout, renewed every minute, kept it awake (and
  // billed) all day. This timer is cleared as soon as the answer has been read.
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      ),
    init.timeoutMs ?? 5000,
  );
  try {
    const response = await doFetch(target.toString(), {
      method: 'POST',
      headers: {
        ...init.headers,
        'content-type': 'application/json',
        [SIGNATURE_HEADER]: signature,
      },
      body: text,
      signal: controller.signal,
    });
    // Read the body inside the timeout too, then hand back a response that needs
    // no further network reads.
    const bytes = await response.arrayBuffer();
    return new Response(NULL_BODY_STATUSES.has(response.status) ? null : bytes, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } finally {
    clearTimeout(timer);
  }
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
