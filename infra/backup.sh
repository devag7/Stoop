#!/usr/bin/env bash
#
# SprintWire backup.
#
#   ./backup.sh
#
# Produces one self-contained, timestamped tarball in ./backups containing
# everything needed to rebuild this install from nothing:
#
#   postgres.dump   pg_dump custom format (compressed, parallel-restorable)
#   objects/        every file in the MinIO bucket
#   env             a copy of .env
#   manifest.txt    versions, sizes, and the exact restore command
#
# Runs against a LIVE install. pg_dump takes a consistent snapshot, so no
# downtime is required. Objects are mirrored a moment later, so a file uploaded
# during the run may or may not be included — the database row referencing it
# always is, so the worst case is one broken attachment link, never corruption.
#
# THE ARCHIVE CONTAINS YOUR SECRETS. It includes .env, which holds every
# database password and ENCRYPTION_MASTER_KEY. The file is written mode 0600.
# Treat a copy of it exactly like a copy of your production credentials.
# It is included on purpose: without ENCRYPTION_MASTER_KEY, restored AI
# provider keys are permanently undecryptable.
#
# RETENTION
#   Retention is by COUNT, not by age: the newest ${BACKUP_KEEP} archives are
#   kept and older ones are deleted. Count-based retention is predictable no
#   matter how often the script runs — a paused cron job cannot silently expire
#   your only backup. Default is 14. Set BACKUP_KEEP in .env, or 0 to disable
#   pruning entirely.
#
#   Nothing here copies the archive off this machine, and a backup on the same
#   disk as the data is not a backup. Ship ./backups somewhere else:
#     rsync -a --delete ./backups/ backup-host:/srv/sprintwire-backups/
#
# CRON (daily at 03:30, log kept)
#   30 3 * * * cd /home/you/sprintwire && ./backup.sh >> backup.log 2>&1
#
# Environment:
#   SPRINTWIRE_DIR   install directory      (default: the script's own directory)
#   BACKUP_DIR       where to write         (default: $SPRINTWIRE_DIR/backups)
#   BACKUP_KEEP      archives to retain     (default: from .env, else 14)

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
INSTALL_DIR="${SPRINTWIRE_DIR:-$SCRIPT_DIR}"
BACKUP_DIR="${BACKUP_DIR:-${INSTALL_DIR}/backups}"

TIMESTAMP=$(date -u '+%Y%m%d-%H%M%S')
ARCHIVE="${BACKUP_DIR}/sprintwire-${TIMESTAMP}.tar.gz"
STAGING=""

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$(printf '\033[0m'); C_BOLD=$(printf '\033[1m')
  C_RED=$(printf '\033[31m'); C_GREEN=$(printf '\033[32m'); C_YELLOW=$(printf '\033[33m')
else
  C_RESET=''; C_BOLD=''; C_RED=''; C_GREEN=''; C_YELLOW=''
fi

log()  { printf '[%s] %s\n' "$(date -u '+%H:%M:%S')" "$*"; }
warn() { printf '[%s] %s!%s %s\n' "$(date -u '+%H:%M:%S')" "$C_YELLOW" "$C_RESET" "$*" >&2; }

die() {
  printf '\n%s%sBackup failed.%s\n\n' "$C_RED" "$C_BOLD" "$C_RESET" >&2
  printf '  %sProblem:%s %s\n' "$C_BOLD" "$C_RESET" "$1" >&2
  shift
  if [ "$#" -gt 0 ]; then
    printf '\n  %sFix:%s\n' "$C_BOLD" "$C_RESET" >&2
    for line in "$@"; do printf '    %s\n' "$line" >&2; done
  fi
  printf '\n  No archive was written. Your data is untouched.\n\n' >&2
  exit 1
}

cleanup() {
  if [ -n "$STAGING" ] && [ -d "$STAGING" ]; then
    rm -rf "$STAGING"
  fi
  # Best effort: remove the temporary mirror inside the MinIO container.
  dc exec -T minio rm -rf /tmp/sprintwire-objects >/dev/null 2>&1 || true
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
  value=$(grep -E "^${1}=" "${INSTALL_DIR}/.env" 2>/dev/null | head -n1 || true)
  value=${value#*=}
  if [ -z "$value" ]; then printf '%s' "$2"; else printf '%s' "$value"; fi
}

# -----------------------------------------------------------------------------
# Preflight
# -----------------------------------------------------------------------------
[ -f "${INSTALL_DIR}/docker-compose.yml" ] || die \
  "no docker-compose.yml in ${INSTALL_DIR}" \
  "Run this script from your SprintWire install directory, or point it at one:" \
  "  SPRINTWIRE_DIR=/path/to/sprintwire ./backup.sh"

[ -f "${INSTALL_DIR}/.env" ] || die \
  "no .env in ${INSTALL_DIR}" \
  "Without it the credentials for Postgres and MinIO are unknown." \
  "If this is a fresh machine, run ./install.sh first."

command -v docker >/dev/null 2>&1 || die \
  "docker is not on your PATH" \
  "Backups run through the containers, so Docker must be available." \
  "If this runs from cron, cron's PATH is minimal — use an absolute path:" \
  "  30 3 * * * cd ${INSTALL_DIR} && PATH=/usr/local/bin:/usr/bin:/bin ./backup.sh"

POSTGRES_USER=$(env_get POSTGRES_USER sprintwire)
POSTGRES_DB=$(env_get POSTGRES_DB sprintwire)
S3_BUCKET=$(env_get S3_BUCKET sprintwire)
KEEP=${BACKUP_KEEP:-$(env_get BACKUP_KEEP 14)}

case "$KEEP" in
  ''|*[!0-9]*) die "BACKUP_KEEP must be a whole number, got '${KEEP}'" \
                   "Set it in ${INSTALL_DIR}/.env, e.g. BACKUP_KEEP=14" \
                   "Use 0 to keep every archive forever." ;;
esac

if [ "$(dc ps --status running --services 2>/dev/null | grep -c '^postgres$' || true)" -eq 0 ]; then
  die "the postgres container is not running" \
      "Start the stack first:" \
      "  cd ${INSTALL_DIR} && docker compose up -d" \
      "Then re-run this script."
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

STAGING=$(mktemp -d "${BACKUP_DIR}/.staging-${TIMESTAMP}.XXXXXX") || die \
  "could not create a staging directory in ${BACKUP_DIR}" \
  "Check that the filesystem is writable and not full:  df -h ${BACKUP_DIR}"
chmod 700 "$STAGING"

printf '\n%s%sSprintWire backup%s  %s\n\n' "$C_BOLD" "$C_GREEN" "$C_RESET" "$TIMESTAMP"

# -----------------------------------------------------------------------------
# 1. PostgreSQL
# -----------------------------------------------------------------------------
log "Dumping database '${POSTGRES_DB}'..."
# -Fc  custom format: compressed, and pg_restore can be selective and parallel.
# -Z6  a sane speed/size tradeoff on a 2 vCPU host.
if ! dc exec -T postgres pg_dump \
      --username="$POSTGRES_USER" \
      --dbname="$POSTGRES_DB" \
      --format=custom \
      --compress=6 \
      --no-owner \
      --no-privileges \
      > "${STAGING}/postgres.dump"; then
  die "pg_dump failed" \
      "Check the database container:" \
      "  cd ${INSTALL_DIR} && docker compose logs --tail 50 postgres" \
      "Verify the credentials in .env still match the running database:" \
      "  docker compose exec postgres psql -U ${POSTGRES_USER} -d ${POSTGRES_DB} -c 'select 1'"
fi

if [ ! -s "${STAGING}/postgres.dump" ]; then
  die "pg_dump produced an empty file" \
      "This should never happen against a healthy database." \
      "Check disk space on this host:  df -h ${BACKUP_DIR}"
fi
log "Database dumped ($(du -h "${STAGING}/postgres.dump" | awk '{print $1}'))."

# -----------------------------------------------------------------------------
# 2. MinIO objects
# -----------------------------------------------------------------------------
# `mc` ships inside the MinIO image, so this needs no fifth container and no
# tools on the host. Mirror to a temp path in the container, then pull it out
# with `docker compose cp`, which uses the Docker API rather than in-container
# tar (the MinIO image is minimal and has neither tar nor gzip).
log "Mirroring object storage bucket '${S3_BUCKET}'..."
mkdir -p "${STAGING}/objects"

# The bucket name is passed as $1 rather than interpolated into the script
# text, so a bucket name can never be read as shell syntax.
# shellcheck disable=SC2016  # $MINIO_ROOT_* must expand inside the container
if ! dc exec -T minio sh -c '
      set -e
      bucket="$1"
      mc alias set sw "http://127.0.0.1:9000" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
      rm -rf /tmp/sprintwire-objects
      mkdir -p /tmp/sprintwire-objects
      if mc ls "sw/${bucket}" >/dev/null 2>&1; then
        mc mirror --quiet --overwrite "sw/${bucket}" /tmp/sprintwire-objects >/dev/null
      else
        echo "bucket ${bucket} does not exist yet — nothing to mirror" >&2
      fi
    ' sh "$S3_BUCKET"; then
  die "could not mirror the MinIO bucket" \
      "Check the storage container:" \
      "  cd ${INSTALL_DIR} && docker compose logs --tail 50 minio" \
      "If the bucket genuinely does not exist yet (nothing has been uploaded)," \
      "the app creates it on first boot — start the app and retry."
fi

if ! dc cp "minio:/tmp/sprintwire-objects/." "${STAGING}/objects" >/dev/null 2>&1; then
  # An empty bucket means there is nothing to copy. That is not an error.
  warn "No objects to copy (the bucket is empty). Continuing."
fi

OBJECT_COUNT=$(find "${STAGING}/objects" -type f 2>/dev/null | wc -l | tr -d ' ')
log "Mirrored ${OBJECT_COUNT} object(s)."

# -----------------------------------------------------------------------------
# 3. Configuration
# -----------------------------------------------------------------------------
cp "${INSTALL_DIR}/.env" "${STAGING}/env"
chmod 600 "${STAGING}/env"
if [ -d "${INSTALL_DIR}/certs" ]; then
  mkdir -p "${STAGING}/certs"
  cp "${INSTALL_DIR}/certs/"* "${STAGING}/certs/" 2>/dev/null || true
fi
log "Configuration captured."

# -----------------------------------------------------------------------------
# 4. Manifest
# -----------------------------------------------------------------------------
{
  printf 'SprintWire backup\n'
  printf 'created_utc      %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  printf 'host             %s\n' "$(hostname 2>/dev/null || printf unknown)"
  printf 'install_dir      %s\n' "$INSTALL_DIR"
  printf 'app_image        %s:%s\n' "$(env_get SPRINTWIRE_IMAGE unknown)" "$(env_get SPRINTWIRE_VERSION unknown)"
  printf 'database         %s\n' "$POSTGRES_DB"
  printf 'bucket           %s\n' "$S3_BUCKET"
  printf 'objects          %s\n' "$OBJECT_COUNT"
  printf 'dump_bytes       %s\n' "$(wc -c < "${STAGING}/postgres.dump" | tr -d ' ')"
  printf 'postgres_version %s\n' "$(dc exec -T postgres postgres --version 2>/dev/null | tr -d '\r' || printf unknown)"
  printf '\n'
  printf 'Restore with:\n'
  printf '  cd %s && ./restore.sh %s\n' "$INSTALL_DIR" "$ARCHIVE"
} > "${STAGING}/manifest.txt"

# -----------------------------------------------------------------------------
# 5. Archive
# -----------------------------------------------------------------------------
log "Writing archive..."
# -C into the staging dir so paths inside the tarball are relative and flat.
if ! tar -czf "${ARCHIVE}.partial" -C "$STAGING" .; then
  rm -f "${ARCHIVE}.partial"
  die "could not write the archive" \
      "Most likely the disk is full:  df -h ${BACKUP_DIR}" \
      "The staged copy is discarded; your live data is untouched."
fi
mv "${ARCHIVE}.partial" "$ARCHIVE"
chmod 600 "$ARCHIVE"

ARCHIVE_SIZE=$(du -h "$ARCHIVE" | awk '{print $1}')

# -----------------------------------------------------------------------------
# 6. Retention
# -----------------------------------------------------------------------------
if [ "$KEEP" -gt 0 ]; then
  PRUNED=0
  # `ls -t` newest-first; keep the first $KEEP, delete the rest. No GNU-only
  # flags, and it behaves the same on macOS and Linux.
  # shellcheck disable=SC2012  # `find` cannot sort by mtime portably; these
  # filenames are generated by this script and contain no whitespace.
  OLD=$(ls -1t "${BACKUP_DIR}"/sprintwire-*.tar.gz 2>/dev/null | tail -n "+$((KEEP + 1))" || true)
  if [ -n "$OLD" ]; then
    printf '%s\n' "$OLD" | while IFS= read -r stale; do
      [ -n "$stale" ] || continue
      rm -f "$stale"
      printf '[%s] Pruned %s\n' "$(date -u '+%H:%M:%S')" "$(basename "$stale")"
    done
    PRUNED=$(printf '%s\n' "$OLD" | grep -c . || true)
  fi
  log "Retention: keeping newest ${KEEP} archive(s); pruned ${PRUNED}."
else
  log "Retention: BACKUP_KEEP=0, keeping every archive."
fi

printf '\n%s%s  Backup complete.%s\n\n' "$C_GREEN" "$C_BOLD" "$C_RESET"
printf '    Archive:  %s  (%s)\n' "$ARCHIVE" "$ARCHIVE_SIZE"
printf '    Contents: database dump, %s object(s), .env, TLS certs\n' "$OBJECT_COUNT"
printf '    Restore:  ./restore.sh %s\n' "$ARCHIVE"
printf '\n'
printf '    %sThis file contains your secrets and is mode 0600.%s\n' "$C_BOLD" "$C_RESET"
printf '    A backup that lives on the same disk as the data is not a backup —\n'
printf '    copy it off this host.\n\n'
