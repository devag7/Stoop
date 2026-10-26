/**
 * Razorpay's two signatures.
 *
 * 1. Webhooks: `X-Razorpay-Signature` is hex HMAC-SHA256 of the raw request
 *    body, keyed with the webhook secret set in the Razorpay dashboard. The raw
 *    body — re-serialising parsed JSON changes whitespace and breaks the check.
 * 2. Checkout: after a customer authorises a subscription, the browser receives
 *    `razorpay_payment_id`, `razorpay_subscription_id` and `razorpay_signature`,
 *    an HMAC of `payment_id|subscription_id` keyed with the API key secret.
 *    Checking it tells us the browser is not making up a success.
 *
 * Neither is trusted for *state*. The plan a workspace has comes only from
 * webhooks and from fetching the subscription from Razorpay; the checkout
 * signature only decides whether to show "payment received, activating…".
 *
 * WebCrypto, so it runs on Node and on Vercel alike.
 */

const encoder = new TextEncoder();

function fromHex(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

async function hmacMatches(
  secret: string,
  message: string,
  signatureHex: string,
): Promise<boolean> {
  if (!secret) return false;
  const signature = fromHex(signatureHex.trim());
  if (!signature || signature.length !== 32) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  // `verify` compares in constant time; comparing hex strings would not.
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(message));
}

/** Webhook: the raw body exactly as received, and the `X-Razorpay-Signature` header. */
export function verifyWebhookSignature(
  webhookSecret: string,
  rawBody: string,
  signature: string | null | undefined,
): Promise<boolean> {
  if (!signature) return Promise.resolve(false);
  return hmacMatches(webhookSecret, rawBody, signature);
}

/** Checkout: what the browser hands back after the customer authorises a subscription. */
export function verifyCheckoutSignature(
  keySecret: string,
  response: { paymentId: string; subscriptionId: string; signature: string },
): Promise<boolean> {
  return hmacMatches(
    keySecret,
    `${response.paymentId}|${response.subscriptionId}`,
    response.signature,
  );
}

/** For tests and fixtures: the signature Razorpay would send. */
export async function signForTests(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}
