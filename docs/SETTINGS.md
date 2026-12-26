# Settings reference

Generated from `src/config/settings.js` by `node scripts/settings-doc.js`. Every setting is edited in the admin panel at `/admin/settings`.

**How a value is chosen:** the admin panel value (stored in MySQL `app_setting`) wins. If the panel has no value, the env variable is used. If neither is set, the built-in default applies. **Reset** removes the panel value. Changes take effect within 15 seconds, without a restart. The XRPL client, Xaman SDK and WalletConnect client rebuild themselves after a change.

**Secrets** (🔒) are stored AES-256-GCM-encrypted with `SETTINGS_ENC_KEY`, shown only as "set · ends 1234", and never returned by any API. Leaving the field empty keeps the stored value; **clear** removes it. The audit log records who changed which key and when, never the value.

Bootstrap values (`PORT`, `BIND_HOST`, `PUBLIC_URL`, `MYSQL_*` incl. `MYSQL_SOCKET`, `REDIS_URL`, `SESSION_SECRET`, `SETTINGS_ENC_KEY`, `ADMIN_WALLETS`, `REGISTRY_HUB`, `REGISTRY_SIGNING_KEY`, `REPOSITORIES_DIR`, `UPDATES_DIR`, `UPDATER_STATUS_DIR`) are env-only; see [development](DEVELOPMENT.md) and [install](INSTALL.md).

## XRPL node

The connection to the XRP Ledger.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `xrpl.node_primary` | wsUrl | `wss://s2.ripple.com` | `XRPL_NODE_PRIMARY` | Primary node. Address of the XRPL node, starting with wss://. Test it before you save. |
| `xrpl.node_fallback` | wsUrl | `wss://s1.ripple.com` | `XRPL_NODE_FALLBACK` | Fallback node. Used when the primary node can't be reached. Leave empty for none. |
| `xrpl.network` | one of mainnet, testnet, devnet | `mainnet` | `XRPL_NETWORK` | Network. mainnet is the real network. Switching changes the ledger for everyone. |
| `xrpl.connect_timeout_ms` | int 1000–60000 | `8000` | `XRPL_CONNECT_TIMEOUT_MS` | Connection timeout (ms) |

## General

Name and description of your site.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `app.name` | string | `XRPL TOOLS` | `APP_NAME` | Site name |
| `app.description` | string | `Professional XRPL tool stack for the XRP community` | `APP_DESCRIPTION` | Description |
| `app.icon_url` | url | `(empty)` | `APP_ICON_URL` | Icon for wallet apps. Public https address of an image. Empty: the standard logo. |
| `price.show` | bool | `true` | `PRICE_SHOW` | Show the XRP price. On Home, My Account and the admin overview. Price in RLUSD, from the XRP Ledger. |
| `app.home` | one of universe, classic | `universe` | `APP_HOME` | Home page. The AMM universe reads its data from the module hub. A published Website Builder home page comes first. |
| `app.maintenance_mode` | bool | `false` | `APP_MAINTENANCE_MODE` | Maintenance mode. New logins and sending pause for everyone except admins. |

## Connect

Rules for every login.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `connect.enabled` | bool | `true` | `CONNECT_ENABLED` | Login allowed |
| `session.ttl_days` | int 1–90 | `7` | `SESSION_TTL_DAYS` | Stay logged in (days). Every visit starts the time again. |

## Xaman

You get the keys in the Xaman developer console (apps.xumm.dev).

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `xaman.enabled` | bool | `true` | `XAMAN_ENABLED` | Login with Xaman |
| `xaman.api_key` | string | `(empty)` | `XAMAN_API_KEY` | API key |
| `xaman.api_secret` | secret 🔒 | `(empty)` | `XAMAN_API_SECRET` | API secret |

## WalletConnect

You get the project ID at dashboard.reown.com.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `wc.enabled` | bool | `true` | `WALLETCONNECT_ENABLED` | Login with WalletConnect |
| `wc.project_id` | secret 🔒 | `(empty)` | `WALLETCONNECT_PROJECT_ID` | Project ID |
| `wc.name` | string | `(empty)` | `WALLETCONNECT_NAME` | Name shown in the wallet. Empty: site name. |
| `wc.description` | string | `(empty)` | `WALLETCONNECT_DESCRIPTION` | Description shown in the wallet. Empty: site description. |
| `wc.url` | url | `(empty)` | `WALLETCONNECT_URL` | Site address shown in the wallet. Empty: this site's address. |
| `wc.chain_id` | one of auto, xrpl:0, xrpl:1, xrpl:2 | `auto` | `WALLETCONNECT_CHAIN_ID` | Network requested from the wallet. auto follows your XRPL network. |
| `wc.icon_urls` | urlList | `(empty)` | `WALLETCONNECT_ICON_URLS` | Icons shown in the wallet. Image addresses, separated by commas. Empty: the site icon. |

## Passkey

Login with fingerprint, face or device PIN.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `webauthn.enabled` | bool | `true` | `WEBAUTHN_ENABLED` | Login with passkey |
| `webauthn.onboarding_only` | bool | `false` | `WEBAUTHN_ONBOARDING_ONLY` | Passkeys only for new wallets. Off: people who use Xaman or WalletConnect can add a passkey too. |
| `webauthn.rp_id` | string | `(empty)` | `WEBAUTHN_RP_ID` | Domain of the passkeys. Careful: changing it makes all existing passkeys useless. Empty: this site's domain. |
| `webauthn.rp_name` | string | `(empty)` | `WEBAUTHN_RP_NAME` | Name shown with the passkey. Empty: site name. |
| `webauthn.expected_origin` | url | `(empty)` | `WEBAUTHN_EXPECTED_ORIGIN` | Allowed site address. Empty: this site's address. |
| `webauthn.require_uv` | bool | `true` | `WEBAUTHN_REQUIRE_USER_VERIFICATION` | Require fingerprint, face or PIN |
| `webauthn.challenge_ttl_sec` | int 30–3600 | `300` | `WEBAUTHN_CHALLENGE_TTL_SEC` | Login request valid for (seconds) |
| `webauthn.assertion_timeout_ms` | int 10000–600000 | `120000` | `WEBAUTHN_ASSERTION_TIMEOUT_MS` | Time to confirm on the device (ms) |
| `webauthn.max_assertions_per_min` | int 1–600 | `12` | `WEBAUTHN_MAX_ASSERTIONS_PER_MINUTE` | Login attempts per minute |
| `webauthn.max_sign_attempts_per_min` | int 1–600 | `12` | `WEBAUTHN_MAX_SIGN_ATTEMPTS_PER_MINUTE` | Signing attempts per minute |
| `webauthn.max_registrations_per_day` | int 1–100 | `5` | `WEBAUTHN_MAX_REGISTRATIONS_PER_DAY` | New passkeys per day |

## Passkey wallet

Wallets that people create in their browser. The secret key stays on their device.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `vault.enabled` | bool | `true` | `WEBAUTHN_DEVICE_VAULT_ENABLED` | Create wallets with a passkey. Shows the button "Create wallet with passkey". |
| `vault.require_prf` | bool | `true` | `WEBAUTHN_DEVICE_VAULT_REQUIRE_PRF` | Prefer protection by the passkey itself. Devices that can't do this use the PIN, if it is allowed. |
| `vault.require_uv` | bool | `true` | `WEBAUTHN_DEVICE_VAULT_REQUIRE_UV` | Require fingerprint, face or PIN to unlock |
| `vault.prf_retry` | int 0–2 | `2` | `WEBAUTHN_PRF_RETRY` | Repeat attempts with the passkey |
| `vault.pin_enabled` | bool | `true` | `WEBAUTHN_PIN_VAULT_ENABLED` | Allow a PIN as backup. For devices whose passkey can't protect the wallet by itself. |
| `vault.pin_min_length` | int 4–32 | `6` | `WEBAUTHN_PIN_VAULT_MIN_LENGTH` | Minimum length of the PIN |
| `vault.pin_pbkdf2_iterations` | int 100000–5000000 | `310000` | `WEBAUTHN_PIN_VAULT_PBKDF2_ITERATIONS` | Strength of the PIN encryption. Higher is safer and slower. |
| `vault.pin_max_attempts` | int 1–20 | `5` | `WEBAUTHN_PIN_VAULT_MAX_ATTEMPTS` | Wrong PIN attempts allowed |
| `vault.allow_manual_seed_prompt` | bool | `false` | `WEBAUTHN_ALLOW_MANUAL_SEED_PROMPT` | Let users type their seed. Keep this off. It helps only if a wallet can't be unlocked any more. |

## Social login

People join with X or Google. Their new wallet is created in their browser and secured with a passkey.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `social.x_enabled` | bool | `false` | `SOCIAL_X_ENABLED` | Join with X. Shows "Continue with X" in the connect window. Needs the client ID and secret below and the passkey wallet. |
| `social.x_client_id` | string | `(empty)` | `SOCIAL_X_CLIENT_ID` | X client ID (OAuth 2.0). X developer portal → your app → Keys and tokens → OAuth 2.0 Client ID and Client Secret (not the Consumer Key, Consumer Key Secret or Bearer Token). Callback address: your site + /api/v1/onboarding/social/x/callback |
| `social.x_client_secret` | secret 🔒 | `(empty)` | `SOCIAL_X_CLIENT_SECRET` | X client secret (OAuth 2.0) |
| `social.google_enabled` | bool | `false` | `SOCIAL_GOOGLE_ENABLED` | Join with Google. Shows "Continue with Google" in the connect window. Needs the client ID and secret below and the passkey wallet. |
| `social.google_client_id` | string | `(empty)` | `SOCIAL_GOOGLE_CLIENT_ID` | Google client ID. Google Cloud console → Credentials → OAuth client ID (Web application). Redirect URI: your site + /api/v1/onboarding/social/google/callback |
| `social.google_client_secret` | secret 🔒 | `(empty)` | `SOCIAL_GOOGLE_CLIENT_SECRET` | Google client secret |

## Send and receive

XRP payments under My Account. People sign them in their own wallet.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `payments.send_enabled` | bool | `true` | `PAYMENTS_SEND_ENABLED` | Sending allowed. Off: My Account shows balance, Receive and history only. |
| `payments.max_xrp` | int 1–100000 | `100000` | `PAYMENTS_MAX_XRP` | Maximum per payment (XRP). At most 100000. |
| `payments.max_per_hour` | int 1–1000 | `30` | `PAYMENTS_MAX_PER_HOUR` | Payments per user and hour. Payments that were started but not signed count too. |

## Swap

Swap XRP and RLUSD under My Account, on the exchange of the XRP Ledger. People sign in their own wallet.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `swap.enabled` | bool | `true` | `SWAP_ENABLED` | Swap allowed. Off: no Swap card in My Account. |
| `swap.max_xrp` | int 1–100000 | `10000` | `SWAP_MAX_XRP` | Maximum per swap (XRP). RLUSD counts at the current price. |
| `swap.pair_min_tvl_xrp` | int 0–10000000 | `1000` | `SWAP_PAIR_MIN_TVL_XRP` | Token/token pools: least size (XRP). Swaps inside a pool of two tokens (no XRP side) are offered only when both sides together are worth at least this much XRP. Smaller pools move too much with every swap. |
| `swap.max_per_hour` | int 1–1000 | `10` | `SWAP_MAX_PER_HOUR` | Swaps per user and hour. Swaps that were started but not signed count too. |
| `swap.fee_percent` | number 0–3, step 0.1 | `0` | `SWAP_FEE_PERCENT` | Platform fee (%). 0 = no fee. For example 0.5 = 0.5 % or 0.25 = 0.25 %. At most 3 %. The arrows move 0.1 %, typing allows two decimals. Paid in XRP, only when the swap went through. |
| `swap.fee_account` | string | `(empty)` | `SWAP_FEE_ACCOUNT` | Fee wallet. Receives the platform fee. Needed when the fee is above 0. |
| `swap.fee_destination_tag` | string | `(empty)` | `SWAP_FEE_DESTINATION_TAG` | Destination tag of the fee wallet. Only if the fee wallet needs one, for example at an exchange. |

## Search engines

Public pages for every token and pool, sitemaps and robots.txt.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `seo.public_pages` | bool | `false` | `SEO_PUBLIC_PAGES` | Token and pool pages. A public page for every token and pool of the AMM universe (/tokens, /token/…, /pools), listed in the sitemap. Leave it off unless this site should be found for token searches: many sites with the same pages compete with each other. |
| `seo.news_url` | url | `(empty)` | `SEO_NEWS_URL` | News site. Public https address of a news site about the XRP Ledger market that belongs to you. Token pages link to it. Empty: no link. |
| `seo.min_xrp` | int 100–1000000 | `1000` | `SEO_MIN_XRP` | Indexed from (XRP). Only pools with at least this much XRP and without high risk are shown to search engines. Smaller pools still have a page, marked noindex. |

## Support

The form where visitors write to you.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `support.enabled` | bool | `true` | `SUPPORT_ENABLED` | Support form. Messages arrive under Admin → Messages. |
| `support.max_per_hour` | int 1–100 | `5` | `SUPPORT_MAX_PER_HOUR` | Messages per visitor and hour |

## Legal pages

Your answers fill the legal pages. The texts are templates, not legal advice.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `legal.operator` | string | `(empty)` | `LEGAL_OPERATOR` | Operator. Person or company that runs this site. |
| `legal.address` | string | `(empty)` | `LEGAL_ADDRESS` | Operator address. Street, city, state, country. |
| `legal.contact_email` | string | `(empty)` | `LEGAL_CONTACT_EMAIL` | Contact email. Empty: the support form is the contact. |
| `legal.governing_law` | string | `(empty)` | `LEGAL_GOVERNING_LAW` | Governing law. State or country, for example: Texas, USA |
| `legal.courts` | string | `(empty)` | `LEGAL_COURTS` | Courts. Place, for example: Harris County, Texas. Empty: not mentioned. |
| `legal.min_age` | int 13–99 | `18` | `LEGAL_MIN_AGE` | Minimum age |
| `legal.eu_uk` | bool | `true` | `LEGAL_EU_UK` | Offered to people in the EU or the UK. Adds the privacy and consumer rules for these countries. Recommended for a public site. |
| `legal.cookie_notice` | bool | `true` | `LEGAL_COOKIE_NOTICE` | Cookie notice. Asks visitors from the EU, the UK and other countries with a consent rule on their first visit. |
| `legal.representative` | string | `(empty)` | `LEGAL_REPRESENTATIVE` | Representative in the EU or UK. Name and address, if you have one. |
| `legal.hosting` | string | `(empty)` | `LEGAL_HOSTING` | Hosting provider. Company and country, for example: Example Hosting, USA |
| `legal.support_months` | int 0–120 | `12` | `LEGAL_SUPPORT_MONTHS` | Delete support messages after (months). 0: keep them. |
| `legal.log_days` | int 0–3650 | `90` | `LEGAL_LOG_DAYS` | Delete security logs after (days). 0: keep them. |
| `legal.updated` | string | `(empty)` | `LEGAL_UPDATED` | Last updated. For example: December 15, 2026. Change it when you change something here. |
| `legal.risk_page` | bool | `true` | `LEGAL_RISK_PAGE` | Show the Risk Notice. Explains the risks of digital assets. |
| `legal.imprint_page` | bool | `false` | `LEGAL_IMPRINT_PAGE` | Show the Imprint. Required in some countries, for example Germany and Austria. |
| `legal.imprint_extra` | text | `(empty)` | `LEGAL_IMPRINT_EXTRA` | More for the Imprint. For example register number, VAT ID, represented by. |
| `legal.terms_extra` | text | `(empty)` | `LEGAL_TERMS_EXTRA` | Your own additional terms. Added to the Terms of Service. An empty line starts a new paragraph. |
| `legal.privacy_extra` | text | `(empty)` | `LEGAL_PRIVACY_EXTRA` | Your own addition to the Privacy Policy. Needed if your site collects more data than the text describes. |

## Coding agent

Claude Code or Codex builds your pages. Choose the agent and connect it.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `agent.provider` | one of claude, codex | `claude` | `AGENT_PROVIDER` | Agent that builds your pages. With both connected you can also choose for every task in the Builder. |
| `agent.max_minutes` | int 1–60 | `15` | `AGENT_MAX_MINUTES` | Time limit per task (minutes). For both agents. |
| `agent.nav_label` | string | `Community` | `AGENT_NAV_LABEL` | Menu entry for your pages. Used while the Website Builder is off. Empty: no entry. |
| `agent.api_key` | secret 🔒 | `(empty)` | `AGENT_API_KEY` | Anthropic API key. Use a key only for this site and set a spending limit for it at Anthropic. |
| `agent.model` | one of default, claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5 | `default` | `AGENT_MODEL` | Model. Sonnet and Haiku cost less per task. |
| `agent.max_budget_usd` | int 1–50 | `2` | `AGENT_MAX_BUDGET_USD` | Spending limit per task (USD). The agent stops when a task reaches it. |
| `agent.codex_model` | string | `(empty)` | `AGENT_CODEX_MODEL` | Model. The models your ChatGPT account can use. Standard: the first one OpenAI offers. |

## Automatic updates

How new releases get onto your server.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `updates.auto` | one of off, security, all | `security` | `UPDATES_AUTO` | Install automatically. security: only security fixes. all: every release. off: only when you click. |
| `updates.window_start_utc` | int 0–23 | `3` | `UPDATES_WINDOW_START_UTC` | Update window starts (hour, UTC). Automatic updates start within 3 hours from this hour. |
| `updates.channel` | one of stable, beta | `stable` | `UPDATES_CHANNEL` | Channel. beta is for test installations only. |

## Module hub

Where the list of available modules comes from.

| Key | Type | Default | Env fallback | Notes |
| --- | --- | --- | --- | --- |
| `registry.url` | url | `https://hub.xrpl.army/api/v1/registry/modules` | `REGISTRY_URL` | Address of the module hub |
| `registry.public_key` | string | `(empty)` | `REGISTRY_PUBLIC_KEY` | Key of the module hub. Empty: the built-in key. Change it only to trust another hub. |
| `amm.hub_url` | url | `(empty)` | `AMM_HUB_URL` | Address for the AMM data. Where the AMM universe on the home page reads its data. Empty: the module hub above. |
| `hub.checkin` | bool | `true` | `HUB_CHECKIN` | Daily check-in. Tells the module hub once a day: this installation exists, its version and its active modules. |
