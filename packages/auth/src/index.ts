/**
 * `@stoop/auth` — identity for Stoop.
 *
 * ```ts
 * import { createAuth, resolveActor, betterAuthSessionResolver } from '@stoop/auth';
 * ```
 *
 * This package authenticates. It does not authorize: role checks live in
 * `@stoop/shared` and are enforced by `@stoop/api`, the single choke
 * point (docs/PROJECT.md §4). The one exception is the last-owner invariant in
 * `organization.ts`, which is a data-integrity rule rather than a permission.
 */

export {
  COOKIE_PREFIX,
  SESSION_COOKIE_CACHE_SECONDS,
  SESSION_EXPIRY_SECONDS,
  SESSION_UPDATE_AGE_SECONDS,
  VERIFICATION_TOKEN_TTL_SECONDS,
  type Auth,
  type AuthEnv,
  type AuthEnvSource,
  type CreateAuthOptions,
  type SendAuthEmail,
  authEnvSchema,
  createAuth,
  readAuthEnv,
  resolveSocialProviders,
} from './auth.js';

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
  AuthAttemptLimiter,
  type CookieSession,
  type CookieSessionResolver,
  type CredentialKind,
  type ResolveActorDeps,
  type ResolvedActor,
  betterAuthSessionResolver,
  readBearerToken,
  readClientIp,
  readRequestInfo,
  resolveActor,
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
