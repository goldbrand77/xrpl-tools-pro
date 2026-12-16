---
title: Admin panel
description: Settings, admins, maintenance mode and the audit log.
group: For admins
admin: true
---

Only admin wallets see **Admin** in the top bar. The first admin is the wallet that finished the setup page. Every change you make here is written to the audit log.

## Find your way

The menu has sections: **Website** (while its modules are active), **System** and **Settings**. Click a section to open or fold it. On a phone the admin menu is in the menu button **☰**; the line at the top of each admin page shows where you are and opens the same menu.

**Find a setting** searches all pages and every single setting. Type a few letters, for example "maint", and press Enter: the page opens at that setting and marks it.

## Overview

The start page of the admin panel shows the number of users, active sessions and passkeys, the state of the **XRPL node** (connected node, validated ledger, reserves, fee, latency), which **login providers** are switched on and configured, and the latest admin changes.

## Settings

Every topic has its own page, and changes work a few seconds after saving. Technical settings are folded under **Advanced**. [Settings explained](/help/settings) describes every topic, including where you get the keys for Xaman and WalletConnect.

> **Switching the network** (for example mainnet → testnet) changes which ledger everyone sees. Balances, addresses and history differ between networks. Announce it before you do it.

## Maintenance mode

**Settings → General → Maintenance mode** stops new logins and sending for everyone except admins. Users who are logged in see a notice. Use it before updates or while you change node or provider settings.

## Admins

**Admin → Admins** lists every admin wallet.

- **Add admin:** enter an XRPL address. That wallet gets admin rights at its next login, or right away if it is logged in.
- **Remove:** takes the rights away. You can't remove the last admin.
- Admins marked *server config* come from the server's config file and can only be removed there.

Give admin rights only to wallets you trust: an admin can change every setting.

## Messages

Messages from the [support form](/support) arrive in **Messages**. The bell icon in the header shows how many are new. Open a message to read it; it then counts as read. Reply by email, then **Close** it. **Delete** removes it for good, for example when the sender asks you to erase their data. Closing and deleting are recorded in the audit log.

Under **Settings → Support** you can switch the form off and set how many messages one visitor may send per hour.

## Legal pages

**Settings → Legal pages** fills the Terms of Service, the Privacy Policy, the Risk Notice and the imprint from your answers, and deletes old messages and logs automatically. See [Legal pages](/help/legal-pages).

## Audit log

**Admin → Audit log** shows:

- **Admin changes:** who changed which setting or admin, and when.
- **Payments:** the latest payments started on this site, with sender, wallet type, receiver, amount, status and transaction.
- **Passkey events** and **Wallet onboarding events:** passkey registrations, logins, signing and wallet creation, with errors.

The log can't be edited from the panel. Entries older than the time under **Settings → Legal pages** (90 days by default) are deleted automatically; payments and changes signed through modules are kept.
