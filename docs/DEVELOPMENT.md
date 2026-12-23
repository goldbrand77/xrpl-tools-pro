# Development and manual setup

This guide is the **manual** setup (development, or servers you manage yourself). On a fresh Ubuntu server, use the one-line installer instead: [INSTALL.md](INSTALL.md).

Related: [settings reference](SETTINGS.md), [API reference](API.md).

## What runs

| Part | Role |
| --- | --- |
| Node.js ≥ 20 (`src/server.js`) | HTTP server on port **5890**: website, admin panel, API |
| MySQL 8+ | Accounts, sessions, passkeys, sign intents, settings, audit logs |
| Redis | Rate limits, pending connect requests, onboarding sessions, settings cache version |
| XRPL node | `wss://s2.ripple.com` by default, fallback `wss://s1.ripple.com` (admin panel → XRPL node). |

There is no Python, and no browser library is loaded from a CDN. xrpl.js and @simplewebauthn/browser are served from `node_modules`.

## 1. Install

```bash
git clone https://github.com/goldbrand77/xrpl-tools-pro.git && cd xrpl-tools-pro
npm ci
cp .env.example .env    # then edit, see below
```

## 2. Database and Redis

Create an empty database and a user with full rights on it:

```sql
CREATE DATABASE xrpl_tools CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'xrpl_tools'@'127.0.0.1' IDENTIFIED BY '…';
GRANT ALL ON xrpl_tools.* TO 'xrpl_tools'@'127.0.0.1';
```

Any Redis works. If the Redis server is shared with another app, use a separate DB number (`redis://…/3`) or a separate `REDIS_PREFIX`.

## 3. `.env` (bootstrap only)

| Variable | Required | Notes |
| --- | --- | --- |
| `PUBLIC_URL` | yes | The URL users open, e.g. `https://tools.example.com`. **Passkeys are bound to this host.** Must be https in production. |
| `PREVIOUS_PUBLIC_URL` | no | Only after moving the site to a new address: the old one. It then answers every page with a 301 to `PUBLIC_URL`, serves `/.well-known/webauthn` (so the old passkeys work on the new address in Chrome, Edge and Safari) and `/vault-move` (users bring their saved wallet over, still encrypted). Passkeys stay registered for the old domain. Installed servers set it with `sudo xrpl-tools move NEW_DOMAIN` (see [INSTALL](INSTALL.md#moving-to-a-new-address)). |
| `MYSQL_HOST/PORT/USER/PASSWORD/DB` | yes | |
| `REDIS_URL`, `REDIS_PREFIX` | yes | Defaults: `redis://127.0.0.1:6379/0`, `xt:` |
| `SESSION_SECRET` | yes | ≥ 32 chars: `openssl rand -base64 48` |
| `SETTINGS_ENC_KEY` | yes | 32 bytes: `openssl rand -hex 32`. Encrypts secret settings. Keep a backup: losing it means re-entering the Xaman secret and WalletConnect project ID. |
| `ADMIN_WALLETS` | yes in production | Comma-separated r-addresses. These wallets get **admin** at login. Everyone else is **user**. |
| `PORT` | no | Default 5890 |
| `TRUST_PROXY` | no | Express trust proxy, default `loopback` (nginx on the same host) |

The app refuses to start with a readable list if anything is wrong.

All other configuration (node, Xaman, WalletConnect, passkey, passkey wallet) lives in the **admin panel**. To log in the first time you only need one working login method. Passkey login and passkey wallet work without any keys, so a new install can be used right away.

## 4. Migrate and start

```bash
npm run migrate                      # applies src/db/migrations/00N_*.sql once, in order
pm2 start ecosystem.config.cjs && pm2 save
curl -s localhost:5890/readyz        # {"ok":true,...} when MySQL, Redis, migrations and XRPL node are OK
```

`npm start` works too. Both prefer IPv4 (`--dns-result-order=ipv4first`), because some XRPL nodes behind a CDN answer 503 over IPv6.

## 5. HTTPS

Put nginx (or Caddy) in front of port 5890 and terminate TLS there. Passkeys require https, except on `localhost`.

```nginx
location / {
  proxy_pass http://127.0.0.1:5890;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

## 6. First admin login

**Without `ADMIN_WALLETS`** the site starts in setup mode: run `npm run setup-code`, open `/setup`, enter the code, create or connect a wallet and claim admin. More admins can then be added under **Admin → Admins**.

**With `ADMIN_WALLETS`** (recovery path) the listed wallets are admins. Log in one of these ways:
- **Xaman:** set `XAMAN_API_KEY` and `XAMAN_API_SECRET` in `.env` (fallback values), restart, and use Connect → Xaman.
- **WalletConnect:** set `WALLETCONNECT_PROJECT_ID` in `.env` the same way.
- **Passkey wallet:** use *Create wallet with passkey* to create a new wallet, then put its address in `ADMIN_WALLETS` and restart.

Open `/admin` → **Settings**:
1. **XRPL node:** check the primary and fallback nodes, and use **Test primary** / **Test fallback**.
2. **Xaman:** enter the API key and secret from the Xaman developer console, then **Test saved keys**.
3. **WalletConnect:** enter the project ID from the Reown dashboard, then **Test saved project ID**. WalletConnect wallets only show your icon if `PUBLIC_URL` is publicly reachable.
4. **Passkey / Passkey wallet:** the defaults suit most sites. RP ID and origin default to the `PUBLIC_URL` host. **Changing the RP ID invalidates all existing passkeys.**

Values saved in the panel override the `.env` fallbacks. You can remove the fallbacks from `.env` afterwards.

## 7. Operating

- `/healthz` reports the process, `/readyz` reports dependencies (503 with details when one is down). The admin **Overview** shows the node (primary or fallback, ledger, reserves, latency), the login providers and counters.
- If the primary node fails, the app switches to the fallback node and tries the primary again every 60 s.
- **Maintenance mode** (Settings → General) blocks new logins for everyone except admin wallets.
- **Audit log** (`/admin/audit`) lists setting changes, passkey events and wallet onboarding events.
- Expired sessions are purged hourly.

## Development

```bash
npm run dev:services   # private MySQL :3307 + Redis :6391, data outside the system services
npm run migrate
npm run dev            # restarts on changes, :5890
npm test               # settings, security, sessions, passkeys (software authenticator), payments, setup, registry, updates, help
npm run test:e2e       # real Chrome + virtual authenticator, XRPL testnet + faucet (needs internet)
```

If AppArmor blocks the MySQL data dir, set `DEV_MYSQL_DATADIR=/tmp/xrpl-tools-mysql`.

Installer tests run in local QEMU/KVM VMs (Ubuntu cloud images): see `test/vm/vm.sh` (`up`, `push`, `ssh`, `reboot`, `down`) and `test/vm/wizard.mjs` (browser test of the setup wizard against a VM).
