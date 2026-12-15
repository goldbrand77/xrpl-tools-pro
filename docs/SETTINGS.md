# Settings reference

Generated from `src/config/settings.js` by `node scripts/settings-doc.js`. Every setting is edited in the admin panel at `/admin/settings`.

**How a value is chosen:** the admin panel value (stored in MySQL `app_setting`) wins. If the panel has no value, the env variable is used. If neither is set, the built-in default applies. **Reset** removes the panel value. Changes take effect within 15 seconds, without a restart. The XRPL client, Xaman SDK and WalletConnect client rebuild themselves after a change.

**Secrets** (🔒) are stored AES-256-GCM-encrypted with `SETTINGS_ENC_KEY`, shown only as "set · ends 1234", and never returned by any API. Leaving the field empty keeps the stored value; **clear** removes it. The audit log records who changed which key and when, never the value.

Bootstrap values (`PORT`, `BIND_HOST`, `PUBLIC_URL`, `MYSQL_*` incl. `MYSQL_SOCKET`, `REDIS_URL`, `SESSION_SECRET`, `SETTINGS_ENC_KEY`, `ADMIN_WALLETS`, `REGISTRY_HUB`, `REGISTRY_SIGNING_KEY`, `REPOSITORIES_DIR`, `UPDATES_DIR`, `UPDATER_STATUS_DIR`) are env-only; see [development](DEVELOPMENT.md) and [install](INSTALL.md).

## XRPL node

The XRPL node the stack reads from and submits to.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `xrpl.node_primary` | wsUrl | `wss://s2.ripple.com` | `XRPL_NODE_PRIMARY` | Primary node. WebSocket URL (wss://). Use Test before you switch. |
| `xrpl.node_fallback` | wsUrl | `wss://s1.ripple.com` | `XRPL_NODE_FALLBACK` | Fallback node. Used when the primary node is unreachable. Leave empty to disable. |
| `xrpl.network` | one of mainnet, testnet, devnet | `mainnet` | `XRPL_NETWORK` | Network. Used for WalletConnect chain ids and wallet UX. |
| `xrpl.connect_timeout_ms` | int 1000–60000 | `8000` | `XRPL_CONNECT_TIMEOUT_MS` | Connect timeout (ms) |

## General

Name and branding shown to users and in wallet apps.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `app.name` | string | `XRPL TOOLS` | `APP_NAME` | App name |
| `app.description` | string | `Professional XRPL tool stack for the XRP community` | `APP_DESCRIPTION` | Description |
| `app.icon_url` | url | `(empty)` | `APP_ICON_URL` | Icon URL. Absolute https URL. Empty: PUBLIC_URL + /assets/logo/logo.png. Wallet apps only show icons that are publicly reachable. |
| `app.maintenance_mode` | bool | `false` | `APP_MAINTENANCE_MODE` | Maintenance mode. Blocks new logins for everyone except admins. |

## Connect

Login sessions.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `connect.enabled` | bool | `true` | `CONNECT_ENABLED` | Connect enabled |
| `session.ttl_days` | int 1–90 | `7` | `SESSION_TTL_DAYS` | Session lifetime (days). Sliding expiry: every visit extends the session. |

## Xaman

Login with Xaman (SignIn payload). Keys from the Xaman developer console.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `xaman.enabled` | bool | `true` | `XAMAN_ENABLED` | Xaman enabled |
| `xaman.api_key` | string | `(empty)` | `XAMAN_API_KEY` | API key |
| `xaman.api_secret` | secret 🔒 | `(empty)` | `XAMAN_API_SECRET` | API secret |

## WalletConnect

Login with WalletConnect v2. Project ID from the Reown dashboard.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `wc.enabled` | bool | `true` | `WALLETCONNECT_ENABLED` | WalletConnect enabled |
| `wc.project_id` | secret 🔒 | `(empty)` | `WALLETCONNECT_PROJECT_ID` | Project ID |
| `wc.name` | string | `(empty)` | `WALLETCONNECT_NAME` | Name shown in wallet. Empty: app name. |
| `wc.description` | string | `(empty)` | `WALLETCONNECT_DESCRIPTION` | Description shown in wallet. Empty: app description. |
| `wc.url` | url | `(empty)` | `WALLETCONNECT_URL` | dApp URL. Empty: PUBLIC_URL. |
| `wc.chain_id` | one of auto, xrpl:0, xrpl:1, xrpl:2 | `auto` | `WALLETCONNECT_CHAIN_ID` | Requested chain. auto: from network (mainnet xrpl:0, testnet xrpl:1, devnet xrpl:2). Requested as optional; the wallet's XRPL account is accepted. |
| `wc.icon_urls` | urlList | `(empty)` | `WALLETCONNECT_ICON_URLS` | Icon URLs. Comma-separated absolute URLs. Empty: app icon. |

## Passkey

Passkey registration and passkey login.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `webauthn.enabled` | bool | `true` | `WEBAUTHN_ENABLED` | Passkey enabled |
| `webauthn.onboarding_only` | bool | `false` | `WEBAUTHN_ONBOARDING_ONLY` | Registration during onboarding only. Off: users connected with Xaman/WalletConnect can add a passkey for passkey login. |
| `webauthn.rp_id` | string | `(empty)` | `WEBAUTHN_RP_ID` | RP ID. Empty: host of PUBLIC_URL. Changing it invalidates existing passkeys. |
| `webauthn.rp_name` | string | `(empty)` | `WEBAUTHN_RP_NAME` | RP name. Empty: app name. |
| `webauthn.expected_origin` | url | `(empty)` | `WEBAUTHN_EXPECTED_ORIGIN` | Expected origin. Empty: origin of PUBLIC_URL. |
| `webauthn.require_uv` | bool | `true` | `WEBAUTHN_REQUIRE_USER_VERIFICATION` | Require user verification |
| `webauthn.challenge_ttl_sec` | int 30–3600 | `300` | `WEBAUTHN_CHALLENGE_TTL_SEC` | Challenge TTL (s) |
| `webauthn.assertion_timeout_ms` | int 10000–600000 | `120000` | `WEBAUTHN_ASSERTION_TIMEOUT_MS` | Ceremony timeout (ms) |
| `webauthn.max_assertions_per_min` | int 1–600 | `12` | `WEBAUTHN_MAX_ASSERTIONS_PER_MINUTE` | Max assertions / minute |
| `webauthn.max_sign_attempts_per_min` | int 1–600 | `12` | `WEBAUTHN_MAX_SIGN_ATTEMPTS_PER_MINUTE` | Max sign attempts / minute |
| `webauthn.max_registrations_per_day` | int 1–100 | `5` | `WEBAUTHN_MAX_REGISTRATIONS_PER_DAY` | Max registrations / day |

## Passkey wallet

Wallet created in the browser; seed encrypted on the device and unlocked with the passkey.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `vault.enabled` | bool | `true` | `WEBAUTHN_DEVICE_VAULT_ENABLED` | Passkey wallet enabled. Shows 'Create wallet with passkey'. |
| `vault.require_prf` | bool | `true` | `WEBAUTHN_DEVICE_VAULT_REQUIRE_PRF` | Require PRF. When the device has no PRF and the PIN vault is on, the PIN vault is used. |
| `vault.require_uv` | bool | `true` | `WEBAUTHN_DEVICE_VAULT_REQUIRE_UV` | Require user verification for unlock |
| `vault.prf_retry` | int 0–2 | `2` | `WEBAUTHN_PRF_RETRY` | PRF retries |
| `vault.pin_enabled` | bool | `true` | `WEBAUTHN_PIN_VAULT_ENABLED` | PIN vault fallback |
| `vault.pin_min_length` | int 4–32 | `6` | `WEBAUTHN_PIN_VAULT_MIN_LENGTH` | PIN minimum length |
| `vault.pin_pbkdf2_iterations` | int 100000–5000000 | `310000` | `WEBAUTHN_PIN_VAULT_PBKDF2_ITERATIONS` | PIN PBKDF2 iterations |
| `vault.pin_max_attempts` | int 1–20 | `5` | `WEBAUTHN_PIN_VAULT_MAX_ATTEMPTS` | PIN max attempts |
| `vault.allow_manual_seed_prompt` | bool | `false` | `WEBAUTHN_ALLOW_MANUAL_SEED_PROMPT` | Allow manual seed prompt. Lets the browser ask for the seed when the vault can't be unlocked. Keep off. |

## Send and receive

XRP payments from the Wallet page. Every payment is signed in the user's own wallet; this server never holds keys.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `payments.send_enabled` | bool | `true` | `PAYMENTS_SEND_ENABLED` | Sending enabled. Off: the Wallet page shows balance, Receive and history only. Maintenance mode also pauses sending (admins excepted). |
| `payments.max_xrp` | int 1–100000 | `100000` | `PAYMENTS_MAX_XRP` | Maximum per payment (XRP). Upper limit for one payment. 100000 is the hard ceiling of this release. |
| `payments.max_per_hour` | int 1–1000 | `30` | `PAYMENTS_MAX_PER_HOUR` | Payments per user and hour. Started payments (signed or not) per wallet and hour. |

## Support and legal

The /support form and the operator details shown on the Terms of Service and Privacy Policy pages.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `support.enabled` | bool | `true` | `SUPPORT_ENABLED` | Support form enabled. Messages arrive in Admin -> Messages (bell icon). |
| `support.max_per_hour` | int 1–100 | `5` | `SUPPORT_MAX_PER_HOUR` | Max messages / hour per visitor |
| `legal.operator` | string | `(empty)` | `LEGAL_OPERATOR` | Operator. Person or company that runs this site, as named in the Terms and the Privacy Policy. Empty: app name. |
| `legal.address` | string | `(empty)` | `LEGAL_ADDRESS` | Operator address. Postal address, if the law of your country requires one. Empty: not shown. |
| `legal.contact_email` | string | `(empty)` | `LEGAL_CONTACT_EMAIL` | Contact email. Shown on the legal pages. Empty: the support form is the contact. |
| `legal.governing_law` | string | `(empty)` | `LEGAL_GOVERNING_LAW` | Governing law. For example: the laws of Germany. Empty: the law of the operator's place of business. |
| `legal.updated` | string | `(empty)` | `LEGAL_UPDATED` | Last updated. Date shown on both legal pages. Empty: the release date of this version. |

## Updates

New releases come from the registry hub, signed with its key. The server installs them; this app only asks for it.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `updates.auto` | one of off, security, all | `security` | `UPDATES_AUTO` | Install automatically. security: security fixes install by themselves, other releases wait for your click. all: every release in your channel. off: only by hand. |
| `updates.window_start_utc` | int 0–23 | `3` | `UPDATES_WINDOW_START_UTC` | Update window starts (hour, UTC). Automatic updates start only in the 3 hours from this hour. Updates by button start right away. |
| `updates.channel` | one of stable, beta | `stable` | `UPDATES_CHANNEL` | Channel. beta also offers release candidates. For test installs only. |

## Modules

Where the list of available modules comes from. The list is signed by the hub and checked here.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `registry.url` | url | `https://hub.xrpl.army/api/v1/registry/modules` | `REGISTRY_URL` | Registry URL. Hub that publishes the signed module list. |
| `registry.public_key` | string | `(empty)` | `REGISTRY_PUBLIC_KEY` | Registry public key. Empty: the hub keys built into this release. Set it only to trust another hub. |
