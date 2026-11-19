import { type RedeemInvitationInput, readClientIp, redeemInvitation } from '@stoop/auth';
import { AppError } from '@stoop/shared';

import type { Services } from '../services.js';
import { type RouteHandler, json, readJson } from './respond.js';

const STATUS: Partial<Record<string, number>> = {
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  CONFLICT: 409,
  VALIDATION_FAILED: 400,
};

/**
 * `POST /api/invitations/redeem`: redeem an invitation as a brand-new account.
 *
 * Not GoTrue's sign-up, which is off on an install with no mail, and outside
 * tRPC because tRPC's limiter keys on a signed-in user and this caller has no
 * account yet. So it takes the same per-address budget as sign-in instead: the
 * token is 256 bits and cannot be guessed, but an endpoint that creates
 * accounts should not be free to hammer. See `redeemInvitation` for why the
 * invitation counts as verification.
 */
export function redeemInvitationRoute(services: Services): RouteHandler {
  return async (request, { ip, log }) => {
    const address = readClientIp(request.headers) ?? ip ?? 'unknown';
    const verdict = await services.attempts.check(`invitation_redeem:${address}`);
    if (!verdict.allowed) {
      return json(
        429,
        { error: 'Too many attempts. Wait a minute and try again.' },
        { 'retry-after': String(verdict.retryAfter) },
      );
    }

    if (!services.signIn) {
      return json(503, { error: 'Sign-in is not set up on this server.' });
    }

    try {
      const result = await redeemInvitation(
        services.db,
        services.signIn.admin,
        (await readJson(request)) as RedeemInvitationInput,
      );
      return json(201, result);
    } catch (error) {
      if (error instanceof AppError) {
        return json(STATUS[error.code] ?? 500, { error: error.message });
      }
      log.error({ err: error }, 'invitation redeem failed');
      return json(500, { error: 'That invitation could not be used.' });
    }
  };
}
