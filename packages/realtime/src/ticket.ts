/**
 * Realtime tickets — how a socket on another host proves who it is.
 *
 * In self-host the socket arrives on the same origin as the app, so the session
 * cookie rides along on the upgrade and the gateway reads it. In hosted mode
 * the socket terminates at a Cloudflare Durable Object on `rt.<domain>`, which
 * never sees the cookie and must not reach the database. So the app — which
 * does both — checks membership through the choke point and hands the browser a
 * ticket: a short-lived statement, signed with Ed25519, of who this is and what
 * they may open. The edge verifies it with only the public key.
 *
 * Why Ed25519 rather than a shared HMAC secret: the edge then holds nothing
 * that can mint a ticket. A leak of the Worker's configuration lets nobody
 * impersonate anybody.
 *
 * The ticket travels as the socket's first frame, never in the URL — query
 * strings end up in access logs.
 *
 * WebCrypto only, so the same file runs in Node 22 and in a Worker.
 */

export const TICKET_VERSION = 1;

/** Long enough to survive a slow handshake, short enough that a copied ticket is worthless. */
export const TICKET_TTL_SECONDS = 60;

export type TicketAudience = 'realtime' | 'collab';

export interface TicketClaims {
  v: typeof TICKET_VERSION;
  aud: TicketAudience;
  /** User id. */
  uid: string;
  /** Session id — lets the app re-validate later calls made on this user's behalf. */
  sid: string;
  /** Workspace the holder is a verified member of. */
  ws: string;
  /** Document id, for collab tickets only. */
  doc?: string;
  /** Issued at / expires at, seconds since the epoch. */
  iat: number;
  exp: number;
}

export type TicketFailure = 'malformed' | 'signature' | 'expired' | 'audience' | 'version';

export type TicketResult =
  | { ok: true; claims: TicketClaims }
  | { ok: false; reason: TicketFailure };

/** Spelled from `crypto.subtle` so the same types hold under Node's and the Workers' typings. */
type CryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Import a base64 PKCS#8 Ed25519 private key (what `generateTicketKeys` prints). */
export function importTicketPrivateKey(pkcs8Base64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'pkcs8',
    base64UrlDecode(pkcs8Base64),
    { name: 'Ed25519' },
    false,
    ['sign'],
  );
}

/** Import a base64 SPKI Ed25519 public key. */
export function importTicketPublicKey(spkiBase64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('spki', base64UrlDecode(spkiBase64), { name: 'Ed25519' }, false, [
    'verify',
  ]);
}

/** A fresh key pair, base64url-encoded. Used once, at setup; never in a request path. */
export async function generateTicketKeys(): Promise<{ privateKey: string; publicKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as {
    privateKey: CryptoKey;
    publicKey: CryptoKey;
  };
  const privateKey = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  return { privateKey: base64UrlEncode(privateKey), publicKey: base64UrlEncode(publicKey) };
}

export interface IssueTicketInput {
  aud: TicketAudience;
  uid: string;
  sid: string;
  ws: string;
  doc?: string;
  /** Override for tests. */
  now?: number;
  ttlSeconds?: number;
}

export async function issueTicket(key: CryptoKey, input: IssueTicketInput): Promise<string> {
  const iat = Math.floor((input.now ?? Date.now()) / 1000);
  const claims: TicketClaims = {
    v: TICKET_VERSION,
    aud: input.aud,
    uid: input.uid,
    sid: input.sid,
    ws: input.ws,
    ...(input.doc ? { doc: input.doc } : {}),
    iat,
    exp: iat + (input.ttlSeconds ?? TICKET_TTL_SECONDS),
  };
  const body = base64UrlEncode(encoder.encode(JSON.stringify(claims)));
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: 'Ed25519' }, key, encoder.encode(body)),
  );
  return `${body}.${base64UrlEncode(signature)}`;
}

export async function verifyTicket(
  key: CryptoKey,
  ticket: string,
  expected: TicketAudience,
  now: number = Date.now(),
): Promise<TicketResult> {
  if (typeof ticket !== 'string' || ticket.length > 4096) return { ok: false, reason: 'malformed' };
  const dot = ticket.indexOf('.');
  if (dot <= 0 || dot !== ticket.lastIndexOf('.')) return { ok: false, reason: 'malformed' };
  const body = ticket.slice(0, dot);
  const sig = ticket.slice(dot + 1);

  let signature: Uint8Array;
  try {
    signature = base64UrlDecode(sig);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  // The signature is checked before the body is parsed: nothing an attacker
  // wrote is interpreted until we know we wrote it.
  let valid = false;
  try {
    valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, encoder.encode(body));
  } catch {
    // Some runtimes (workerd) throw on a signature of the wrong length rather
    // than returning false. Either way it is not ours.
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'signature' };

  let claims: TicketClaims;
  try {
    claims = JSON.parse(decoder.decode(base64UrlDecode(body))) as TicketClaims;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (
    !claims ||
    typeof claims.uid !== 'string' ||
    typeof claims.sid !== 'string' ||
    typeof claims.ws !== 'string' ||
    typeof claims.exp !== 'number'
  ) {
    return { ok: false, reason: 'malformed' };
  }
  if (claims.v !== TICKET_VERSION) return { ok: false, reason: 'version' };
  if (claims.aud !== expected) return { ok: false, reason: 'audience' };
  if (expected === 'collab' && typeof claims.doc !== 'string')
    return { ok: false, reason: 'malformed' };
  if (Math.floor(now / 1000) >= claims.exp) return { ok: false, reason: 'expired' };
  return { ok: true, claims };
}
