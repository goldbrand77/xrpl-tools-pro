---
title: Admin panel
description: Settings, admins, maintenance mode and the audit log.
group: For admins
admin: true
---

Only admin wallets see **Admin** in the top bar. The first admin is the wallet that finished the setup page. Every change you make here is written to the audit log.

## Overview

The start page of the admin panel shows the number of users, active sessions and passkeys, the state of the **XRPL node** (connected node, validated ledger, reserves, fee, latency), which **login providers** are switched on and configured, and the latest admin changes.

## Settings

Settings are grouped. Each field shows where its current value comes from: the admin panel, the server config, or the default. Saved values apply within about 15 seconds, without a restart.

| Group | What you set |
| --- | --- |
| **XRPL node** | Primary and fallback node, network (mainnet, testnet, devnet). Use **Test primary** and **Test fallback** to check a node. |
| **General** | Site name and description, icon, **maintenance mode**. |
| **Connect** | Turn login on or off, session lifetime. |
| **Xaman** | API key and secret from apps.xumm.dev. |
| **WalletConnect** | Project ID from dashboard.reown.com, and how the site appears in wallets. |
| **Passkey** | Passkey login and registration, limits. |
| **Passkey wallet** | Create wallet with passkey, PIN vault fallback. |
| **Send and receive** | Sending on/off, maximum per payment, payments per user and hour. |
| **Modules** | Registry hub URL and public key. |

Secrets (API secret, project ID) are stored encrypted and never shown again; the field shows only their last characters. Leave it empty to keep the current value, or tick **clear** to remove it. **Test saved keys** (Xaman) and **Test saved project ID** (WalletConnect) check them.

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

Under **Settings → Support and legal** you can switch the form off and set how many messages one visitor may send per hour.

## Terms and Privacy Policy

The [Terms of Service](/terms) and the [Privacy Policy](/privacy) are filled with the details under **Settings → Support and legal**: operator, address, contact email, governing law and date. The texts are general templates for a non-custodial XRPL site. Have them reviewed for your country and your setup before you go live.

## Audit log

**Admin → Audit log** shows:

- **Admin changes:** who changed which setting or admin, and when.
- **Payments:** the latest payments started on this site, with sender, wallet type, receiver, amount, status and transaction.
- **Passkey events** and **Wallet onboarding events:** passkey registrations, logins, signing and wallet creation, with errors.

The log can't be edited from the panel.
