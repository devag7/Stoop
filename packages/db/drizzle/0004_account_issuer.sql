-- `accounts` was missing the column better-auth writes on every sign-up.
--
-- better-auth 1.7.2 treats an account's identity as `(issuer, account_id)`, not
-- `(provider_id, account_id)`. The issuer is an OIDC provider's `iss` claim, or
-- a synthetic stand-in when the provider has none:
--
--   local:credential          email + password
--   local:oauth:<provider_id> an OAuth provider with no issuer of its own
--
-- Without the column every `sign-up/email` failed with `column "issuer" of
-- relation "accounts" does not exist` — a 500 on the first screen of the
-- product. The Drizzle model and this migration had both missed it, so nothing
-- in the build or the unit suite could see the gap; only the end-to-end suite,
-- which exercises real sign-up against a real database, ever hit it.
-- `packages/auth/src/schema-drift.test.ts` now fails for the whole class.
--
-- The column is added nullable, backfilled, and only then made NOT NULL: an
-- upgrade runs this against a table that already has rows, and drizzle-kit's
-- generated form (`ADD COLUMN ... NOT NULL` in one step) would abort on any
-- installation with a single account in it.
--
-- The backfill reproduces better-auth's own derivation. It URL-encodes the
-- provider id, which for every provider SprintWire registers (`credential`,
-- `github`, `google`) is the identity function; a provider id containing a
-- character that needs encoding would need this revisited.
--
-- Replacing the unique index is the point rather than a side effect. Keying on
-- `provider_id` cannot represent one provider id fronting several issuers —
-- the multi-tenant OIDC case — where two distinct people can legitimately carry
-- the same subject.

ALTER TABLE "accounts" ADD COLUMN "issuer" text;--> statement-breakpoint

UPDATE "accounts"
   SET "issuer" = CASE
     WHEN "provider_id" = 'credential' THEN 'local:credential'
     ELSE 'local:oauth:' || "provider_id"
   END
 WHERE "issuer" IS NULL;--> statement-breakpoint

ALTER TABLE "accounts" ALTER COLUMN "issuer" SET NOT NULL;--> statement-breakpoint

DROP INDEX IF EXISTS "accounts_provider_account_uq";--> statement-breakpoint

CREATE UNIQUE INDEX "accounts_issuer_account_uq" ON "accounts" USING btree ("issuer","account_id");
