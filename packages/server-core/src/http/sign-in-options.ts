import type { Services } from '../services.js';
import { signInOptions } from '../sign-in.js';
import { type RouteHandler, json } from './respond.js';

/**
 * `GET /api/sign-in/options`: which of the email-based sign-in screens this
 * install can offer. Public, because it says nothing about any account.
 */
export function signInOptionsRoute(services: Services): RouteHandler {
  const options = signInOptions(services.signIn, services.mailer !== undefined);
  return async () => json(200, options, { 'cache-control': 'no-store' });
}
