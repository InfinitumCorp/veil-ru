#!/bin/bash
# VEIL</> VPN in Russia on Yandex Cloud (veil-russia, Ubuntu 24.04): the public site and the control API.
# Russian users' sessions, Cumulus ID links, wallets, minutes and payouts live only in this server's
# SQLite database. Re-runnable; run again to upgrade.
# Run from the PC with scripts/deploy.sh, which uploads the package to /tmp/veil-$SOURCE_SHA.tgz and pipes
# site.env + this script here. No secrets in this repo: the control secrets are made on the server.
set -euo pipefail
: "${NAME:?}" "${SITE_HOST:?}" "${API_HOST:?}" "${SOURCE_SHA:?}" "${CID_ISSUER:?}"
log() { echo "[$NAME] $*"; }
NODE_VERSION=v24.11.0
PORT=8787
PKG=/tmp/$NAME-$SOURCE_SHA.tgz
ETC=/etc/veil-control
DATA=/var/lib/veil-control

sudo DEBIAN_FRONTEND=noninteractive apt-get -qq update >/dev/null
sudo DEBIAN_FRONTEND=noninteractive apt-get -qq install -y nginx certbot xz-utils sqlite3 >/dev/null

# Node (official build, checksum-verified). node:sqlite needs Node 22.13 or newer.
if [ "$(/usr/local/bin/node -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  TMP=$(mktemp -d)
  f="node-$NODE_VERSION-linux-x64.tar.xz"
  curl -fsSL -o "$TMP/$f" "https://nodejs.org/dist/$NODE_VERSION/$f"
  curl -fsSL -o "$TMP/SHASUMS256.txt" "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
  (cd "$TMP" && grep " $f\$" SHASUMS256.txt | sha256sum -c - >/dev/null)
  sudo tar -xJf "$TMP/$f" -C /usr/local --strip-components=1 --no-same-owner
  rm -rf "$TMP"
fi
log "node $(/usr/local/bin/node -v)"

id veil >/dev/null 2>&1 || sudo useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin veil
sudo install -d -o veil -g veil -m 0700 "$DATA"
sudo install -d -m 0700 "$ETC" /var/backups/veil-control
sudo install -d -m 0755 /opt/veil/releases /var/www/acme

# Release: one directory per source commit (site/ and app/), "current" points at the live one, 3 kept.
REL=/opt/veil/releases/$SOURCE_SHA
if ! sudo test -f "$REL/app/run.mjs"; then
  sudo test -f "$PKG" || { echo "[$NAME] $PKG is missing: run scripts/deploy.sh from the PC" >&2; exit 1; }
  sudo rm -rf "$REL.tmp" && sudo mkdir -p "$REL.tmp"
  sudo tar -xzf "$PKG" -C "$REL.tmp" --no-same-owner
  for f in app/run.mjs app/control/server.js site/index.html; do
    sudo test -f "$REL.tmp/$f" || { echo "[$NAME] package has no $f" >&2; exit 1; }
  done
  sudo chown -R root:root "$REL.tmp" && sudo chmod -R a+rX,go-w "$REL.tmp"
  sudo mv "$REL.tmp" "$REL"
fi
sudo ln -sfn "$REL" /opt/veil/current
sudo rm -f "$PKG"
# shellcheck disable=SC2012
ls -1dt /opt/veil/releases/*/ | tail -n +4 | xargs -r sudo rm -rf
log "release $SOURCE_SHA"

# Control secrets: made here once, root-only, never printed or copied off. systemd reads the file as root.
# INF512_MASTER_KEY (64 bytes hex) turns on inf512-v1 at-rest encryption: wallets in the control DB
# (veil-vpn control/atrest.js) and the nightly database backups sealed by veil-nightly.service below.
if ! sudo test -f "$ETC/secrets"; then
  { echo "TOKEN_SECRET=$(openssl rand -base64 33 | tr '+/' '-_' | tr -d '=')"
    echo "AGENT_SECRET=$(openssl rand -base64 33 | tr '+/' '-_' | tr -d '=')"
    echo "ADMIN_KEY=$(openssl rand -base64 33 | tr '+/' '-_' | tr -d '=')"
    echo "INF512_MASTER_KEY=$(openssl rand -hex 64)"; } | sudo tee "$ETC/secrets" >/dev/null
fi
sudo chmod 600 "$ETC/secrets"
# VPN nodes this control server hands out. Starts empty; each node is added once its agent trusts this
# server's AGENT_SECRET (see the README). Never overwritten here.
sudo test -f "$ETC/nodes.json" || echo '[]' | sudo tee "$ETC/nodes.json" >/dev/null
sudo chmod 644 "$ETC/nodes.json"

# Settings (no secrets). Premium is sold on the Cumulus billing hub abroad, so its check is off here:
# no Russian user's token leaves this server except to Cumulus ID Russia.
sudo tee "$ETC/env" >/dev/null <<ENV
NODE_ENV=production
PORT=$PORT
HOST=127.0.0.1
TRUST_PROXY=1
DB_PATH=$DATA/veil.db
NODES_FILE=$ETC/nodes.json
CID_ISSUER=$CID_ISSUER
BILLING_ME_URL=
ENV
sudo chmod 600 "$ETC/env"

sudo tee /etc/systemd/system/veil-control.service >/dev/null <<UNIT
[Unit]
Description=VEIL</> VPN control API (Russia)
After=network-online.target
Wants=network-online.target

[Service]
User=veil
Group=veil
WorkingDirectory=/opt/veil/current/app
EnvironmentFile=$ETC/env
EnvironmentFile=$ETC/secrets
ExecStart=/usr/local/bin/node run.mjs
Restart=always
RestartSec=2
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT

# Nightly at 00:10 UTC: close yesterday's reward pool (loopback admin call, key read from the root-only
# file), then copy the database and seal it with inf512-v1 (AES-256-GCM envelope, HKDF info binds the
# UTC date, so a backup can only be opened as its own day). Without INF512_MASTER_KEY set the backup
# is written exactly as before (plaintext) with one warning. 7 copies kept.
sudo tee /etc/systemd/system/veil-nightly.service >/dev/null <<'UNIT'
[Unit]
Description=VEIL</> VPN (Russia) close the reward pool, back up and inf512-seal the database

[Service]
Type=oneshot
ExecStart=-/bin/sh -c '. /etc/veil-control/secrets; curl -fsS -m 60 -X POST -H "authorization: Bearer $ADMIN_KEY" -H "content-type: application/json" -d "{}" http://127.0.0.1:8787/admin/epoch/close >/dev/null'
ExecStart=/bin/sh -c 'f=/var/backups/veil-control/veil-$(date -u +%%Y%%m%%d).db; sqlite3 /var/lib/veil-control/veil.db ".backup $f.raw" && . /etc/veil-control/secrets; if [ -n "${INF512_MASTER_KEY:-}" ]; then /usr/local/bin/node /opt/veil/current/app/inf512-file.mjs seal "$f.raw" "$f" veil-ru db-backup "$(date -u +%%Y%%m%%d)" && rm -f "$f.raw" || mv "$f.raw" "$f"; else mv "$f.raw" "$f"; fi; chmod 600 "$f"; find /var/backups/veil-control -name "veil-*" -mtime +7 -delete'
UNIT
sudo tee /etc/systemd/system/veil-nightly.timer >/dev/null <<'UNIT'
[Unit]
Description=Nightly VEIL</> VPN (Russia) pool close and backup

[Timer]
OnCalendar=*-*-* 00:10:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now veil-nightly.timer >/dev/null 2>&1
sudo systemctl enable veil-control >/dev/null 2>&1
sudo systemctl restart veil-control
for _ in $(seq 1 30); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/v1/cid" 2>/dev/null && break; sleep 1; done
log "control: $(curl -s "http://127.0.0.1:$PORT/v1/cid")"

# This server's public IP (Yandex serves GCE-compatible metadata), to check DNS before asking for a cert.
MYIP=${SERVER_IP:-$(curl -fsS -m 5 -H 'Metadata-Flavor: Google' \
  http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip || true)}
CERT=/etc/letsencrypt/live/$SITE_HOST/fullchain.pem
SEC='    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
    add_header X-Frame-Options DENY always;'

site_block() { # $1 = listen/TLS lines, $2 = extra lines
  cat <<NGX
server {
$1
    server_name $SITE_HOST;
    server_tokens off;
    root /opt/veil/current/site;
    index index.html;
    charset utf-8;
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml text/plain;
$SEC
${2:-}
    location ~ /\. { deny all; }
    location / { try_files \$uri \$uri.html \$uri/ =404; }
    error_page 404 /404.html;
}
NGX
}
api_block() { # $1 = listen/TLS lines, $2 = extra lines
  cat <<NGX
server {
$1
    server_name $API_HOST;
    server_tokens off;
    client_max_body_size 32k;
$SEC
${2:-}
    # Admin routes answer only on loopback (the nightly timer), never from outside.
    location /admin/ { return 404; }
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
NGX
}
ACME='    location ^~ /.well-known/acme-challenge/ { root /var/www/acme; }'
write_http() {
  if sudo test -f "$CERT"; then
    sudo tee /etc/nginx/sites-available/default >/dev/null <<NGX
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    server_tokens off;
    location /.well-known/acme-challenge/ { root /var/www/acme; }
    location / { return 301 https://\$host\$request_uri; }
}
NGX
  else
    # Before the certificate: the public site over HTTP; the API (tokens, wallets) only answers 503.
    { site_block "    listen 80 default_server;
    listen [::]:80 default_server;" "$ACME"
      cat <<NGX
server {
    listen 80;
    listen [::]:80;
    server_name $API_HOST;
    server_tokens off;
$ACME
    location / { return 503 "HTTPS is not set up yet\n"; }
}
NGX
    } | sudo tee /etc/nginx/sites-available/default >/dev/null
  fi
}
write_http
sudo nginx -t -q && sudo systemctl reload nginx
log "local http: $(curl -s -o /dev/null -w '%{http_code}' -H "Host: $SITE_HOST" http://127.0.0.1/)"

resolves() { # $1 = host
  for _ in 1 2 3 4 5; do
    [ -n "$MYIP" ] && [ "$(getent ahostsv4 "$1" | awk '{print $1; exit}')" = "$MYIP" ] && return 0
    sleep 3
  done
  return 1
}
for h in "$SITE_HOST" "$API_HOST"; do
  if ! resolves "$h"; then
    log "DNS for $h does not point at ${MYIP:-this server} yet; HTTPS skipped"
    exit 0
  fi
done
if ! sudo test -f "$CERT"; then
  sudo certbot certonly --webroot -w /var/www/acme -d "$SITE_HOST" -d "$API_HOST" --non-interactive \
    --agree-tos --register-unsafely-without-email --quiet
fi
TLS="    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    ssl_certificate     $CERT;
    ssl_certificate_key /etc/letsencrypt/live/$SITE_HOST/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;"
HSTS='    add_header Strict-Transport-Security "max-age=31536000" always;'
{ site_block "$TLS" "$HSTS"; api_block "$TLS" "$HSTS"; } | sudo tee "/etc/nginx/sites-available/$NAME" >/dev/null
sudo ln -sf "/etc/nginx/sites-available/$NAME" "/etc/nginx/sites-enabled/$NAME"
write_http
sudo nginx -t -q && sudo systemctl reload nginx
printf '#!/bin/sh\nsystemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh >/dev/null
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
log "https site: $(curl -s -o /dev/null -w '%{http_code}' --resolve "$SITE_HOST:443:127.0.0.1" "https://$SITE_HOST/")"
log "https api: $(curl -s -o /dev/null -w '%{http_code}' --resolve "$API_HOST:443:127.0.0.1" "https://$API_HOST/v1/cid")"
