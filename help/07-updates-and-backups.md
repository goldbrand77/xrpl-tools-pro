---
title: Updates and backups
description: Update from the admin panel or automatically, make backups and roll back.
group: For admins
admin: true
---

{{app}} runs on your own server. New releases are announced by the registry hub, and you install them from the admin panel with one click, or let security fixes install by themselves.

## Update from the admin panel

**Admin → Updates** shows the version you run and whether a newer release is available, with its notes. A **security fix** is marked in red, and the admin Overview shows a notice too. The site checks for new releases every 6 hours; **Check now** checks right away.

Click **Update to v…**. Within a minute the server starts the update. The page shows the progress and the result.

> **Why updates are safe to click.** The hub signs its list of releases, and every release in it names the exact code (git commit) it consists of. Before anything is installed, the server checks that the release really is that code. A changed or moved release is refused and nothing changes. The website itself can only *ask* for an update; the server checks everything again before it acts.

## Automatic updates

**Admin → Settings → Automatic updates**:

| Setting | Meaning |
| --- | --- |
| **Install automatically** | *security* (default): security fixes install by themselves, everything else waits for your click. *all*: every release. *off*: only by hand. |
| **Update window** | Automatic updates start only in the 3 hours from this hour (UTC). Pick a quiet time. |
| **Channel** | *stable* for normal sites. *beta* also offers test releases; use it only on test installs. |

A release that failed once is not tried again automatically. A release that changes how custom pages work is never installed automatically.

New releases reach community installs 24 hours after they are published, so problems show up on the first servers before they reach everyone.

## Your own work is kept

Pages, images and styles you add live in the custom folder on the server (`/var/lib/{{cli}}/custom`). Updates never change it, and every backup includes it.

## Server commands

The installer adds the command `{{cli}}` to manage the install. Run it on the server as root (with `sudo`).

| Command | What it does |
| --- | --- |
| `sudo {{cli}} status` | Services, version, health, certificate. |
| `sudo {{cli}} doctor` | Checks everything and says what to fix. |
| `sudo {{cli}} logs` | The app log. Add `-f` to follow it live. |
| `sudo {{cli}} backup` | Backs up the database and config. Keeps the newest 10. |
| `sudo {{cli}} update` | Installs the newest release (the same as the button). |
| `sudo {{cli}} update vX.Y.Z` | Installs a specific release. |
| `sudo {{cli}} rollback` | Goes back to the previous release. |
| `sudo {{cli}} restart` | Restarts the app. |
| `sudo {{cli}} setup-code` | Prints a new setup code (only while no admin exists). |

## How an update runs

1. The release is checked against the hub's signed list (see above).
2. A **backup** is made.
3. The new release is installed next to the current one. The current one stays on disk.
4. Database changes are applied and the app restarts.
5. A **health check** runs. If it fails, the update is undone automatically and the previous release runs again.

Without a version, `update` installs the newest final release. Test releases (versions ending in `-rc.N`) are installed only when you name them.

Your keys, settings and data are kept. Turn on **maintenance mode** before a bigger update if you want users to wait.

The version you run is shown in the footer of every page.

## Backups

Backups are written to `/var/backups/{{cli}}/`. They contain the database, your custom folder, installed modules **and your secrets** (session and encryption keys). Keep them private, and copy them off the server now and then, for example to your own computer with `scp`.

## Something went wrong

- The site shows errors after an update: `sudo {{cli}} rollback`, then `sudo {{cli}} logs` to see why. A rollback switches the code back; database changes stay (they only ever add).
- Anything else: `sudo {{cli}} doctor` first. It names the problem and the fix.
