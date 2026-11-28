# veil-ru

VEIL</> VPN in Russia, by **Infinitum Corporation®**: the public site and the control API on their own
Yandex Cloud server. Russian users' sessions, Cumulus ID links, wallets, minutes and payouts live only in
this server's database. This repo holds only what is specific to the Russia copy: server setup, TLS,
backups and checks. The code stays in [InfinitumCorp/veil-vpn](https://github.com/InfinitumCorp/veil-vpn),
pinned by commit in `site.env`. No secrets are in this repo.

## What runs where

| | |
|---|---|
| Server | `veil-russia`, Yandex Cloud, Ubuntu 24.04, 2 vCPU / 4 GB / 20 GB SSD, `infinitum-product-sg` |
| Site | `https://ru.infinitumveilvpn.app`: landing page, privacy policy, app sign-in return page. nginx serves it from `/opt/veil/current/site` |
| Control API | `https://ru-api.infinitumveilvpn.app`: veil-vpn's `control/server.js` (Node 24, `node:sqlite`) as `veil-control.service`, user `veil`, on `127.0.0.1:8787` only, behind nginx. `/admin/` is not reachable from outside |
| Data | `/var/lib/veil-control/veil.db` (0700, user `veil`) |
| Nightly (00:10 UTC) | `veil-nightly.timer`: closes yesterday's reward pool over loopback, then copies the database with `sqlite3 .backup` to `/var/backups/veil-control` (7 kept); then the daily disk snapshot |
| Sign-in | Cumulus ID Russia, `https://ru-id.cumuluscloud.app`, client `veil-vpn` (origin `ru.infinitumveilvpn.app` is already registered) |
| Secrets | `TOKEN_SECRET`, `AGENT_SECRET`, `ADMIN_KEY`: made on the server once in `/etc/veil-control/secrets` (root-only), never printed or copied off |
| Premium | Off here (`BILLING_ME_URL=`): the billing hub is abroad, so no Russian user's token is sent there |
| TLS | One Let's Encrypt certificate for both names (webroot, no email), renewed by `certbot.timer`. Until it exists the site answers over HTTP and the API answers 503 |

Releases are one directory per source commit in `/opt/veil/releases` (3 kept). The site is built on the PC
with `CID_ISSUER=https://ru-id.cumuluscloud.app` and `CONTROL_URL=https://ru-api.infinitumveilvpn.app`;
VEIL has no third-party packages, so the server needs no GitHub or npm.

## VPN nodes

The control API starts with an empty node list (`/etc/veil-control/nodes.json`, never overwritten by
setup). A node is handed out only after its agent trusts this server's `AGENT_SECRET` and its tokens are
signed with this server's `TOKEN_SECRET`. Wiring the Russian nodes (`infinitum-product-1/2/3`, live today
with the global API) to this server is a separate, deliberate step: it changes live VPN servers.

The Russian apps (Android, extension) point at this API when built with
`CONTROL_URL=https://ru-api.infinitumveilvpn.app CID_ISSUER=https://ru-id.cumuluscloud.app
CID_RETURN=https://ru.infinitumveilvpn.app/app-signin/?to=ext`.

## Deploy or upgrade

```bash
# bump SOURCE_SHA in site.env to a newer InfinitumCorp/veil-vpn main commit, then:
bash scripts/deploy.sh
bash scripts/check.sh
```

`deploy.sh` downloads the pinned commit, builds the site, packages it with the control API, uploads it and
runs `scripts/setup.sh` on the server over SSH, with retries because SSH from outside Russia is flaky at
times. `setup.sh` is safe to re-run.

## First time

1. Create the server (see `infra/yandex-cloud.md` in InfinitumCorp/infinitum-revenue for the standard
   shape), reserve a static IP, add its disk to the `daily-data-servers` snapshot schedule.
2. Add `veil-russia` to `~/.ssh/config` on the PC (user `yc-user`, key `yandex_infinitum`).
3. `bash scripts/deploy.sh`.
4. Point DNS-only `A` records `ru.infinitumveilvpn.app` (today on `russia-web`) and
   `ru-api.infinitumveilvpn.app` at the static IP, then run `bash scripts/deploy.sh` again for HTTPS.
5. Run the `check` workflow by hand (Actions → check → Run workflow) to test from outside.

## Checks

`scripts/check.sh`: site home and sign-in return page 200, the API signs in at Cumulus ID Russia, `/admin/`
hidden, `/v1/me` needs a session, HTTP → HTTPS 301, HSTS and `nosniff` on both names. CI runs
`shellcheck`, validates `site.env`, builds the package and starts the control API from it on loopback on
every push; the live check is manual only.
