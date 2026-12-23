# Install XRPL TOOLS on your own server

One command installs XRPL TOOLS on a fresh Ubuntu server with your own domain. The site then opens a setup page, and the first wallet that logs in with your setup code becomes the admin. You never edit config files.

## What you need

- A VPS with **Ubuntu 24.04 or 22.04** (x86_64), at least 1 GB RAM (2 GB recommended) and 3 GB free disk.
- Root access over SSH.
- A **domain or subdomain** with a DNS **A record** pointing at the server's IP address. On Cloudflare, set the record to *DNS only* (grey cloud) for the install. The certificate check must reach your server directly.
- An email address for Let's Encrypt (certificate expiry notices).
- Ports 80 and 443 free. If nginx already runs other sites, that's fine: XRPL TOOLS adds its own site and leaves the others alone.

## Only for yourself: on your Ubuntu computer, no domain

XRPL TOOLS can also run on an Ubuntu 22.04 / 24.04 computer just for you: the site is `http://localhost:5890`, opens only in a browser on that computer, and nothing is reachable from the network (no nginx, no certificate, the firewall is not changed). On that computer, run:

```bash
sudo bash install.sh --local
```

- The module hub works as on a server: the check-in, modules, updates and the price all go out from the computer.
- Log in with a **passkey** (Xaman and WalletConnect need your own API keys).
- Passkeys and the passkey wallet belong to `http://localhost:5890`. Moving to a server with a domain later moves your data (backup and restore), but a passkey wallet only moves with its **seed backup**.
- XRPL TOOLS runs while the computer runs (`sudo xrpl-tools status`, `doctor`, `backup`, `update` as on a server).

## Install

Log in to your server and run:

```bash
curl -fsSL https://raw.githubusercontent.com/goldbrand77/xrpl-tools-pro/v0.7.0/install.sh | sudo bash -s -- --domain tools.example.com --email you@example.com
```

It takes a few minutes. At the end it prints a **setup code** like `ABCD-EFGH-JKLM-NPQR`.

### Prefer to read the script first?

```bash
curl -fsSLO https://raw.githubusercontent.com/goldbrand77/xrpl-tools-pro/v0.7.0/install.sh
curl -fsSLO https://github.com/goldbrand77/xrpl-tools-pro/releases/download/v0.7.0/install.sh.sha256
sha256sum -c install.sh.sha256     # must print: install.sh: OK
less install.sh
sudo bash install.sh --domain tools.example.com --email you@example.com
```

Without `--domain` and `--email`, the script asks for them.

## Finish in the browser

1. Open `https://tools.example.com`. You land on **Setup**.
2. Enter the setup code.
3. Connect a wallet. Want to log in with **Xaman** or **WalletConnect**? Open *Log in with Xaman or WalletConnect?* and enter their keys first (Xaman API key + secret from apps.xumm.dev, WalletConnect project ID from dashboard.reown.com). Otherwise **Create wallet with passkey** always works: it creates a new XRPL wallet in your browser, protected by your device's passkey. **Write down the seed** it shows you.
4. Click **Make r… admin** (your wallet address). You are now in the admin panel, and the setup page is gone for good.

Lost the code, or it expired after 7 days? On the server: `sudo xrpl-tools setup-code`.

Next, in **Admin → Settings**:
- **Xaman** and **WalletConnect**: add your API keys if you want those login options (the passkey wallet works without them).
- **XRPL node**: the default is Ripple's public node `wss://s2.ripple.com` (fallback `wss://s1.ripple.com`). Use **Test** before you switch to another node.
- **Admin → Admins**: add more admin wallets.

## Manage your install

| Command | What it does |
| --- | --- |
| `sudo xrpl-tools status` | Services, version, health, certificate |
| `sudo xrpl-tools doctor` | Checks everything and says what to fix |
| `sudo xrpl-tools logs` / `logs -f` | App log (`-f` follows it live) |
| `sudo xrpl-tools backup` | Database + config to `/var/backups/xrpl-tools/` (keeps the newest 10) |
| `sudo xrpl-tools update` | Installs the newest release: checks it against the hub's signed release list, backup first, then health check, and automatic rollback if it fails. The same as **Admin → Updates → Update**. |
| `sudo xrpl-tools update v0.7.0` | Installs a specific release |
| `sudo xrpl-tools rollback` | Back to the previous release |
| `sudo xrpl-tools move new.example.com` | Moves the site to a new address (see below) |
| `sudo xrpl-tools restart` | Restarts the app |
| `sudo xrpl-tools setup-code` | New setup code (only before an admin exists) |
| `sudo xrpl-tools uninstall` | Removes XRPL TOOLS (asks you to type the domain; makes a backup first). `--keep-data` keeps the database and keys, so running the installer again brings everything back. |

Updates can also run from the admin panel (**Admin → Updates**), and security fixes install automatically by default (**Admin → Settings → Automatic updates**). A small root service, `xrpl-tools-updater`, carries them out; the app itself never runs as root.

Backups contain your secrets (session and encryption keys). Keep them private, and copy them off the server now and then.

Running `install.sh` again is safe: it keeps your keys, database and settings, and repairs missing pieces.

## What gets installed

| What | Where |
| --- | --- |
| App code (one folder per release) | `/opt/xrpl-tools/releases/<version>`, active one at `/opt/xrpl-tools/current` |
| Node.js (private copy, checksum verified) | `/opt/xrpl-tools/node`. Any Node.js you already have is not touched. |
| Config and secrets | `/etc/xrpl-tools/env` (readable only by root and the app) |
| Services | `xrpl-tools` (the app, as user `xrpltools`) and `xrpl-tools-redis` (own Redis on a Unix socket) |
| Updater | `xrpl-tools-updater.timer` (root, every minute): installs updates the admin panel or auto-update asked for |
| Your custom work | `/var/lib/xrpl-tools/custom`: never touched by updates, in every backup |
| Database | MySQL database `xrpl_tools`, user `xrpl_tools`, local socket only |
| Web | nginx site `xrpl-tools-<domain>.conf`, Let's Encrypt certificate with auto-renewal |
| Firewall | ufw: SSH, 80 and 443 allowed. If ufw was already on, only 80 and 443 are added. |

The app listens only on `127.0.0.1`; nginx is the only way in.

## Options

| Option | Meaning |
| --- | --- |
| `--domain NAME` | Your domain (required) |
| `--email ADDRESS` | Let's Encrypt email (required with TLS, unless this server already has a Let's Encrypt account) |
| `--version vX.Y.Z` | Release to install (default: the one the script belongs to) |
| `--xrpl-node wss://…` | XRPL node to start with (you can change it in the admin panel later) |
| `--no-checkin` | No daily check-in with the module hub (you can change it in the admin panel later) |
| `--extra-domain NAME` | Another name for the same site, also on the certificate |
| `--previous-domain NAME` | The address the site had before a move (`none` ends it). Set by itself when `--domain` changes |
| `--old-site app` / `own` | Who serves the previous domain: `app` (default) the installer, `own` you (for example a landing page) |
| `--behind-cloudflare` / `--no-cloudflare` | The domain runs through Cloudflare: nginx takes the visitor's address from Cloudflare's header, only from Cloudflare's addresses |
| `--no-firewall` | Don't touch ufw |
| `--port N` | Internal app port (default 5890) |
| `--staging` | Let's Encrypt test certificate (for trying the installer) |
| `--skip-dns-check` | Don't check that the domain reaches this server before asking for a certificate |
| `--local` | Only this computer, no domain: `http://localhost:PORT`, nothing reachable from the network |
| `--progress-file FILE` | Also write the progress as JSON lines to FILE (for tools that follow the install) |
| `--yes` | Don't ask, use the defaults |

## Moving to a new address

1. Point the new domain's DNS at this server. If it runs through Cloudflare, set it to **DNS only** until the move
   is done (the installer checks the domain and asks Let's Encrypt for a certificate), then back to **Proxied**.
2. Add the new address in the Xaman developer console and in WalletConnect (Reown) as an allowed origin.
3. Run `sudo xrpl-tools move new.example.com` (add `--behind-cloudflare` if the new domain runs through
   Cloudflare). It keeps the release that runs now, makes a backup first, and:
   - sets `PUBLIC_URL` to the new address and `PREVIOUS_PUBLIC_URL` to the old one;
   - gets a certificate for the new domain and writes its nginx site;
   - keeps an nginx site for the old domain. The app answers every page there with a 301 to the same page on the
     new address, serves `/.well-known/webauthn` (old passkeys work on the new address in Chrome, Edge and Safari)
     and `/vault-move` (users bring wallets saved in their browser over, still encrypted).
4. Everything is saved: later updates keep the new address.

The old domain must stay registered, with its certificate, for as long as people may come from it (at least a year).
To serve the old domain yourself (for example a landing page that keeps a few paths for the app), use
`--old-site own`: the installer then never touches its nginx site. That site must still send `/.well-known/webauthn`
and `/vault-move` (and the `/js/`, `/css/` and `/assets/` files that page uses) to the app.
`sudo xrpl-tools update --previous-domain none` ends the move.

### Your own nginx lines

The installer writes the app's nginx site again on every update. To add your own lines to it (for example a path
served from a folder, or headers for one file), put them in a `.conf` file in `/etc/nginx/xrpl-tools.d/`. They go
inside the site's `server` block, before the app's `location /`, and updates never change them. Check with
`sudo nginx -t` and load with `sudo systemctl reload nginx`.

## Troubleshooting

- **"does not reach this server"**: the domain's A record doesn't point here yet, or Cloudflare's proxy is on. Fix DNS, wait a few minutes, and run the installer again.
- **"Port 80 is used by …"**: another web server (Apache, Caddy, a Docker container) holds port 80. XRPL TOOLS works next to nginx only.
- **MariaDB / MySQL older than 8**: not supported. Use a server with MySQL 8 or none (the installer installs it).
- **The site shows an error after an update**: `sudo xrpl-tools rollback`, then `sudo xrpl-tools logs` to see why.
- Anything else: `sudo xrpl-tools doctor`.
