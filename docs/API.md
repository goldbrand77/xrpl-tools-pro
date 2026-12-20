# API reference

Base: `/api/v1`. JSON in and out. Errors use `{ ok: false, error, code }`. Every non-GET request needs the CSRF token: send header `X-CSRF-Token` with the value of the `xt_csrf` cookie (pages also expose it in `<meta name="csrf-token">`). A foreign `Origin` header is refused.

**Seeds are never accepted.** Any API body with a seed-like field or value gets `400 SEED_PAYLOAD_REJECTED`.

## Connect and session

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/connect/config` | Which providers are enabled and configured, plus passkey and vault config |
| GET | `/session` | `{connected, account, provider, provider_display, passkey_active, role, access}`. Ends WalletConnect sessions whose topic no longer exists. |
| POST | `/session/logout` | Also disconnects the WalletConnect topic |
| POST | `/connect/xaman` | `{uuid, qr, open_url}` |
| GET | `/connect/xaman/:uuid` | `pending` / `rejected` / `expired` / `connected`. Only the browser that started it (cookie `xt_connect`) can redeem it. |
| POST | `/connect/wc` | `{payloadId, uri, qr}` |
| GET | `/connect/wc/:payloadId` | Same browser binding as Xaman |
| POST | `/connect/webauthn/start` | Passkey login options (discoverable credential) |
| POST | `/connect/webauthn/finish` | `{challenge_uid, response}` → session with provider `WEBAUTHN` |

## Passkeys

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/webauthn/register/options` | Actor: the onboarding session (proven wallet) or a connected session (unless `webauthn.onboarding_only`) |
| POST | `/webauthn/register/verify` | `{challenge_uid, response}` → `{credential_id, prf_enabled}` |
| GET | `/webauthn/credentials` | Active passkeys plus `device_vault` config |
| POST | `/webauthn/credentials/revoke` | `{credential_id}` |
| POST | `/webauthn/vault/event` | Vault telemetry, written to `webauthn_audit_log` (sanitized, no secrets) |
| POST | `/webauthn/sign/payment/start` | `{destination, amount_xrp, destination_tag?, credential_id?}` → `{intent_uid, challenge_uid, options, tx_json}`. Same checks and limits as `/send/start`; the server autofills Fee, Sequence and LastLedgerSequence. |
| POST | `/webauthn/sign/payment/finish` | `{intent_uid, challenge_uid, response, signed_tx_blob}`. The signed tx must equal `tx_json` exactly. Responds after the ledger **validated** it: `{tx_hash, ledger_index}`. |

## Send and receive

Logged-in wallet only. Every payment is signed in the user's own wallet; success is reported only after the validated ledger shows exactly the approved payment (account, destination, amount, tag, no partial payment).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/price` | No login. XRP price and RLUSD supply on the XRP Ledger: `rlusd` (per XRP), `at`, `age_s`, `change_24h` (percent or null), `supply` (or null), `supply_at`, `source` (`hub` or `ledger`). Always the mainnet price; on a test network only from the hub. 404 `PRICE_OFF` when switched off, 503 `NO_PRICE` when no source answers. |
| GET | `/wallet/summary` | Balance, reserve (base + owner count), available, network, explorer, `send {enabled, method, reason, max_xrp}`. `method` = provider of the session: `XAMAN`, `WALLETCONNECT` or `WEBAUTHN` (passkey wallet, signs in the browser). |
| GET | `/wallet/history?marker=` | Payments in and out and own swaps (`account_tx`), 25 transactions per page, opaque `marker` for the next page. Swap rows: `kind: "swap"`, `gave` and `got` (what moved, or what was asked when not filled), `filled`. |
| GET | `/wallet/events` | Server-sent events: `ready`, then `changed` `{hash}` whenever a confirmed transaction touched the account. |
| GET | `/wallet/receive?tag=` | `{uri, qr}`: QR code of `rAddress` or `rAddress?dt=TAG`. |
| POST | `/send/check` | `{destination, amount_xrp, destination_tag?}` → `{can_send, errors[], warnings[]}`: funds above the reserve, destination not activated (needs the base reserve), `lsfRequireDestTag`, `lsfDisallowXRP` (warning), deposit authorization. |
| POST | `/send/start` | Same body. Runs the checks again, then: Xaman payload (`{send_id, qr, open_url}`, expires after 1 min) or WalletConnect `xrpl_signTransaction` (`{send_id}`). `LastLedgerSequence` = validated + 300. Passkey sessions get `409 USE_PASSKEY_SIGNER` and use `/webauthn/sign/payment/*`. |
| GET | `/send/status/:send_id` | `pending` → `submitted` → `success` / `failed` / `rejected` / `expired`, with `tx_hash`, `ledger_index`, `explorer_url`. Bound to the wallet that started it. WalletConnect wallets that return no hash are found in the sender's validated transactions. |
| POST | `/send/cancel/:send_id` | Withdraws a Xaman request that was not opened yet. |
| GET | `/address-book` | The user's saved recipients, sorted by name: `entries[] {id, name, address, destination_tag, group, note}`, `max` (500). Private to the logged-in user. |
| POST | `/address-book` | `{name, address, destination_tag?, group?, note?}` → `201 {entry}`. Name 1–80 characters, valid classic address (not your own), tag 0–4294967295, group up to 40, note up to 500. `409 DUPLICATE_ENTRY` when the address and tag are already saved, `409 BOOK_FULL` at 500 entries. |
| POST | `/address-book/:id` | Same body: changes the entry. `404` for another user's entry. |
| POST | `/address-book/:id/delete` | Deletes the entry. |

Every payment carries one memo, `MemoType` `text/plain`, `MemoData` "Sent with XRPL TOOLS by xrpl.army" (hex), the same for all three signing paths; `/send/check` returns it as `payment.memo`, history rows as `memo` (first readable text memo).

Limits (admin settings, group *Send and receive*): sending on/off, maximum per payment (≤ 100 000 XRP), payments per wallet and hour. Maintenance mode pauses sending for non-admins. Every payment is written to `payment_log` and shown in the admin audit log.

## Swap and orders (XRP / RLUSD)

All under `/api/v1`, session required. RLUSD issuers are fixed in code per network; a network without RLUSD answers `503 SWAP_TOKEN_MISSING`.

| Method | Path | Notes |
|---|---|---|
| GET | `/swap/info` | `enabled`, `reason`, `method`, `slippage_bps {min, max, step, default}` (0–1000, default 50), `max_xrp`, `platform_fee_bps`, balances (`xrp_available`, `rlusd_balance`, `rlusd_trustline`, `rlusd_frozen`). |
| GET | `/swap/market` | Order book (`asks`, `bids`: up to 15 levels `[price, xrp, rlusd]`, best first) and AMM pool (`xrp`, `rlusd`, `price`, `fee_pct`), cached 5 s. |
| GET | `/swap/chart?interval=` | Candles of XRP in RLUSD (mainnet) from the module hub, signed (`xrpl-tools-candles/1`), interval `5m` `15m` `1h` `4h` `1d`. Needs the price and the hub check-in switched on. |
| POST | `/swap/quote` | `{direction: XRP_RLUSD|RLUSD_XRP, amount, limit_bps}` → quote from the node's `simulate` (expected amount, minimum after slippage, price impact, platform fee), valid 30 s, used once. |
| POST | `/swap/start` | `{quote_id, impact_confirmed?}`. The server builds one OfferCreate `tfSell | tfFillOrKill` from the stored quote. With a platform fee above 0: one `Batch` (`tfAllOrNothing`) with the swap and the fee payment, one signature. Xaman payload or WalletConnect request, as for Send. |
| GET | `/swap/status/:id` | As `/send/status`, plus `gave`, `got` (what really moved) and `fee {xrp, status: PAID | UNCONFIRMED | NOT_CHARGED}`. `killed: true` when the price moved and nothing was swapped. |
| POST | `/swap/cancel/:id` | Withdraws a Xaman request that was not opened yet. |
| POST | `/swap/passkey/start`, `/swap/passkey/finish` | Passkey wallet: the same transaction, signed in the browser. |
| GET | `/order/open` | The wallet's open XRP / RLUSD offers: `sequence`, `direction`, `give`, `get`, `price`, `expires_at`. |
| GET | `/order/filled` | Fills of the wallet's orders from its last 200 transactions (taken by others, or filled when placed), at most 50. Swaps are left out. |
| POST | `/order/check` | `{direction, amount, price, expiry: none|1d|7d|30d}` or `{cancel: sequence}` → the review lines. |
| POST | `/order/start` | Same body. An order is an OfferCreate `tfSell` (no fill-or-kill) with optional `Expiration`; a cancel is an OfferCancel of an own open order. No platform fee on orders. |
| GET | `/order/status/:id` | As `/send/status`, plus `open` (rest of the order on the book) and the message of what filled at once. |
| POST | `/order/withdraw/:id` | Withdraws a Xaman request that was not opened yet. |
| POST | `/order/passkey/start`, `/order/passkey/finish` | Passkey wallet. |

Memos: "Swapped", "Paid swap fee", "Placed order", "Canceled order", each followed by "with XRPL TOOLS by xrpl.army". Admin settings, group *Swap*: on/off, maximum per swap, swaps per user and hour, platform fee in percent (default 0) and fee wallet. Every swap is written to `swap_log`.

## Passkey wallet onboarding

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/onboarding/config` | Enabled flag, vault config, onboarding session state |
| POST | `/onboarding/passkey/start` | Starts onboarding (cookie `xt_onboarding`, 1 h) → `{proof_nonce, proof_memo_type}` |
| POST | `/onboarding/wallet` | `{proof_blob}`: an AccountSet signed by the new wallet with `Fee "0"`, `Sequence 0`, `LastLedgerSequence 1` and a memo `xrpl-tools/onboarding-proof` = nonce. It can never apply on the ledger. Binds the proven address to the onboarding session. |
| POST | `/onboarding/complete` | Needs a proven wallet and at least 1 active passkey → session `WEBAUTHN` |
| POST | `/onboarding/reset` | |
| GET | `/onboarding/account-status` | `FUNDED` / `UNFUNDED` and balance of the connected wallet |

## Admin (HTML, admin wallets only)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/admin` | Overview: node, providers, counters, recent changes |
| GET | `/admin/settings` | List of the setting groups |
| GET | `/admin/settings/:group` | One group |
| POST | `/admin/settings/:group` | Form post (`_csrf` field). 303 on success, 422 with field errors. |
| POST | `/admin/test/xrpl` | `{url?}`: test a node URL (may be unsaved) |
| POST | `/admin/test/xaman` | Pings Xaman with the saved keys |
| POST | `/admin/test/walletconnect` | Initializes the relay with the saved project ID |
| GET | `/admin/audit` | Admin, passkey and onboarding audit logs |
| GET | `/admin/admins` | Admin wallets: from `ADMIN_WALLETS` (env, read-only) and from the database |
| POST | `/admin/admins/add` | `wallet`: gives the wallet `user_account.role = 'admin'`. Audit `ADMIN_ADD`. |
| POST | `/admin/admins/remove` | `wallet`. Env admins and the last admin cannot be removed. Audit `ADMIN_REMOVE`. |
| GET | `/admin/modules` | Module list from the registry hub (read-only). On a hub it also shows the hub's public key. |
| POST | `/admin/modules/refresh` | Fetch the list now. Audit `REGISTRY_REFRESH`. |
| GET | `/admin/updates` | Installed release, release on offer (with notes, security flag), pending request, last updater result |
| POST | `/admin/updates/check` | Fetch the release list now. Audit `UPDATE_CHECK`. |
| POST | `/admin/updates/install` | `tag`: must be the release on offer. Writes `UPDATES_DIR/request/request.json` for the root updater (nothing is installed by the app). Audit `UPDATE_REQUEST`. |
| POST | `/admin/updates/cancel` | Withdraw a request the updater has not picked up. Audit `UPDATE_CANCEL`. |

## Setup wizard (HTML, only while no admin exists)

While no admin exists (no `ADMIN_WALLETS`, no `user_account.role = 'admin'`), every page redirects to `/setup` (GET → 303, other methods → 503 `SETUP_REQUIRED`). The connect API, `/wallet/create`, static files, `/healthz` and `/readyz` stay open. Once an admin exists, `/setup` is gone for good.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/setup` | Step 1 (code), 2 (connect a wallet) or 3 (claim) |
| POST | `/setup/code` | `code`: the one-time setup code from the installer (`xrpl-tools setup-code` issues a new one). Rate-limited per IP (10 per 15 min), 50 wrong codes in total lock it; a new code unlocks it. Sets the `xt_setup` cookie (30 min). |
| POST | `/setup/providers` | Optional, needs `xt_setup`: `xaman_api_key` + `xaman_api_secret` (checked with a Xaman ping first) and/or `wc_project_id`. Saved like Admin → Settings (secrets encrypted, audit actor `setup`). Rate-limited. |
| POST | `/setup/claim` | Needs `xt_setup` and a connected wallet. Makes that wallet the first admin in one transaction. Audit `SETUP_CLAIM_ADMIN`. → `/admin?welcome=1` |

## Registry

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/v1/registry/modules` | Hub installs only (`REGISTRY_HUB=1`), otherwise 404. `{document, signature, key_id}`: `document` is the exact signed JSON string (`format` `xrpl-tools-registry/1`, `hub`, `issued_at`, `modules[]`), `signature` is Ed25519 over it (base64). Cached 5 min. |
| GET | `/api/v1/registry/releases` | Hub installs only. Same envelope, same key. `document`: `format` `xrpl-tools-releases/1`, `hub`, `issued_at`, `releases[]` with `version`, `tag` (`v` + version), `commit` (40 hex), `channel` (`stable`/`beta`; release candidates are always beta), `security`, `notes`, `min_from`, `extension_api`, `published_at`, `rollout_at`. Read from `releases.json` next to the module folders, re-signed when it changes. |

### Updates

- **Hub**: `xrpl-tools release publish vX.Y.Z [--security] [--notes T] [--channel stable|beta] [--min-from vX.Y.Z] [--now | --rollout-hours N]` reads the tag's commit from the configured repository and adds the entry. `rollout_at` defaults to 24 h later (staged rollout). A published tag can't be republished with another commit. `release withdraw vX.Y.Z` removes an entry.
- **Installation**: the list URL is the registry URL with `/modules` → `/releases`; it is verified with the registry key(s) and cached in `registry_cache` row 2 (older lists are refused). Checked every 6 h by servers with `UPDATES_DIR` set. On offer: the newest release in the install's channel that is newer than the installed tag (`RELEASE` file), rolled out, and reachable directly (`min_from`); security counts if any release on the way is a security fix.
- **Auto-update** (`updates.auto` off / security / all, `updates.window_start_utc`, 3-hour window): writes a request with reason `auto` (audit `UPDATE_AUTO`). Never for a release that failed here before or that raises `extension_api`.
- **Root updater**: `xrpl-tools-updater.timer` runs `xrpl-tools updater-run` every minute. It reads only the tag from the request, deletes the request, gets the tag's commit from the signed list (`scripts/release-check.js`, exit 3 = not listed), and runs `xrpl-tools update TAG --commit HASH`, which clones the tag and refuses it unless `HEAD` is that commit, before running anything from the new release. Status: `UPDATER_STATUS_DIR/status.json` (`/opt/xrpl-tools/updater`, root-owned) and `last-update.log`; `alive` is touched every run.
- Manual `xrpl-tools update vX` checks the commit too when the tag is in the signed list; otherwise it warns and installs because it was named (`--signed-only` refuses instead).

## Health

`GET /healthz`: process, `{ok, version, uptime_s}`. `GET /readyz`: MySQL, migrations, Redis, XRPL node. Returns 503 with `checks` when one is down.
