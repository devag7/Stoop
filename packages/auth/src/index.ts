/**
 * `@stoop/auth` — identity for Stoop.
 *
 * ```ts
 * import { resolveActor, supabaseCookieReader } from '@stoop/auth';
 * ```
 *
 * This package authenticates. It does not authorize: role checks live in
 * `@stoop/shared` and are enforced by `@stoop/api`, the single choke
 * point (docs/PROJECT.md §4). The one exception is the last-owner invariant in
 * `organization.ts`, which is a data-integrity rule rather than a permission.
 */

export {
  API_TOKEN_PREFIX,
  API_TOKEN_SUMMARY_COLUMNS,
  type ApiTokenRejection,
  type ApiTokenSummary,
  type ApiTokenVerification,
  type CreateApiTokenInput,
  type CreateApiTokenResult,
  type GeneratedApiToken,
  type StoredApiToken,
  type VerifyApiTokenOptions,
  constantTimeEquals,
  createApiToken,
  createApiTokenSchema,
  evaluateApiToken,
  generateApiToken,
  hashApiToken,
  listApiTokens,
  looksLikeApiToken,
  revokeApiToken,
  touchApiToken,
  verifyApiToken,
} from './api-tokens.js';

export {
  INVITATION_TTL_MS,
  type AcceptInvitationInput,
  type ChangeMemberRoleInput,
  type DeactivateMemberInput,
  type InvitationSummary,
  type InviteMemberInput,
  type InviteMemberResult,
  acceptInvitation,
  acceptInvitationSchema,
  changeMemberRole,
  changeMemberRoleSchema,
  deactivateMember,
  deactivateMemberSchema,
  hashInvitationToken,
  inviteMember,
  inviteMemberSchema,
  lastOwnerError,
  revokeInvitation,
} from './organization.js';

export {
  APPROVAL_HEADER,
  type AttemptLimiter,
  AuthAttemptLimiter,
  type CredentialKind,
  type ResolveActorDeps,
  type ResolvedActor,
  readBearerToken,
  readClientIp,
  readRequestInfo,
  resolveActor,
  resolveTicketPrincipal,
} from './session.js';

export {
  type FirstOwnerInput,
  createFirstOwner,
  firstOwnerSchema,
  needsFirstOwner,
  setupToken,
  setupTokenMatches,
} from './setup.js';

export {
  STOOP_AUTH_COOKIE,
  type SupabaseClaims,
  type SupabaseCookieReader,
  type SupabaseVerifier,
  accessTokenFromCookies,
  createSupabaseVerifier,
  supabaseCookieReader,
} from './supabase.js';

export {
  PASSWORD_LENGTH,
  type RedeemInvitationInput,
  redeemInvitation,
  redeemInvitationSchema,
} from './redeem.js';
