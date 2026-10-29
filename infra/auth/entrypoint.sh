#!/bin/sh
# Stoop — start the sign-in server (GoTrue) from Stoop's own settings.
#
# Compose hands GoTrue the same .env the app reads, and this turns those
# settings into GoTrue's. It is a script rather than plain environment
# entries because three of the answers are conditional:
#
#   * Sign-up is OFF unless an SMTP server is configured. Without mail nobody
#     can confirm an address, and GoTrue would still create the account and
#     claim to have sent the confirmation. With SIGNUP_ENABLED=false it is off
#     too. People then join by invitation link.
#   * The SMTP settings are passed through only when SMTP_HOST is set.
#   * GitHub and Google sign-in are on only when both halves of the pair are
#     set. Half a pair stops the container, loudly: a sign-in button that an
#     operator believes they enabled and that silently is not there is worse.
#
# Mounted read-only into the container and run with sh. Tested by
# infra/auth/entrypoint.test.sh.

set -eu

fail() {
  echo "stoop: $*" >&2
  exit 1
}

[ -n "${APP_URL:-}" ] || fail "APP_URL is not set."

# Links in emails. GoTrue resolves these paths against API_EXTERNAL_URL as
# absolute paths, so its default "/verify" drops the /auth/v1 that browsers
# reach it under (the app proxies only /auth/v1/*), and every confirmation
# link would 404.
export GOTRUE_MAILER_URLPATHS_CONFIRMATION=/auth/v1/verify
export GOTRUE_MAILER_URLPATHS_INVITE=/auth/v1/verify
export GOTRUE_MAILER_URLPATHS_RECOVERY=/auth/v1/verify
export GOTRUE_MAILER_URLPATHS_EMAIL_CHANGE=/auth/v1/verify
# (The sign-in link email uses the recovery path.)

# What the emails say and how long their links last. Defaults only: an
# operator's own value wins. Here rather than in each compose file, so every
# stack, the e2e one included, sends the same mail.
: "${GOTRUE_MAILER_SUBJECTS_CONFIRMATION:=Confirm your Stoop account}"
: "${GOTRUE_MAILER_SUBJECTS_RECOVERY:=Reset your Stoop password}"
: "${GOTRUE_MAILER_SUBJECTS_MAGIC_LINK:=Your Stoop sign-in link}"
: "${GOTRUE_MAILER_SUBJECTS_EMAIL_CHANGE:=Confirm your new email address for Stoop}"
: "${GOTRUE_MAILER_SUBJECTS_INVITE:=You have been invited to Stoop}"
# An hour, as the screens say. GoTrue's own default is a day.
: "${GOTRUE_MAILER_OTP_EXP:=3600}"
export GOTRUE_MAILER_SUBJECTS_CONFIRMATION GOTRUE_MAILER_SUBJECTS_RECOVERY \
  GOTRUE_MAILER_SUBJECTS_MAGIC_LINK GOTRUE_MAILER_SUBJECTS_EMAIL_CHANGE \
  GOTRUE_MAILER_SUBJECTS_INVITE GOTRUE_MAILER_OTP_EXP
# Changing the address needs a link from the old address as well as the new
# one (GoTrue's default, stated so nobody turns it off by accident): a stolen
# session alone cannot move the account somewhere it can reset the password.
export GOTRUE_MAILER_SECURE_EMAIL_CHANGE_ENABLED=true

if [ -n "${SMTP_HOST:-}" ]; then
  [ -n "${MAIL_FROM_ADDRESS:-}" ] || fail "MAIL_FROM_ADDRESS is required when SMTP_HOST is set."
  export GOTRUE_SMTP_HOST="$SMTP_HOST"
  export GOTRUE_SMTP_PORT="${SMTP_PORT:-587}"
  export GOTRUE_SMTP_USER="${SMTP_USER:-}"
  export GOTRUE_SMTP_PASS="${SMTP_PASSWORD:-}"
  export GOTRUE_SMTP_ADMIN_EMAIL="$MAIL_FROM_ADDRESS"
  export GOTRUE_SMTP_SENDER_NAME="${MAIL_FROM_NAME:-Stoop}"
fi

if [ -z "${SMTP_HOST:-}" ] || [ "${SIGNUP_ENABLED:-true}" = "false" ]; then
  export GOTRUE_DISABLE_SIGNUP=true
else
  export GOTRUE_DISABLE_SIGNUP=false
fi

# $1 = provider name for GoTrue (GITHUB, GOOGLE), $2 = id, $3 = secret.
provider() {
  name=$1
  id=$2
  secret=$3
  if [ -n "$id" ] && [ -n "$secret" ]; then
    export "GOTRUE_EXTERNAL_${name}_ENABLED=true"
    export "GOTRUE_EXTERNAL_${name}_CLIENT_ID=$id"
    export "GOTRUE_EXTERNAL_${name}_SECRET=$secret"
    export "GOTRUE_EXTERNAL_${name}_REDIRECT_URI=${APP_URL%/}/auth/v1/callback"
  elif [ -n "$id" ] || [ -n "$secret" ]; then
    fail "${name}_CLIENT_ID and ${name}_CLIENT_SECRET are set together, or not at all."
  fi
}

provider GITHUB "${GITHUB_CLIENT_ID:-}" "${GITHUB_CLIENT_SECRET:-}"
provider GOOGLE "${GOOGLE_CLIENT_ID:-}" "${GOOGLE_CLIENT_SECRET:-}"

exec auth "$@"
