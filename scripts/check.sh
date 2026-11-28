#!/bin/bash
# Live checks for VEIL</> VPN Russia, run from anywhere: bash scripts/check.sh
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
# shellcheck source=/dev/null
. ./site.env
fail=0
check() { local label=$1; shift; if "$@"; then echo "ok   $label"; else echo "FAIL $label"; fail=1; fi; }

code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "https://$SITE_HOST/")
check "site home page 200 (got $code)" test "$code" = 200
page=$(curl -fsS -m 20 "https://$SITE_HOST/" 2>/dev/null || true)
check "site title" grep -qi '<title>[^<]*VEIL' <<<"$page"
code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "https://$SITE_HOST/app-signin/")
check "app sign-in return page 200 (got $code)" test "$code" = 200
cid=$(curl -fsS -m 20 "https://$API_HOST/v1/cid" 2>/dev/null || true)
check "API signs in at $CID_ISSUER" grep -q "\"issuer\":\"$CID_ISSUER\"" <<<"$cid"
code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' -X POST "https://$API_HOST/admin/epoch/close")
check "admin routes hidden from outside (got $code)" test "$code" = 404
code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "https://$API_HOST/v1/me")
check "/v1/me needs a session (got $code)" test "$code" = 401
for h in "$SITE_HOST" "$API_HOST"; do
  code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "http://$h/")
  check "http://$h redirects to HTTPS (got $code)" test "$code" = 301
  hdrs=$(curl -sSI -m 20 "https://$h/" 2>/dev/null | tr -d '\r')
  check "$h HSTS" grep -qi '^strict-transport-security:' <<<"$hdrs"
  check "$h nosniff" grep -qi '^x-content-type-options: nosniff' <<<"$hdrs"
done
exit $fail
