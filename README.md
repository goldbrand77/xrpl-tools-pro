<p align="center"><img src="public/assets/logo/logo.svg" alt="XRPL TOOLS" width="140"></p>

# XRPL TOOLS

A self-hosted web platform for the XRP Ledger community. Run it on your own server and domain. Your users log in with their own XRPL wallet, then send and receive XRP and use the tools you enable. You manage everything from an admin panel, and no config files need editing.

**Keys never leave the user.** Every transaction is signed in the user's own wallet: in Xaman, in a WalletConnect wallet, or in the browser with a passkey. The server never sees a seed or private key, and it refuses any request that contains one.

## Features

- **Wallet login**
  - **Xaman** (QR code or deep link)
  - **WalletConnect v2** (any XRPL wallet that supports it)
  - **Passkey login** (Face ID, fingerprint, Windows Hello or a security key)
- **Passkey wallet:** creates a new XRPL wallet in the browser. The seed is shown once for backup, then encrypted on the device and unlocked with the passkey (WebAuthn PRF, with an optional PIN fallback).
- **Send and receive XRP**
  - The page shows balance, reserve and what is available to send.
  - Before signing, each payment is checked on the ledger: new accounts, required destination tags, deposit authorization.
  - A payment counts as sent only when a validated ledger shows exactly what the user approved.
  - Receive QR codes with optional destination tag, and a payment history.
- **Admin panel**
  - Settings for the XRPL node, branding, login providers, passkeys and payment limits, with maintenance mode
  - Several admins
  - Audit log of admin changes, payments and passkey events
- **One-line installer for Ubuntu**
  - Sets up Node.js, MySQL, Redis, nginx, Let's Encrypt and the firewall
  - Works next to sites that already run on the server
  - Ends with a browser setup page, where the first admin claims the site with a one-time code
- **Signed updates**
  - Install updates from the admin panel with one click.
  - Security fixes install automatically by default.
  - Every release is checked against a signed release list and its exact git commit before anything runs.
  - Each update makes a backup first, checks the new release's health, and rolls back automatically if it fails.
- **Modules:** install, update and remove signed modules from the admin panel. The first one is Account Controller; airdrops, NFT tools and DEX tools are planned.
- **Help wiki:** the built-in help at `/help` explains every feature to users and admins.

## Install

You need a VPS with Ubuntu 24.04 or 22.04, root access, and a domain whose DNS points to the server.

```bash
curl -fsSL https://raw.githubusercontent.com/goldbrand77/xrpl-tools-pro/v0.5.2/install.sh \
  | sudo bash -s -- --domain tools.example.com --email you@example.com
```

Then open your domain in the browser and enter the setup code the installer printed. The full guide covers checking the installer's checksum, all options, and day-to-day commands (`xrpl-tools status | doctor | backup | update | rollback`): **[docs/INSTALL.md](docs/INSTALL.md)**.

## Documentation

| Document | For |
| --- | --- |
| [Install guide](docs/INSTALL.md) | Running XRPL TOOLS on your own server |
| In-app help (`/help`) | Using the site and the admin panel |
| [Settings reference](docs/SETTINGS.md) | Every admin setting, its default and env fallback |
| [API reference](docs/API.md) | HTTP API, admin routes, registry and release channel |
| [Development](docs/DEVELOPMENT.md) | Running from source, manual setup, tests |
| [Changelog](CHANGELOG.md) | What changed in each release |

## How it is built

- **Server:** Node.js 20+, Express 5, server-rendered pages (EJS). No CDN, no third-party scripts on pages that handle wallets.
- **Data:** MySQL 8 for accounts, sessions, passkeys, settings and audit logs. Redis for rate limits and pending wallet requests.
- **XRP Ledger:** [xrpl.js](https://github.com/XRPLF/xrpl.js), with a primary and a fallback node and automatic failover. The default is Ripple's public nodes; any node can be set in the admin panel.
- **Security:**
  - Strict Content Security Policy and CSRF protection on every change
  - Wallet requests bound to the browser that started them; session tokens stored only as hashes
  - Secrets encrypted at rest
  - Rate limits on logins, signing and payments
  - The app runs as an unprivileged user under systemd hardening.

## Development

```bash
git clone https://github.com/goldbrand77/xrpl-tools-pro.git && cd xrpl-tools-pro
npm ci
npm run dev:services   # private MySQL and Redis for development
npm run migrate
npm run dev            # http://localhost:5890
npm test
```

Details, including the browser tests on the XRPL testnet and the installer tests in virtual machines: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Contributing

Issues and pull requests are welcome. Please keep changes focused, add tests for new behaviour, and run `npm test` before you open a pull request. Report security issues privately to the maintainers rather than in a public issue.

XRPL TOOLS is built to serve the XRP community. Contributions that deceive or harm users will not be accepted: phishing, fake wallets, seed collection, scams, market manipulation, impersonation or tracking without consent.

## License

[MIT](LICENSE). Created with ❤️ for the XRP Community, powered by [xrpl.army](https://xrpl.army). Keep the [NOTICE](NOTICE) and the credit in the page footer when you redistribute.
