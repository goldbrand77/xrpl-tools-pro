---
title: Settings explained
description: What every setting does, in plain words, and what to leave alone.
group: For admins
admin: true
---

All settings are under **Admin → Settings**, one page per topic. Type a few letters into **Find a setting…** to jump to one. Changes work a few seconds after saving; no restart is needed.

- Where you changed something, **Reset** brings back the standard value. Tick it and save.
- **Delete** removes a stored key. Keys are never shown again after saving; leave the field empty to keep the stored one.
- *set on the server* means the value comes from the server's configuration. Saving a value here replaces it.
- **Advanced** holds technical settings. The standard values suit almost every site.

## XRPL node

The server this site uses to read from and write to the XRP Ledger. Use **Test primary** before you save a new address. If the primary node can't be reached, the site uses the fallback node.

**Network:** *mainnet* is the real XRP Ledger. *testnet* and *devnet* are for trying things out with play money. Switching changes balances, addresses and history for everyone on your site.

## General

Name and description appear on the site and in wallet apps. Wallet apps load the icon from the internet, so its address must be public.

**Show the XRP price** puts the price of XRP in RLUSD on Home, My Account and the admin overview. On a test network it is the price of real XRP, marked as mainnet; test XRP has no value.

**Maintenance mode** pauses new logins and sending for everyone except admins. People who are logged in see a notice.

## Connect

Switch off **Login allowed** to stop every new login. **Stay logged in** is the number of days after which someone who doesn't visit has to log in again.

## Xaman

1. Open [apps.xumm.dev](https://apps.xumm.dev) and create an application.
2. Copy the **API key** and the **API secret** into the fields and save.
3. Choose **Test saved keys**.

## WalletConnect

1. Open [dashboard.reown.com](https://dashboard.reown.com) and create a project.
2. Copy the **Project ID** into the field and save.
3. Choose **Test saved project ID**.

Name, description and icons are what people see in their wallet app when they connect.

## Passkey

Passkeys let people log in with a fingerprint, their face or the PIN of their device.

**Passkeys only for new wallets:** when this is on, a passkey is created only together with a new wallet. When it is off, people who use Xaman or WalletConnect can add a passkey for logging in.

> Don't change **Domain of the passkeys** on a running site. All existing passkeys stop working, and wallets protected by them can't be opened any more.

## Passkey wallet

People can create a wallet in their browser. Its secret key is encrypted on their device; your server never sees it. See [Passkey wallet](/help/passkey-wallet).

Some devices can't protect a wallet with the passkey alone. **Allow a PIN as backup** lets them use a PIN in addition.

## Send and receive

Switch sending off, or limit the amount per payment and the number of payments per hour. Receiving always works: the XRP Ledger delivers payments without this site.

## Support

Switches the [support form](/support) on or off and limits how many messages one visitor can send per hour. You read them under **Admin → Messages**.

## Module hub

The list of modules comes from a hub and carries its signature. Change its address or key only if you run your own hub.

**Daily check-in** tells the hub once a day that your installation exists. See [Daily check-in](/help/check-in).
