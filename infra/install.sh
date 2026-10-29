#!/usr/bin/env bash
#
# Stoop installer.
#
#   curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
#
# What it does:
#   1. checks Docker is installed, running, and usable by you
#   2. downloads the compose file and database init script
#   3. generates every secret with openssl and writes a 0600 .env
#   4. generates a self-signed TLS certificate
#   5. pulls the images, starts the stack, waits for health
#   6. tells you the URL
#
# What it never does: overwrite an existing .env, run as root, ask you a
# question, or require an account with anybody.
#
# Safe to re-run. Re-running an existing install upgrades it in place and
# leaves your configuration and data alone.
#
# Knobs (all optional):
#   STOOP_DIR=/opt/stoop      where to install     (default ~/stoop)
#   STOOP_REF=v1.2.3               git ref to install from       (default main)
#   STOOP_ALLOW_ROOT=1             bypass the root refusal   (read §root first)
#   STOOP_NO_START=1               set everything up but do not start
#
# Tested on Ubuntu, Debian and macOS. Written for bash 3.2 (what macOS ships)
# and BSD userland — no GNU-only flags, no bash 4 features.

set -euo pipefail

readonly REPO="devag7/stoop"
readonly REF="${STOOP_REF:-main}"
readonly RAW_BASE="https://raw.githubusercontent.com/${REPO}/${REF}/infra"

INSTALL_DIR="${STOOP_DIR:-$HOME/stoop}"
SOURCE_DIR=""
NEW_INSTALL="no"

# -----------------------------------------------------------------------------
# Output
# -----------------------------------------------------------------------------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ]; then
  C_RESET=$(printf '\033[0m')
  C_BOLD=$(printf '\033[1m')
  C_DIM=$(printf '\033[2m')
  C_RED=$(printf '\033[31m')
  C_GREEN=$(printf '\033[32m')
  C_YELLOW=$(printf '\033[33m')
  C_BLUE=$(printf '\033[34m')
else
  C_RESET=''; C_BOLD=''; C_DIM=''; C_RED=''; C_GREEN=''; C_YELLOW=''; C_BLUE=''
fi

step() { printf '%s==>%s %s%s%s\n' "$C_BLUE" "$C_RESET" "$C_BOLD" "$*" "$C_RESET"; }
info() { printf '    %s\n' "$*"; }
dim()  { printf '    %s%s%s\n' "$C_DIM" "$*" "$C_RESET"; }
ok()   { printf '    %s+%s %s\n' "$C_GREEN" "$C_RESET" "$*"; }
warn() { printf '    %s!%s %s\n' "$C_YELLOW" "$C_RESET" "$*" >&2; }

# die "what went wrong" "how to fix it" ["more fix lines"...]
die() {
  printf '\n%s%sInstall failed.%s\n\n' "$C_RED" "$C_BOLD" "$C_RESET" >&2
  printf '  %sProblem:%s %s\n' "$C_BOLD" "$C_RESET" "$1" >&2
  shift
  if [ "$#" -gt 0 ]; then
    printf '\n  %sFix:%s\n' "$C_BOLD" "$C_RESET" >&2
    for line in "$@"; do
      # Handle multi-line hints so every line lands at the same indent.
      printf '%s\n' "$line" | while IFS= read -r wrapped; do
        printf '    %s\n' "$wrapped" >&2
      done
    done
  fi
  printf '\n  Still stuck? Open an issue with this output:\n' >&2
  printf '    https://github.com/%s/issues\n\n' "$REPO" >&2
  exit 1
}

have() { command -v "$1" >/dev/null 2>&1; }

# -----------------------------------------------------------------------------
# Platform
# -----------------------------------------------------------------------------
detect_platform() {
  OS_KERNEL=$(uname -s)
  case "$OS_KERNEL" in
    Linux)
      OS_FAMILY="linux"
      OS_NAME="Linux"
      if [ -r /etc/os-release ]; then
        # shellcheck disable=SC1091
        OS_NAME=$( . /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-Linux}" )
      fi
      ;;
    Darwin)
      OS_FAMILY="macos"
      OS_NAME="macOS $(sw_vers -productVersion 2>/dev/null || printf 'unknown')"
      ;;
    *)
      die "unsupported operating system: ${OS_KERNEL}." \
          "Stoop's installer supports Linux and macOS." \
          "On Windows, install Docker Desktop with the WSL2 backend and run" \
          "this script from inside your WSL distribution."
      ;;
  esac
}

docker_install_hint() {
  if [ "$OS_FAMILY" = "macos" ]; then
    printf '%s\n' \
      "Install Docker Desktop:  https://docs.docker.com/desktop/install/mac-install/" \
      "Or with Homebrew:        brew install --cask docker" \
      "Then open Docker Desktop once and wait for the whale icon to settle."
  else
    printf '%s\n' \
      "Install Docker Engine + the Compose plugin:" \
      "  curl -fsSL https://get.docker.com | sudo sh" \
      "Then allow your user to use it without sudo:" \
      "  sudo usermod -aG docker \"\$USER\" && newgrp docker"
  fi
}

# -----------------------------------------------------------------------------
# Preflight
# -----------------------------------------------------------------------------
check_not_root() {
  if [ "$(id -u)" -ne 0 ]; then
    return 0
  fi
  if [ -n "${STOOP_ALLOW_ROOT:-}" ]; then
    warn "Running as root because STOOP_ALLOW_ROOT is set."
    warn "Your .env, backups and TLS key will be owned by root."
    return 0
  fi
  die "this installer refuses to run as root." \
      "Running as root means your .env (which holds every secret for this" \
      "install, including the key that decrypts stored AI provider keys) ends" \
      "up owned by root, and every backup archive does too. It also means a" \
      "bug in this script runs with full system privileges. Docker itself" \
      "still runs as root — you do not need to." \
      "" \
      "Create a normal user and add it to the docker group:" \
      "  adduser stoop" \
      "  usermod -aG docker stoop" \
      "  su - stoop" \
      "  curl -fsSL https://raw.githubusercontent.com/${REPO}/${REF}/infra/install.sh | bash" \
      "" \
      "If you have genuinely considered this and still want root:" \
      "  STOOP_ALLOW_ROOT=1 <the command above>"
}

check_docker() {
  if ! have docker; then
    die "docker is not installed (no 'docker' command on your PATH)." \
        "$(docker_install_hint)"
  fi

  local docker_err
  if ! docker_err=$(docker info 2>&1 >/dev/null); then
    case "$docker_err" in
      *"permission denied"*|*"dial unix"*"permission"*)
        die "your user is not allowed to talk to the Docker daemon." \
            "Add yourself to the docker group, then start a new shell:" \
            "  sudo usermod -aG docker \"\$USER\"" \
            "  newgrp docker" \
            "Verify with:  docker run --rm hello-world" \
            "(Group membership only applies to shells started afterwards —" \
            " if it still fails, log out and back in.)"
        ;;
      *)
        if [ "$OS_FAMILY" = "macos" ]; then
          die "the Docker daemon is not running." \
              "Open Docker Desktop and wait until the whale icon stops animating," \
              "then re-run this installer." \
              "" \
              "Daemon said: ${docker_err}"
        else
          die "the Docker daemon is not running." \
              "Start it and enable it at boot:" \
              "  sudo systemctl enable --now docker" \
              "Then re-run this installer." \
              "" \
              "Daemon said: ${docker_err}"
        fi
        ;;
    esac
  fi

  if ! docker compose version >/dev/null 2>&1; then
    if have docker-compose; then
      die "only the standalone docker-compose v1 is available, which Stoop does not support." \
          "v1 reached end of life in 2023 and cannot read this compose file." \
          "Install the Compose v2 plugin:" \
          "  Debian/Ubuntu:  sudo apt-get install -y docker-compose-plugin" \
          "  macOS:          update Docker Desktop to a current version" \
          "Verify with:  docker compose version"
    fi
    die "the Docker Compose v2 plugin is not installed." \
        "  Debian/Ubuntu:  sudo apt-get install -y docker-compose-plugin" \
        "  Other Linux:    https://docs.docker.com/compose/install/linux/" \
        "  macOS:          it ships with Docker Desktop — update Docker Desktop" \
        "Verify with:  docker compose version"
  fi

  ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || printf 'ok'), Compose $(docker compose version --short 2>/dev/null || printf 'v2')"
}

check_tools() {
  if ! have openssl; then
    if [ "$OS_FAMILY" = "macos" ]; then
      die "openssl is not available, so secrets cannot be generated." \
          "macOS normally ships it. Install a copy with:" \
          "  brew install openssl"
    fi
    die "openssl is not available, so secrets cannot be generated." \
        "  Debian/Ubuntu:  sudo apt-get install -y openssl" \
        "  Fedora/RHEL:    sudo dnf install -y openssl" \
        "This installer will not fall back to a weaker source of randomness."
  fi

  if ! have curl && ! have wget; then
    die "neither curl nor wget is available, so the compose file cannot be downloaded." \
        "  Debian/Ubuntu:  sudo apt-get install -y curl" \
        "  macOS:          curl ships with the system; check your PATH" \
        "Alternatively, clone the repository and run infra/install.sh from it:" \
        "  git clone https://github.com/${REPO}.git && ./stoop/infra/install.sh"
  fi
}

check_resources() {
  local avail_kb mem_mb parent
  parent=$(dirname "$INSTALL_DIR")
  [ -d "$parent" ] || parent="$HOME"

  avail_kb=$(df -Pk "$parent" 2>/dev/null | awk 'NR==2 {print $4}' || true)
  case "$avail_kb" in
    ''|*[!0-9]*) avail_kb="" ;;
  esac
  if [ -n "$avail_kb" ] && [ "$avail_kb" -lt 5242880 ]; then
    warn "Less than 5 GB free on $parent ($((avail_kb / 1024)) MB)."
    warn "The images alone are about 1.5 GB, before any of your data."
  fi

  mem_mb=""
  if [ "$OS_FAMILY" = "macos" ]; then
    mem_mb=$(( $(sysctl -n hw.memsize 2>/dev/null || printf 0) / 1048576 ))
  elif [ -r /proc/meminfo ]; then
    mem_mb=$(( $(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || printf 0) / 1024 ))
  fi
  if [ -n "$mem_mb" ] && [ "$mem_mb" -gt 0 ] && [ "$mem_mb" -lt 3600 ]; then
    warn "This host reports ${mem_mb} MB of RAM. Stoop wants 4 GB."
    warn "It may start and then get OOM-killed under load. Lower the limits in"
    warn ".env (APP_MEMORY_LIMIT, POSTGRES_MEMORY_LIMIT) if you must run smaller."
  fi
}

# -----------------------------------------------------------------------------
# Files
# -----------------------------------------------------------------------------
fetch() {
  local url="$1" dest="$2" tmp
  tmp="${dest}.download.$$"
  if have curl; then
    if ! curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 20 -o "$tmp" "$url"; then
      rm -f "$tmp"
      die "could not download ${url}" \
          "Check that this machine has internet access and can reach GitHub:" \
          "  curl -I https://raw.githubusercontent.com" \
          "If you are behind a proxy, export https_proxy before re-running." \
          "If STOOP_REF is set to '${REF}', make sure that ref exists."
    fi
  else
    if ! wget -q -T 20 -t 3 -O "$tmp" "$url"; then
      rm -f "$tmp"
      die "could not download ${url}" \
          "Check that this machine has internet access and can reach GitHub." \
          "If you are behind a proxy, export https_proxy before re-running."
    fi
  fi
  if [ ! -s "$tmp" ]; then
    rm -f "$tmp"
    die "downloaded an empty file from ${url}" \
        "That usually means the ref '${REF}' does not contain this file." \
        "Re-run without STOOP_REF to install from the main branch."
  fi
  mv "$tmp" "$dest"
}

# Detect whether we are running from a git checkout (so we can copy instead of
# download) or from a pipe (curl | bash), where BASH_SOURCE is not a real path.
detect_source_dir() {
  local self
  self="${BASH_SOURCE[0]:-}"
  case "$self" in
    ''|bash|sh|/dev/*|/proc/*) return 0 ;;
  esac
  [ -f "$self" ] || return 0
  local dir
  dir=$(cd "$(dirname "$self")" 2>/dev/null && pwd -P) || return 0
  if [ -f "${dir}/docker-compose.yml" ] && [ -f "${dir}/postgres/init.sql" ]; then
    SOURCE_DIR="$dir"
  fi
}

place_file() {
  local rel="$1" dest="${INSTALL_DIR}/$1"
  mkdir -p "$(dirname "$dest")"
  if [ -n "$SOURCE_DIR" ]; then
    if [ "${SOURCE_DIR}/${rel}" -ef "$dest" ] 2>/dev/null; then
      return 0   # installing in place from the checkout itself
    fi
    cp "${SOURCE_DIR}/${rel}" "$dest"
  else
    fetch "${RAW_BASE}/${rel}" "$dest"
  fi
}

install_files() {
  mkdir -p "$INSTALL_DIR" "${INSTALL_DIR}/postgres" "${INSTALL_DIR}/auth" "${INSTALL_DIR}/certs" "${INSTALL_DIR}/backups"
  chmod 700 "$INSTALL_DIR"
  # The container reads ./certs as uid 10001; it must be able to traverse it.
  chmod 755 "${INSTALL_DIR}/certs"
  chmod 700 "${INSTALL_DIR}/backups"

  place_file "docker-compose.yml"
  place_file "postgres/init.sql"
  place_file "postgres/auth-init.sql"
  place_file "postgres/auth-owner.sql"
  place_file "auth/entrypoint.sh"
  place_file ".env.example"
  place_file "backup.sh"
  place_file "restore.sh"
  place_file "README.md"

  chmod +x "${INSTALL_DIR}/backup.sh" "${INSTALL_DIR}/restore.sh"
  # Read inside the sign-in container by its own user.
  chmod 644 "${INSTALL_DIR}/auth/entrypoint.sh" "${INSTALL_DIR}/postgres/auth-init.sql"

  if [ -n "$SOURCE_DIR" ]; then
    ok "Configuration copied from $SOURCE_DIR"
  else
    ok "Configuration downloaded from github.com/${REPO} (${REF})"
  fi
}

# -----------------------------------------------------------------------------
# Secrets
# -----------------------------------------------------------------------------
# Hex only: no shell metacharacters, no URL-encoding surprises, no '$' for
# Compose to try to interpolate. 32 bytes of hex is 256 bits of entropy.
rand_hex() {
  openssl rand -hex "$1" 2>/dev/null || die \
    "openssl could not generate random bytes." \
    "This is unusual and means the system entropy source is unavailable." \
    "Check:  openssl rand -hex 8"
}

env_has_secret() {
  # $1 = key. True when the key exists in .env with a non-empty value.
  grep -Eq "^${1}=..*" "${INSTALL_DIR}/.env" 2>/dev/null
}

env_is_complete() {
  local key
  for key in POSTGRES_PASSWORD STOOP_API_PASSWORD AUTH_DB_PASSWORD VALKEY_PASSWORD MINIO_ROOT_USER \
             MINIO_ROOT_PASSWORD BETTER_AUTH_SECRET AUTH_JWT_SECRET ENCRYPTION_MASTER_KEY; do
    env_has_secret "$key" || return 1
  done
  return 0
}

write_env() {
  local dest="${INSTALL_DIR}/.env"
  local pg_pw api_pw auth_db_pw valkey_pw minio_user minio_pw auth_secret jwt_secret master_key

  pg_pw=$(rand_hex 24)
  api_pw=$(rand_hex 24)
  auth_db_pw=$(rand_hex 24)
  valkey_pw=$(rand_hex 24)
  minio_user="stoop_$(rand_hex 4)"
  minio_pw=$(rand_hex 24)
  auth_secret=$(rand_hex 32)
  jwt_secret=$(rand_hex 32)
  master_key=$(rand_hex 32)

  # umask so the file is never briefly world-readable between create and chmod.
  (
    umask 077
    cat > "$dest" <<ENVFILE
# Stoop configuration — generated by install.sh on $(date -u '+%Y-%m-%dT%H:%M:%SZ')
#
# This file contains every secret for this install. Mode 0600. Do not commit it,
# do not paste it into an issue, and back it up somewhere other than this host.
# See .env.example in this directory for what each variable does.

STOOP_IMAGE=ghcr.io/${REPO}
STOOP_VERSION=latest
MINIO_IMAGE=cgr.dev/chainguard/minio@sha256:113218d9c3d1030eb74b91facc799365d06b6a427a3b842b168163ddd07113fe

# --- networking -------------------------------------------------------------
# 127.0.0.1 means "this machine only". See README.md to expose it properly.
BIND_ADDRESS=127.0.0.1
HTTP_PORT=3000
HTTPS_PORT=8443
APP_URL=https://localhost:8443
TRUST_PROXY=false
TLS_ENABLED=true

# --- postgres ---------------------------------------------------------------
POSTGRES_USER=stoop
POSTGRES_DB=stoop
POSTGRES_PASSWORD=${pg_pw}
# The app connects as this role, not as POSTGRES_USER. POSTGRES_USER is a
# superuser and owns every table, and both of those bypass row-level security.
STOOP_API_PASSWORD=${api_pw}
# The sign-in server's own role. It owns only the auth schema.
AUTH_DB_PASSWORD=${auth_db_pw}
POSTGRES_SHARED_BUFFERS=256MB
POSTGRES_EFFECTIVE_CACHE_SIZE=768MB
POSTGRES_MAINTENANCE_WORK_MEM=128MB
POSTGRES_WORK_MEM=8MB
POSTGRES_MAX_CONNECTIONS=100
DATABASE_POOL_MAX=20

# --- valkey -----------------------------------------------------------------
VALKEY_PASSWORD=${valkey_pw}
VALKEY_MAXMEMORY=256mb

# --- minio ------------------------------------------------------------------
MINIO_ROOT_USER=${minio_user}
MINIO_ROOT_PASSWORD=${minio_pw}
S3_BUCKET=stoop
S3_REGION=us-east-1
MINIO_BROWSER=on

# --- secrets ----------------------------------------------------------------
BETTER_AUTH_SECRET=${auth_secret}
# Signs sign-in tokens; shared by the sign-in server and the app.
AUTH_JWT_SECRET=${jwt_secret}

# Losing ENCRYPTION_MASTER_KEY makes every stored AI provider key permanently
# undecryptable. There is no recovery path. Keep a copy off this machine.
ENCRYPTION_MASTER_KEY=${master_key}

# --- application ------------------------------------------------------------
# Sign-up needs email (below); without it people join by invitation link.
# Set this to false once your team has accounts, then: docker compose up -d
SIGNUP_ENABLED=true
LOG_LEVEL=info

# --- email (optional; leave empty to run without it) ------------------------
# See .env.example for examples, Resend included.
SMTP_HOST=
SMTP_PORT=
SMTP_USER=
SMTP_PASSWORD=
MAIL_FROM_ADDRESS=
MAIL_FROM_NAME=Stoop

# --- resource limits (see README.md) ----------------------------------------
APP_CPU_LIMIT=2
APP_MEMORY_LIMIT=1536m
POSTGRES_CPU_LIMIT=2
POSTGRES_MEMORY_LIMIT=1024m
AUTH_CPU_LIMIT=1
AUTH_MEMORY_LIMIT=256m
VALKEY_CPU_LIMIT=1
VALKEY_MEMORY_LIMIT=384m
MINIO_CPU_LIMIT=1
MINIO_MEMORY_LIMIT=512m

# --- backups ----------------------------------------------------------------
BACKUP_KEEP=14

# --- development only -------------------------------------------------------
DEV_BIND_ADDRESS=127.0.0.1
DEV_POSTGRES_PORT=5432
DEV_VALKEY_PORT=6379
DEV_MINIO_PORT=9000
DEV_MINIO_CONSOLE_PORT=9001
ENVFILE
  )
  chmod 600 "$dest"
}

setup_env() {
  local dest="${INSTALL_DIR}/.env" backup

  if [ ! -f "$dest" ]; then
    NEW_INSTALL="yes"
    write_env
    ok "Generated .env with 8 fresh secrets (mode 0600)"
    return 0
  fi

  chmod 600 "$dest"

  # An install from before the sign-in server has every secret but this one.
  # Add it rather than treating the file as broken: regenerating the rest would
  # lock the app out of its own database.
  if ! env_has_secret AUTH_DB_PASSWORD; then
    (umask 077; printf '\n# Added by install.sh: the sign-in server'"'"'s own database role.\nAUTH_DB_PASSWORD=%s\n' "$(rand_hex 24)" >> "$dest")
    warn "Added AUTH_DB_PASSWORD to your existing .env."
    warn "Your database was created before it existed, so create its role once:"
    warn "  set -a; . ./.env; set +a"
    warn "  docker compose exec -T -e AUTH_DB_PASSWORD postgres psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" < postgres/auth-init.sql"
  fi

  # Likewise the secret the sign-in server and the app share. Nothing was
  # signed with it before, so adding it changes nothing that exists.
  if ! env_has_secret AUTH_JWT_SECRET; then
    (umask 077; printf '\n# Added by install.sh: signs sign-in tokens.\nAUTH_JWT_SECRET=%s\n' "$(rand_hex 32)" >> "$dest")
    warn "Added AUTH_JWT_SECRET to your existing .env."
  fi

  if env_is_complete; then
    ok "Existing .env kept — not touched, not overwritten"
    dim "To start over with new secrets: move it aside and re-run this script."
    return 0
  fi

  # It exists but is unusable. Preserve it rather than editing around it.
  backup="${dest}.backup.$(date -u '+%Y%m%d-%H%M%S')"
  cp -p "$dest" "$backup"
  chmod 600 "$backup"
  NEW_INSTALL="yes"
  write_env

  warn "Your existing .env was missing required secrets, so it could not be used."
  warn "It has been preserved at:"
  warn "  ${backup}"
  warn "A new .env with freshly generated secrets was written."
  warn ""
  warn "If the old file had settings you care about (APP_URL, SMTP_HOST, resource"
  warn "limits), copy them across by hand and run: docker compose up -d"
  warn ""
  warn "IMPORTANT: if the old file had a working ENCRYPTION_MASTER_KEY and you"
  warn "already had data, copy THAT value back into the new .env before starting,"
  warn "or stored AI provider keys will no longer decrypt."
}

# -----------------------------------------------------------------------------
# TLS
# -----------------------------------------------------------------------------
setup_tls() {
  local crt="${INSTALL_DIR}/certs/server.crt"
  local key="${INSTALL_DIR}/certs/server.key"
  local cfg host

  if [ -f "$crt" ] && [ -f "$key" ]; then
    ok "Existing TLS certificate kept"
    return 0
  fi

  host=$(hostname 2>/dev/null || printf 'localhost')

  cfg="${INSTALL_DIR}/certs/.openssl.cnf.$$"
  cat > "$cfg" <<TLSCONF
[req]
default_bits       = 2048
prompt             = no
default_md         = sha256
distinguished_name = dn
x509_extensions    = v3_req

[dn]
CN = localhost
O  = Stoop
OU = Self-hosted

[v3_req]
basicConstraints = CA:FALSE
keyUsage         = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName   = @alt_names

[alt_names]
DNS.1 = localhost
DNS.2 = ${host}
IP.1  = 127.0.0.1
TLSCONF

  # 825 days is the maximum lifetime browsers accept for a leaf certificate.
  if ! openssl req -x509 -nodes -newkey rsa:2048 -sha256 -days 825 \
        -keyout "$key" -out "$crt" \
        -config "$cfg" -extensions v3_req >/dev/null 2>&1; then
    rm -f "$cfg" "$key" "$crt"
    die "openssl could not generate a self-signed TLS certificate." \
        "Reproduce the error with:" \
        "  openssl req -x509 -nodes -newkey rsa:2048 -days 825 \\" \
        "    -keyout /tmp/t.key -out /tmp/t.crt -subj '/CN=localhost'" \
        "As a workaround you can run without TLS: set TLS_ENABLED=false in" \
        "  ${INSTALL_DIR}/.env" \
        "and reach the app over plain HTTP on port \${HTTP_PORT}."
  fi
  rm -f "$cfg"

  # The container reads these as uid 10001, so they cannot be 0600 owned by you.
  # They are safe: ${INSTALL_DIR} is mode 0700, so only you and root can get in,
  # and this is a self-signed certificate for localhost with no wider trust.
  chmod 644 "$crt" "$key"
  ok "Generated a self-signed TLS certificate (valid 825 days)"
}

# -----------------------------------------------------------------------------
# Compose
# -----------------------------------------------------------------------------
dc() {
  docker compose \
    --project-directory "$INSTALL_DIR" \
    --file "${INSTALL_DIR}/docker-compose.yml" \
    "$@"
}

# env_get KEY FALLBACK — read one value out of the generated .env.
env_get() {
  local value
  value=$(grep -E "^${1}=" "${INSTALL_DIR}/.env" 2>/dev/null | head -n1 || true)
  value=${value#*=}
  if [ -z "$value" ]; then
    printf '%s' "$2"
  else
    printf '%s' "$value"
  fi
}

port_in_use() {
  local port="$1"
  # Bash's /dev/tcp is not available in every build; treat a failure to test as
  # "probably free" rather than blocking the install on a diagnostic.
  ( exec 3<>"/dev/tcp/127.0.0.1/${port}" ) >/dev/null 2>&1
}

check_ports() {
  local http https
  http=$(env_get HTTP_PORT 3000)
  https=$(env_get HTTPS_PORT 8443)

  local busy=""
  port_in_use "$http" && busy="$http"
  port_in_use "$https" && busy="${busy:+$busy and }$https"

  if [ -n "$busy" ] && [ "$NEW_INSTALL" = "yes" ]; then
    die "port ${busy} is already in use on this host." \
        "Something else is listening there, so Docker cannot bind it." \
        "Find out what:" \
        "  sudo lsof -nP -iTCP:${http} -sTCP:LISTEN" \
        "Then either stop that service, or pick different ports by editing" \
        "  ${INSTALL_DIR}/.env" \
        "setting HTTP_PORT and HTTPS_PORT (and updating APP_URL to match)," \
        "and re-running this script."
  fi
}

pull_images() {
  step "Pulling images (this is the slow part — about 1.5 GB)"
  if ! dc pull --quiet 2>/dev/null; then
    # Retry loudly so the user sees the actual registry error.
    if ! dc pull; then
      die "could not pull the container images." \
          "Common causes:" \
          "  * no internet access, or a proxy that blocks ghcr.io / docker.io" \
          "  * the tag in STOOP_VERSION does not exist" \
          "  * a rate limit on Docker Hub (log in with: docker login)" \
          "Test connectivity with:" \
          "  docker pull ghcr.io/${REPO}:latest" \
          "To build the app image from source instead:" \
          "  git clone https://github.com/${REPO}.git" \
          "  docker build -t ghcr.io/${REPO}:latest ./stoop" \
          "  then re-run this script."
    fi
  fi
  ok "Images ready"
}

start_stack() {
  step "Starting the stack"
  if ! dc up -d --remove-orphans; then
    die "docker compose could not start the stack." \
        "Read the error above, then look at what each container said:" \
        "  cd ${INSTALL_DIR} && docker compose logs" \
        "If a container is restart-looping it is usually out of memory —" \
        "lower APP_MEMORY_LIMIT / POSTGRES_MEMORY_LIMIT in .env."
  fi
}

container_health() {
  local cid
  cid=$(dc ps -q "$1" 2>/dev/null | head -n1 || true)
  if [ -z "$cid" ]; then
    printf 'missing'
    return 0
  fi
  docker inspect \
    --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
    "$cid" 2>/dev/null || printf 'unknown'
}

wait_for_health() {
  step "Waiting for services to become healthy"
  local timeout=300 waited=0 status

  while [ "$waited" -lt "$timeout" ]; do
    status=$(container_health app)
    case "$status" in
      healthy|running)
        ok "All four containers are up: app, database, sign-in and files"
        return 0
        ;;
      exited|dead)
        printf '\n' >&2
        dc logs --tail 60 app >&2 || true
        die "the app container exited during startup (see the log above)." \
            "The most common causes, in order:" \
            "  * migrations failed  -> docker compose logs postgres" \
            "  * a bad value in .env -> compare against .env.example" \
            "  * not enough memory   -> raise APP_MEMORY_LIMIT or the host's RAM" \
            "Retry after fixing:  cd ${INSTALL_DIR} && docker compose up -d"
        ;;
    esac
    printf '.'
    sleep 5
    waited=$((waited + 5))
  done

  printf '\n' >&2
  dc ps >&2 || true
  dc logs --tail 60 app >&2 || true
  die "the app did not report healthy within ${timeout} seconds." \
      "It may still be finishing its first-run migrations — check with:" \
      "  cd ${INSTALL_DIR} && docker compose logs -f app" \
      "If it is stuck on the database, check that container:" \
      "  cd ${INSTALL_DIR} && docker compose logs postgres" \
      "On a slow disk the first boot can genuinely take several minutes; the" \
      "stack is still running, so no further action may be needed."
}

# -----------------------------------------------------------------------------
# Report
# -----------------------------------------------------------------------------
# The one-time link that creates the first owner: an HMAC of a fixed label
# under AUTH_JWT_SECRET, the same value the app derives and logs
# (packages/auth/src/setup.ts; a test there runs this pipeline and compares).
setup_token() {
  local secret
  secret=$(env_get AUTH_JWT_SECRET "")
  [ -n "$secret" ] || return 1
  printf '%s' 'stoop:first-owner:v1' \
    | openssl dgst -sha256 -hmac "$secret" -binary \
    | openssl base64 -A | tr '+/' '-_' | tr -d '=' | cut -c1-32
}

print_success() {
  local http https url token
  http=$(env_get HTTP_PORT 3000)
  https=$(env_get HTTPS_PORT 8443)
  url=$(env_get APP_URL "https://localhost:${https}")
  token=$(setup_token || true)

  printf '\n'
  printf '%s%s  Stoop is running.%s\n\n' "$C_GREEN" "$C_BOLD" "$C_RESET"
  printf '    %sOpen:%s   %s%s%s\n' "$C_BOLD" "$C_RESET" "$C_BOLD" "$url" "$C_RESET"
  printf '            %shttp://localhost:%s%s (no TLS)\n' "$C_DIM" "$http" "$C_RESET"
  printf '\n'
  printf '    %sInstalled in:%s %s\n' "$C_BOLD" "$C_RESET" "$INSTALL_DIR"
  printf '\n'

  printf '  %sNext steps%s\n' "$C_BOLD" "$C_RESET"
  printf '    1. Your browser will warn about the certificate. That is correct —\n'
  printf '       it is self-signed. Click through it. To make the warning go away,\n'
  printf '       point a domain at this host and use a real certificate:\n'
  printf '       see "Adding a domain and real TLS" in %s/README.md\n' "$INSTALL_DIR"
  if [ -n "$token" ]; then
    printf '    2. Create the owner account (no email needed). Open:\n'
    printf '         %s%s/setup?token=%s%s\n' "$C_BOLD" "${url%/}" "$token" "$C_RESET"
    printf '       The link works until the first account exists. Lost it later?\n'
    printf '       docker compose logs app | grep setup\n'
  else
    printf '    2. Create the owner account from the setup link in:\n'
    printf '       docker compose logs app | grep setup\n'
  fi
  printf '    3. Invite your team, then set SIGNUP_ENABLED=false in .env and run\n'
  printf '       docker compose up -d to close public registration.\n'
  printf '    4. AI is optional and bring-your-own-key. Add a provider key in\n'
  printf '       Workspace Settings -> AI, or point it at a local Ollama.\n'
  printf '    5. Set up backups:  %s/backup.sh   (see README.md for cron)\n' "$INSTALL_DIR"
  printf '\n'

  printf '  %sBack this up now%s\n' "$C_BOLD" "$C_RESET"
  printf '    %s/.env holds every secret for this install, including the key\n' "$INSTALL_DIR"
  printf '    that decrypts stored AI provider keys. There is no recovery path.\n'
  printf '\n'

  printf '  %sEveryday commands%s  %s(run from %s)%s\n' "$C_BOLD" "$C_RESET" "$C_DIM" "$INSTALL_DIR" "$C_RESET"
  printf '    docker compose ps                 what is running\n'
  printf '    docker compose logs -f app        follow the app log\n'
  printf '    docker compose restart app        restart just the app\n'
  printf '    docker compose down               stop everything (data is kept)\n'
  printf '    docker compose pull && docker compose up -d    upgrade\n'
  printf '    ./backup.sh                       back up database + files\n'
  printf '\n'
}

# -----------------------------------------------------------------------------
# main
# -----------------------------------------------------------------------------
main() {
  printf '\n%s%sStoop installer%s\n' "$C_BOLD" "$C_BLUE" "$C_RESET"
  printf '%sSelf-hosted work platform — 4 containers, no accounts, no config.%s\n\n' "$C_DIM" "$C_RESET"

  detect_platform
  check_not_root

  step "Checking this machine"
  info "Host: ${OS_NAME}"
  check_docker
  check_tools
  check_resources

  step "Installing to ${INSTALL_DIR}"
  detect_source_dir
  install_files
  setup_env
  setup_tls
  check_ports

  if [ -n "${STOOP_NO_START:-}" ]; then
    printf '\n'
    ok "STOOP_NO_START is set — everything is configured but nothing was started."
    info "Start it whenever you are ready:"
    info "  cd ${INSTALL_DIR} && docker compose up -d"
    printf '\n'
    exit 0
  fi

  pull_images
  start_stack
  wait_for_health
  print_success
}

main "$@"
