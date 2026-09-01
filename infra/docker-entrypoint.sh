#!/bin/sh
# SprintWire container entrypoint.
#
# POSIX sh on purpose — the runtime image is alpine, which has busybox ash and
# no bash. Keep it that way.
#
# Responsibilities, in order:
#   1. refuse to start with a half-configured environment (fail loud, fail early)
#   2. run database migrations (PROJECT.md §13: "migrations run automatically")
#   3. exec the server as PID 1's only child so signals work
set -eu

log() { printf '[sprintwire] %s\n' "$*"; }
err() { printf '[sprintwire] ERROR: %s\n' "$*" >&2; }

die() {
  err "$1"
  if [ "$#" -gt 1 ]; then
    shift
    printf '[sprintwire]        %s\n' "$@" >&2
  fi
  exit 1
}

# --- 1. configuration sanity ------------------------------------------------
missing=''
for var in DATABASE_URL VALKEY_URL BETTER_AUTH_SECRET ENCRYPTION_MASTER_KEY; do
  eval "value=\${$var:-}"
  if [ -z "$value" ]; then
    missing="$missing $var"
  fi
done

if [ -n "$missing" ]; then
  die "required environment variables are not set:$missing" \
      "The container was started without a complete .env file." \
      "Fix: run ./install.sh in the directory holding docker-compose.yml," \
      "     or copy .env.example to .env and fill in every AUTO-GENERATED value."
fi

# --- 2. migrations ----------------------------------------------------------
# Set SPRINTWIRE_SKIP_MIGRATIONS=true to start without touching the schema —
# useful when rolling a second app replica that must not race the first.
case "${SPRINTWIRE_SKIP_MIGRATIONS:-false}" in
  1|true|TRUE|yes|YES)
    log "SPRINTWIRE_SKIP_MIGRATIONS is set — skipping database migrations."
    ;;
  *)
    if [ -f /app/packages/db/dist/migrate.js ]; then
      log "Running database migrations..."
      # Migrations need DDL, which the application role deliberately does not
      # have — it is a non-superuser member of sprintwire_app so that row-level
      # security actually applies to it. So this one step runs as the owner,
      # and only this step. Falls back to DATABASE_URL for setups that have not
      # split the two.
      if ! DATABASE_URL="${MIGRATION_DATABASE_URL:-$DATABASE_URL}" \
           node /app/packages/db/dist/migrate.js; then
        die "database migrations failed." \
            "The server was not started, so your data is untouched." \
            "Fix: check 'docker compose logs postgres' for the underlying error." \
            "     If you just upgraded, restore the previous image tag in .env" \
            "     (SPRINTWIRE_VERSION) and open an issue with this log."
      fi
      log "Migrations complete."
    else
      log "No migration bundle found at packages/db/dist/migrate.js — skipping."
    fi
    ;;
esac

# --- 3. hand off ------------------------------------------------------------
log "Starting SprintWire (${SPRINTWIRE_VERSION:-local}) on ${HOST:-0.0.0.0}:${PORT:-3000}"
exec "$@"
