# veil-ru — inf512-v1 survey (Step 1)

## What the product actually persists

veil-ru is the Russia *deployment* repo: the app code lives in InfinitumCorp/veil-vpn (pinned by
SOURCE_SHA). What the scripts HERE create and manage on the `veil-russia` server:

| Store | Created by | Sensitivity | inf512 decision |
|---|---|---|---|
| `/var/backups/veil-control/veil-YYYYMMDD.db` (7 kept, nightly `sqlite3 .backup`) | `scripts/setup.sh` (veil-nightly.service) | Full copy of the control DB: sessions, Cumulus ID links, wallets, minutes, payouts. Today written as plaintext SQLite under 0600 in a world-shared backup dir | **AES-256-GCM envelope** (whole-file, NODE reference impl) keyed off `INF512_MASTER_KEY`; HKDF info binds the UTC backup date, so an envelope moved to another day fails authentication |
| `/etc/veil-control/secrets` (`TOKEN_SECRET`, `AGENT_SECRET`, `ADMIN_KEY`) | `scripts/setup.sh`, once, root-only 0600 | Signing/admin secrets consumed by systemd EnvironmentFile and the nightly curl | Add `INF512_MASTER_KEY` (64 random bytes hex) here so the control API (veil-vpn `core.js`) turns its wallet-at-rest GCM envelopes ON for this server. File stays plaintext-by-necessity: systemd and the shell read it. Root-only 0600 preserved |
| `/var/lib/veil-control/veil.db` (live DB) | veil-vpn `control/server.js` | Wallet columns become per-record GCM envelopes via the master key provisioned above (implemented in veil-vpn PR, merged) | covered *through* the key provisioning; veil-ru adds no DB code |
| `/etc/veil-control/env`, `/etc/veil-control/nodes.json` | `scripts/setup.sh` | Settings + node list; no secrets | left as-is, documented |
| TLS private key (`/etc/letsencrypt/.../privkey.pem`) | certbot | Consumed directly by nginx/certbot | left as-is (mode-managed by certbot); documented |
| Release dirs `/opt/veil/releases/<sha>` | `scripts/deploy.sh` | Public site + API code | not secret |

## Chosen scope for this repo

1. Provision `INF512_MASTER_KEY=openssl rand -hex 64` inside the once-generated secrets file.
2. Seal the nightly DB backup with the vendored inf512-v1 reference (`node` GCM envelope, frozen
   format). No stock `openssl enc` AEAD is relied on beyond what the reference uses internally; the
   CLI wraps/opens files and fails loudly on a malformed key, warns once and falls back to the
   previous plaintext behaviour when no key is configured.
3. Package the seal/open helper with the app so the systemd unit can call it at
   `/opt/veil/current/app/inf512-file.mjs`.
4. Tests: KATs from the shared vectors, round-trip through the exact CLI invocation the unit makes,
   tamper, wrong key, wrong info/date, legacy-plaintext restore path, no-key fallback (+ warning,
   once), node-vs-web parity, and a guard asserting `setup.sh` really routes backups through the
   sealer.

## Deliberately out of scope

- Transport/TLS (channel, not at-rest); VPN data-plane crypto (lives in veil-vpn/WireGuard).
- Secrets/TLS key FILES: they are inputs to other daemons (systemd, nginx, certbot); sealing them
  would break boot. Root-only modes instead.
- Site static files, release directories: public.
- Rollback of the live DB's own rows (veil-vpn's scope).
