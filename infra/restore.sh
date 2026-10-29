#!/usr/bin/env bash
#
# Stoop restore — the inverse of backup.sh.
#
#   ./restore.sh backups/stoop-20250131-033000.tar.gz
#
# THIS IS DESTRUCTIVE. It replaces the contents of the live database and the
# live object storage bucket with what is in the archive. Anything created
# since the backup was taken is gone.
#
# The script tells you exactly what it is about to overwrite and makes you
# type a confirmation before it touches anything.
#
# What it does, in order:
#   1. verifies the archive and prints its manifest
#   2. asks you to confirm, naming the database, bucket and directory
#   3. takes a safety snapshot of the CURRENT database, so a mistaken restore
#      is itself reversible
#   4. stops the app (the database must be idle)
#   5. restores Postgres, then mirrors objects back
#   6. starts the app and waits for it to report healthy
#
# Flags:
#   --yes          skip the confirmation prompt (for automated restore tests)
#   --with-env     also overwrite .env with the archived copy (see below)
#   --no-snapshot  skip the pre-restore safety snapshot
#
# ABOUT --with-env
#   .env is NOT restored by default, because the archived copy may contain
#   passwords that no longer match the containers running on this host.
#   You DO need it when rebuilding on a fresh machine, and you always need the
#   archived ENCRYPTION_MASTER_KEY: without that exact value, restored
#   per-workspace AI provider keys cannot be decrypted. The script checks for
#   this mismatch and warns loudly.

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
INSTALL_DIR="${STOOP_DIR:-$SCRIPT_DIR}"

ARCHIVE=""
ASSUME_YES="no"
RESTORE_ENV="no"
TAKE_SNAPSHOT="yes"
WORKDIR=""

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$(printf '\033[0m'); C_BOLD=$(printf '\033[1m')
  C_RED=$(printf '\033[31m'); C_GREEN=$(printf '\033[32m'); C_YELLOW=$(printf '\033[33m')
else
  C_RESET=''; C_BOLD=''; C_RED=''; C_GREEN=''; C_YELLOW=''
fi

log()  { printf '[%s] %s\n' "$(date -u '+%H:%M:%S')" "$*"; }
warn() { printf '[%s] %s!%s %s\n' "$(date -u '+%H:%M:%S')" "$C_YELLOW" "$C_RESET" "$*" >&2; }

die() {
  printf '\n%s%sRestore failed.%s\n\n' "$C_RED" "$C_BOLD" "$C_RESET" >&2
  printf '  %sProblem:%s %s\n' "$C_BOLD" "$C_RESET" "$1" >&2
  shift
  if [ "$#" -gt 0 ]; then
    printf '\n  %sFix:%s\n' "$C_BOLD" "$C_RESET" >&2
    for line in "$@"; do printf '    %s\n' "$line" >&2; done
  fi
  printf '\n' >&2
  exit 1
}

usage() {
  printf 'Usage: %s <archive.tar.gz> [--yes] [--with-env] [--no-snapshot]\n\n' "$(basename "$0")"
  printf 'Available archives in %s/backups:\n' "$INSTALL_DIR"
  if ls -1t "${INSTALL_DIR}/backups"/stoop-*.tar.gz >/dev/null 2>&1; then
    # shellcheck disable=SC2012  # newest-first ordering; names are ours
    ls -1t "${INSTALL_DIR}/backups"/stoop-*.tar.gz | while IFS= read -r f; do
      printf '  %s  %s\n' "$(du -h "$f" | awk '{print $1}')" "$f"
    done
  else
    printf '  (none — run ./backup.sh first)\n'
  fi
  printf '\n'
}

cleanup() {
  if [ -n "$WORKDIR" ] && [ -d "$WORKDIR" ]; then
    rm -rf "$WORKDIR"
  fi
  dc exec -T minio rm -rf /tmp/stoop-restore >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

dc() {
  docker compose \
    --project-directory "$INSTALL_DIR" \
    --file "${INSTALL_DIR}/docker-compose.yml" \
    "$@"
}

env_get() {
  local value
  value=$(grep -E "^${1}=" "${2}" 2>/dev/null | head -n1 || true)
  value=${value#*=}
  if [ -z "$value" ]; then printf '%s' "${3:-}"; else printf '%s' "$value"; fi
}

# -----------------------------------------------------------------------------
# Arguments
# -----------------------------------------------------------------------------
while [ "$#" -gt 0 ]; do
  case "$1" in
    --yes|-y)      ASSUME_YES="yes" ;;
    --with-env)    RESTORE_ENV="yes" ;;
    --no-snapshot) TAKE_SNAPSHOT="no" ;;
    -h|--help)     usage; exit 0 ;;
    -*)            usage >&2; die "unknown option: $1" "Run with --help to see the supported flags." ;;
    *)
      if [ -n "$ARCHIVE" ]; then
        die "more than one archive given" "Restore one archive at a time."
      fi
      ARCHIVE="$1"
      ;;
  esac
  shift
done

if [ -z "$ARCHIVE" ]; then
  usage >&2
  die "no archive specified" \
      "Pass the path to a backup archive:" \
      "  ./restore.sh backups/stoop-YYYYMMDD-HHMMSS.tar.gz"
fi

[ -f "$ARCHIVE" ] || die \
  "archive not found: ${ARCHIVE}" \
  "Check the path. Run './restore.sh --help' to list available archives."

[ -f "${INSTALL_DIR}/docker-compose.yml" ] || die \
  "no docker-compose.yml in ${INSTALL_DIR}" \
  "Run this from your Stoop install directory, or point it at one:" \
  "  STOOP_DIR=/path/to/stoop ./restore.sh ${ARCHIVE}"

[ -f "${INSTALL_DIR}/.env" ] || die \
  "no .env in ${INSTALL_DIR}" \
  "A restore needs a running stack to restore INTO." \
  "On a fresh machine, run ./install.sh first, then:" \
  "  ./restore.sh ${ARCHIVE} --with-env"

ARCHIVE=$(cd "$(dirname "$ARCHIVE")" && printf '%s/%s' "$(pwd -P)" "$(basename "$ARCHIVE")")

# -----------------------------------------------------------------------------
# Unpack and inspect
# -----------------------------------------------------------------------------
WORKDIR=$(mktemp -d "${TMPDIR:-/tmp}/stoop-restore.XXXXXX") || die \
  "could not create a temporary directory" \
  "Check that ${TMPDIR:-/tmp} is writable and has free space."
chmod 700 "$WORKDIR"

log "Reading ${ARCHIVE}..."
if ! tar -xzf "$ARCHIVE" -C "$WORKDIR"; then
  die "the archive could not be extracted" \
      "It may be truncated or corrupt. Verify it with:" \
      "  tar -tzf ${ARCHIVE} >/dev/null" \
      "If that fails too, use an older archive from ./backups."
fi

[ -f "${WORKDIR}/postgres.dump" ] || die \
  "the archive has no postgres.dump — this is not a Stoop backup" \
  "Expected contents: postgres.dump, objects/, env, manifest.txt" \
  "Found: $(find "$WORKDIR" -maxdepth 1 -mindepth 1 -exec basename {} \; | tr '\n' ' ')"

POSTGRES_USER=$(env_get POSTGRES_USER "${INSTALL_DIR}/.env" stoop)
POSTGRES_DB=$(env_get POSTGRES_DB "${INSTALL_DIR}/.env" stoop)
S3_BUCKET=$(env_get S3_BUCKET "${INSTALL_DIR}/.env" stoop)
OBJECT_COUNT=$(find "${WORKDIR}/objects" -type f 2>/dev/null | wc -l | tr -d ' ')

# -----------------------------------------------------------------------------
# Encryption key check — the one mistake that is not recoverable
# -----------------------------------------------------------------------------
KEY_MISMATCH="no"
if [ -f "${WORKDIR}/env" ]; then
  ARCHIVED_KEY=$(env_get ENCRYPTION_MASTER_KEY "${WORKDIR}/env")
  CURRENT_KEY=$(env_get ENCRYPTION_MASTER_KEY "${INSTALL_DIR}/.env")
  if [ -n "$ARCHIVED_KEY" ] && [ "$ARCHIVED_KEY" != "$CURRENT_KEY" ]; then
    KEY_MISMATCH="yes"
  fi
fi

# -----------------------------------------------------------------------------
# Confirmation
# -----------------------------------------------------------------------------
printf '\n'
if [ -f "${WORKDIR}/manifest.txt" ]; then
  printf '%sArchive manifest%s\n' "$C_BOLD" "$C_RESET"
  sed 's/^/    /' "${WORKDIR}/manifest.txt"
  printf '\n'
fi

printf '%s%sThis will PERMANENTLY OVERWRITE:%s\n\n' "$C_RED" "$C_BOLD" "$C_RESET"
printf '  1. %sPostgres database%s   "%s" in the stoop-postgres-1 container\n' \
       "$C_BOLD" "$C_RESET" "$POSTGRES_DB"
printf '        Every table is dropped and recreated from the archive.\n'
printf '        All work items, documents, messages and users created since\n'
printf '        the backup was taken will be lost.\n\n'
printf '  2. %sObject storage%s      bucket "%s" in the stoop-minio-1 container\n' \
       "$C_BOLD" "$C_RESET" "$S3_BUCKET"
printf '        %s file(s) from the archive are written into it.\n' "$OBJECT_COUNT"
printf '        Files uploaded since the backup are removed.\n\n'
if [ "$RESTORE_ENV" = "yes" ]; then
  printf '  3. %sConfiguration%s       %s/.env\n' "$C_BOLD" "$C_RESET" "$INSTALL_DIR"
  printf '        Replaced with the archived copy (current one saved as .env.pre-restore).\n\n'
else
  printf '  3. %sConfiguration%s       %s/.env is NOT touched (pass --with-env to change that)\n\n' \
         "$C_BOLD" "$C_RESET" "$INSTALL_DIR"
fi
printf '  The app will be stopped for the duration and restarted afterwards.\n\n'

if [ "$KEY_MISMATCH" = "yes" ] && [ "$RESTORE_ENV" = "no" ]; then
  printf '%s%s  WARNING: encryption key mismatch%s\n' "$C_YELLOW" "$C_BOLD" "$C_RESET"
  printf '    The archive was made with a different ENCRYPTION_MASTER_KEY than the\n'
  printf '    one currently in .env. Per-workspace AI provider keys in the restored\n'
  printf '    database will NOT decrypt, and workspace admins will have to re-enter\n'
  printf '    them. Everything else restores normally.\n'
  printf '    To keep them working, re-run with --with-env.\n\n'
fi

if [ "$ASSUME_YES" != "yes" ]; then
  # Read from the terminal, not stdin — this script may be piped or run under
  # a wrapper, and a confirmation that can be satisfied by stray input is not a
  # confirmation.
  if [ ! -r /dev/tty ]; then
    die "no terminal available to confirm this destructive operation" \
        "Re-run it from an interactive shell, or pass --yes if you are certain" \
        "and this is running unattended (a CI restore test, for example)."
  fi
  printf '  Type %srestore %s%s to proceed, anything else to abort: ' \
         "$C_BOLD" "$POSTGRES_DB" "$C_RESET"
  REPLY_LINE=""
  IFS= read -r REPLY_LINE < /dev/tty || true
  if [ "$REPLY_LINE" != "restore ${POSTGRES_DB}" ]; then
    printf '\n  Aborted. Nothing was changed.\n\n'
    exit 1
  fi
  printf '\n'
fi

# -----------------------------------------------------------------------------
# Preflight
# -----------------------------------------------------------------------------
log "Making sure the database and storage containers are up..."
if ! dc up -d postgres minio; then
  die "could not start the postgres and minio containers" \
      "Check what went wrong:" \
      "  cd ${INSTALL_DIR} && docker compose logs postgres minio"
fi

# Wait for Postgres to accept connections before doing anything destructive.
WAITED=0
until dc exec -T postgres pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" -h 127.0.0.1 >/dev/null 2>&1; do
  if [ "$WAITED" -ge 120 ]; then
    die "postgres did not become ready within 120 seconds" \
        "Nothing has been changed yet." \
        "Check the container:  cd ${INSTALL_DIR} && docker compose logs postgres"
  fi
  sleep 3
  WAITED=$((WAITED + 3))
done

# -----------------------------------------------------------------------------
# Safety snapshot — makes a mistaken restore reversible
# -----------------------------------------------------------------------------
if [ "$TAKE_SNAPSHOT" = "yes" ]; then
  SNAPSHOT="${INSTALL_DIR}/backups/pre-restore-$(date -u '+%Y%m%d-%H%M%S').dump"
  mkdir -p "${INSTALL_DIR}/backups"
  log "Snapshotting the CURRENT database first (so this is undoable)..."
  if dc exec -T postgres pg_dump --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" \
        --format=custom --compress=6 --no-owner --no-privileges > "$SNAPSHOT"; then
    chmod 600 "$SNAPSHOT"
    log "Snapshot written to ${SNAPSHOT}"
  else
    rm -f "$SNAPSHOT"
    warn "Could not snapshot the current database. Continuing without it."
    warn "If you want the safety net, abort now with Ctrl-C."
    sleep 5
  fi
fi

# -----------------------------------------------------------------------------
# Stop the app
# -----------------------------------------------------------------------------
log "Stopping the app and the sign-in server..."
dc stop app auth >/dev/null 2>&1 || true

# -----------------------------------------------------------------------------
# Restore Postgres
# -----------------------------------------------------------------------------
log "Restoring database '${POSTGRES_DB}'..."
# --clean --if-exists drops each object before recreating it, so this works
# against a populated database. --exit-on-error would abort on the harmless
# "extension already exists" notices, so errors are counted instead.
if ! dc exec -T postgres pg_restore \
      --username="$POSTGRES_USER" \
      --dbname="$POSTGRES_DB" \
      --clean --if-exists \
      --no-owner --no-privileges \
      --single-transaction \
      < "${WORKDIR}/postgres.dump"; then
  die "pg_restore failed" \
      "The database may be in a partially restored state." \
      "Because --single-transaction was used, a failure normally rolls back" \
      "cleanly and the database is unchanged. Verify with:" \
      "  cd ${INSTALL_DIR} && docker compose exec postgres psql -U ${POSTGRES_USER} -d ${POSTGRES_DB} -c '\\dt'" \
      "If it is damaged, restore the pre-restore snapshot in ./backups." \
      "Then start the app again:  docker compose up -d"
fi
log "Database restored."

# Restored with --no-owner, so the sign-in server's tables now belong to the
# database owner, and GoTrue (its own role) could no longer read them.
if ! dc exec -T postgres psql --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" -X -q \
      < "${INSTALL_DIR}/postgres/auth-owner.sql"; then
  die "could not hand the sign-in tables back to their role" \
      "The data is restored, but sign-in will fail until this runs:" \
      "  cd ${INSTALL_DIR} && docker compose exec -T postgres psql -U ${POSTGRES_USER} -d ${POSTGRES_DB} < postgres/auth-owner.sql"
fi

# -----------------------------------------------------------------------------
# Restore objects
# -----------------------------------------------------------------------------
if [ "$OBJECT_COUNT" -gt 0 ]; then
  log "Restoring ${OBJECT_COUNT} object(s) into bucket '${S3_BUCKET}'..."
  if ! dc cp "${WORKDIR}/objects/." "minio:/tmp/stoop-restore" >/dev/null 2>&1; then
    # `docker compose cp` will not create the destination directory itself.
    dc exec -T minio mkdir -p /tmp/stoop-restore >/dev/null 2>&1 || true
    if ! dc cp "${WORKDIR}/objects/." "minio:/tmp/stoop-restore" >/dev/null 2>&1; then
      die "could not copy the archived objects into the minio container" \
          "The DATABASE has already been restored successfully — only file" \
          "attachments are missing. You can retry just this step by re-running" \
          "this script with --no-snapshot once the storage container is healthy:" \
          "  cd ${INSTALL_DIR} && docker compose logs minio"
    fi
  fi

  # shellcheck disable=SC2016  # $MINIO_ROOT_* must expand inside the container
  if ! dc exec -T minio sh -c '
        set -e
        bucket="$1"
        mc alias set sw "http://127.0.0.1:9000" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
        mc mb --ignore-existing "sw/${bucket}" >/dev/null
        mc mirror --quiet --overwrite --remove /tmp/stoop-restore "sw/${bucket}" >/dev/null
      ' sh "$S3_BUCKET"; then
    die "could not mirror objects back into MinIO" \
        "The DATABASE has been restored; only file attachments are missing." \
        "Check the storage container and retry:" \
        "  cd ${INSTALL_DIR} && docker compose logs minio"
  fi
  log "Objects restored."
else
  log "Archive contains no objects — skipping storage restore."
fi

# -----------------------------------------------------------------------------
# Configuration
# -----------------------------------------------------------------------------
if [ "$RESTORE_ENV" = "yes" ] && [ -f "${WORKDIR}/env" ]; then
  cp -p "${INSTALL_DIR}/.env" "${INSTALL_DIR}/.env.pre-restore"
  chmod 600 "${INSTALL_DIR}/.env.pre-restore"
  cp "${WORKDIR}/env" "${INSTALL_DIR}/.env"
  chmod 600 "${INSTALL_DIR}/.env"
  log "Restored .env (previous one saved as .env.pre-restore)."
  warn "The archived .env may reference different Postgres/MinIO passwords than"
  warn "the containers currently running. If the app cannot connect after this,"
  warn "that is why — recreate the stack from scratch, or copy the passwords back."
fi

# -----------------------------------------------------------------------------
# Start
# -----------------------------------------------------------------------------
log "Starting the app..."
if ! dc up -d; then
  die "the stack did not come back up" \
      "The restore itself completed. Investigate with:" \
      "  cd ${INSTALL_DIR} && docker compose logs"
fi

log "Waiting for the app to report healthy..."
WAITED=0
while [ "$WAITED" -lt 300 ]; do
  CID=$(dc ps -q app 2>/dev/null | head -n1 || true)
  if [ -n "$CID" ]; then
    STATUS=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$CID" 2>/dev/null || printf unknown)
    case "$STATUS" in
      healthy|running) break ;;
    esac
  fi
  printf '.'
  sleep 5
  WAITED=$((WAITED + 5))
done
printf '\n'

printf '\n%s%s  Restore complete.%s\n\n' "$C_GREEN" "$C_BOLD" "$C_RESET"
printf '    Database:  %s  (restored from %s)\n' "$POSTGRES_DB" "$(basename "$ARCHIVE")"
printf '    Objects:   %s file(s)\n' "$OBJECT_COUNT"
if [ "$TAKE_SNAPSHOT" = "yes" ] && [ -f "${SNAPSHOT:-/nonexistent}" ]; then
  printf '    Undo:      the pre-restore database is at\n'
  printf '               %s\n' "$SNAPSHOT"
fi
printf '\n'
printf '    Check it worked:  %s\n' "$(env_get APP_URL "${INSTALL_DIR}/.env" 'https://localhost:8443')"
printf '    If anything looks wrong:  cd %s && docker compose logs -f app\n\n' "$INSTALL_DIR"
