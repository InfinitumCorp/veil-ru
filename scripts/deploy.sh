#!/bin/bash
# Build VEIL</> VPN's site at the pinned commit on this PC, package it with the control API, upload both
# to the Russia server and run setup.sh there.
# Usage: bash scripts/deploy.sh            (everything comes from site.env)
#        DRY_RUN=1 bash scripts/deploy.sh  (build and package only, keep the .tgz here)
# The server never needs GitHub or npm, which are often unreachable from inside Russia.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=/dev/null
. ./site.env
: "${NAME:?}" "${SOURCE_REPO:?}" "${SOURCE_SHA:?}" "${SITE_HOST:?}" "${API_HOST:?}" "${SSH_HOST:?}" "${CID_ISSUER:?}"
SSH_OPTS=(-o ConnectTimeout=30 -o ConnectionAttempts=5 -o ServerAliveInterval=15 -o ServerAliveCountMax=8)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
retry() { local n; for n in 1 2 3 4 5; do "$@" && return 0; echo "retry $n: $*" >&2; sleep 5; done; return 1; }

echo "[$NAME] fetching $SOURCE_REPO@$SOURCE_SHA"
mkdir -p "$TMP/src" "$TMP/pkg"
retry curl -fsSL --retry 3 -o "$TMP/src.tgz" "https://codeload.github.com/$SOURCE_REPO/tar.gz/$SOURCE_SHA"
tar -xzf "$TMP/src.tgz" --strip-components=1 -C "$TMP/src"
# VEIL has no third-party packages: the site is written by its own scripts.
(cd "$TMP/src" && CID_ISSUER="$CID_ISSUER" node scripts/product-site.mjs >/dev/null \
  && CID_ISSUER="$CID_ISSUER" CONTROL_URL="https://$API_HOST" CID_RETURN="https://$SITE_HOST/app-signin/?to=ext" \
     node scripts/build.mjs >/dev/null)
test -f "$TMP/src/dist/site/index.html" || { echo "[$NAME] no dist/site/index.html" >&2; exit 1; }
cp -r "$TMP/src/dist/site" "$TMP/pkg/site"
# Control API: core, the shared rules it imports (atrest.js is the inf512-v1 at-rest module),
# ads; never the development node list.
mkdir -p "$TMP/pkg/app/control" "$TMP/pkg/app/third_party"
cp "$TMP/src/control/"{atrest.js,core.js,fraud.js,server.js,ads.json} "$TMP/pkg/app/control/"
cp -r "$TMP/src/third_party/inf512-v1" "$TMP/pkg/app/third_party/"
test -f "$TMP/pkg/app/third_party/inf512-v1/dist/index.js" \
  || { echo "[$NAME] pinned source lacks third_party/inf512-v1/dist; too old for inf512" >&2; exit 1; }
cp -r "$TMP/src/shared" "$TMP/pkg/app/shared"
cp server/run.mjs "$TMP/pkg/app/run.mjs"
# inf512-v1 file sealer for the nightly backups (runs against the vendored reference copied above).
cp server/inf512-file.mjs "$TMP/pkg/app/inf512-file.mjs"
printf '{"type":"module","private":true}\n' > "$TMP/pkg/app/package.json"
tar -czf "$TMP/veil.tgz" -C "$TMP/pkg" site app
echo "[$NAME] package $(du -h "$TMP/veil.tgz" | cut -f1), $(tar -tzf "$TMP/veil.tgz" | grep -vc '/$') files"
if [ "${DRY_RUN:-}" = 1 ]; then
  cp "$TMP/veil.tgz" "${DRY_RUN_OUT:-./$NAME-$SOURCE_SHA.tgz}"
  echo "[$NAME] DRY_RUN=1: package kept, nothing uploaded"; exit 0
fi
retry ssh "${SSH_OPTS[@]}" "$SSH_HOST" "cat > /tmp/$NAME-$SOURCE_SHA.tgz" < "$TMP/veil.tgz"
retry sh -c 'cat site.env scripts/setup.sh | ssh "$@" bash -s' _ "${SSH_OPTS[@]}" "$SSH_HOST"
echo "[$NAME] deployed $SOURCE_SHA to $SSH_HOST"
