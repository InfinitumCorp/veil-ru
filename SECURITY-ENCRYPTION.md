# Security: inf512-v1 encryption for veil-ru

**There is no "AES-512".** inf512-v1 means *512-bit key material*: a 512-bit master key,
AES-256-GCM (and AES-256-XTS in the reference library), HKDF-SHA-512, HMAC-SHA-512.

veil-ru is the Russia deployment repo: the app itself lives in
[InfinitumCorp/veil-vpn](https://github.com/InfinitumCorp/veil-vpn) (pinned by `SOURCE_SHA`).
The at-rest encryption of records inside the control database (wallets as per-record AES-256-GCM
envelopes) is implemented there (`control/atrest.js`, merged on main) and turns **on** here:

## What this repo covers

| Data | Where | Protection |
|---|---|---|
| Control DB wallets (sessions, payouts) | `/var/lib/veil-control/veil.db` | veil-vpn's `control/atrest.js` seals every wallet with AES-256-GCM, HKDF info binding each session id. Activated by provisioning `INF512_MASTER_KEY` on this server |
| Nightly database backups | `/var/backups/veil-control/veil-YYYYMMDD.db` | Whole-file AES-256-GCM envelope (frozen INF5 format) via `server/inf512-file.mjs`; HKDF info binds product `veil-ru`, purpose `db-backup` and the UTC backup date, so an envelope cannot be opened as another day |

## Master key

- `INF512_MASTER_KEY`: 64 random bytes, generated once on the server by `scripts/setup.sh`
  (`openssl rand -hex 64`) into `/etc/veil-control/secrets`, next to `TOKEN_SECRET`,
  `AGENT_SECRET` and `ADMIN_KEY`. That file is root-only (0600); systemd reads it as root and
  passes it to both the control API (`EnvironmentFile`) and the nightly backup job.
- One key per server/environment. Never printed, never copied off the box, never committed.
- Rotation: generate a new key, deploy it via the secrets file, then re-seal history
  (`node inf512-file.mjs open … <old key>` → `seal … <new key>`; `open` passes legacy plaintext
  through, so a plain→envelope migration is the same command). Old backups stay readable with
  the old key until deleted.
- Subkeys are derived per envelope from HKDF-SHA-512 with a fresh 32-byte salt; no subkey reuse.

## Migration

- Backups written before inf512 are plaintext SQLite. The nightly job writes `.raw` first and the
  sealer moves it into place only after a successful seal; if sealing fails, the plaintext file
  becomes the backup exactly as before — backups never get lost to an encryption error.
- `open` passes non-INF5 input through unchanged, so restoring any old pre-inf512 backup works.
- Pre-existing plaintext wallet rows migrate lazily on read/write inside veil-vpn's `atrest.js`.

## No-key behaviour (work-definition fallback)

Without `INF512_MASTER_KEY` set, nothing changes byte-for-byte: wallets stay plaintext, backups
stay plaintext, and the sealer copies the input through while printing one warning
(`INF512_MASTER_KEY is not set: writing plaintext`). A present-but-malformed key is a hard error
(exit 1), never silent plaintext.

## Deliberately NOT covered

- Transport/TLS and the VPN data plane (WireGuard etc.) — channel security, not at-rest.
- `/etc/veil-control/secrets`, `/etc/letsencrypt/.../privkey.pem` — consumed directly by systemd,
  nginx and certbot at boot before any unlock step could run; protected by root-only modes.
- `/etc/veil-control/env`, `nodes.json`, site files, release directories — not secret.
- Rollback of whole valid envelopes (an attacker with disk write access could swap yesterday's
  sealed backup over today's). Per-envelope MAC does not stop reordering; bind-by-date in the
  info string limits which day an envelope claims to be.
- Searchable fields kept plaintext by design in veil-vpn (session ids, hashes, usage counters).

Vendored reference: `third_party/inf512-v1` (upstream commit in `third_party/UPSTREAM.md`),
frozen envelope and known-answer vectors in `vectors/inf512-v1.json`. Tests: `node --test test/`.
Not FIPS validated.
