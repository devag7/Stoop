#!/bin/sh
# Checks infra/auth/entrypoint.sh without GoTrue: a stand-in `auth` on PATH
# prints the GOTRUE_* settings it was started with.
#   sh infra/auth/entrypoint.test.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
stub=$(mktemp -d)
trap 'rm -rf "$stub"' EXIT
printf '#!/bin/sh\nenv | grep "^GOTRUE_" | sort\n' > "$stub/auth"
chmod +x "$stub/auth"

failures=0
run() {
  env -i PATH="$stub:/usr/bin:/bin" APP_URL=https://chat.example.com "$@" sh "$here/entrypoint.sh" 2>&1
}
expect() {
  label=$1
  pattern=$2
  shift 2
  if run "$@" | grep -q -- "$pattern"; then
    echo "ok    $label"
  else
    echo "FAIL  $label"
    run "$@" | sed 's/^/      /'
    failures=$((failures + 1))
  fi
}

expect "email links under /auth/v1" "GOTRUE_MAILER_URLPATHS_CONFIRMATION=/auth/v1/verify"
expect "reset links under /auth/v1" "GOTRUE_MAILER_URLPATHS_RECOVERY=/auth/v1/verify"
expect "no SMTP: sign-up off" "GOTRUE_DISABLE_SIGNUP=true"
expect "SMTP: sign-up on" "GOTRUE_DISABLE_SIGNUP=false" SMTP_HOST=smtp.example.com MAIL_FROM_ADDRESS=a@example.com
expect "SMTP but SIGNUP_ENABLED=false: off" "GOTRUE_DISABLE_SIGNUP=true" SMTP_HOST=smtp.example.com MAIL_FROM_ADDRESS=a@example.com SIGNUP_ENABLED=false
expect "SMTP port defaults to 587" "GOTRUE_SMTP_PORT=587" SMTP_HOST=smtp.example.com MAIL_FROM_ADDRESS=a@example.com
expect "sender address passed through" "GOTRUE_SMTP_ADMIN_EMAIL=a@example.com" SMTP_HOST=smtp.example.com MAIL_FROM_ADDRESS=a@example.com
expect "SMTP without a sender stops" "MAIL_FROM_ADDRESS is required" SMTP_HOST=smtp.example.com
expect "GitHub on with both halves" "GOTRUE_EXTERNAL_GITHUB_ENABLED=true" GITHUB_CLIENT_ID=i GITHUB_CLIENT_SECRET=s
expect "GitHub callback on the app address" "GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI=https://chat.example.com/auth/v1/callback" GITHUB_CLIENT_ID=i GITHUB_CLIENT_SECRET=s
expect "half a Google pair stops" "set together, or not at all" GOOGLE_CLIENT_ID=i
expect "no APP_URL stops" "APP_URL is not set" APP_URL=

if run | grep -q "GOTRUE_EXTERNAL_"; then
  echo "FAIL  no provider settings without client ids"; failures=$((failures + 1))
else
  echo "ok    no provider settings without client ids"
fi

[ "$failures" -eq 0 ] || { echo "$failures failed"; exit 1; }
echo "all passed"
