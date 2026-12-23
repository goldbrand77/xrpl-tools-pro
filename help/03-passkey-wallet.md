---
title: Passkey wallet and seed backup
description: A new XRPL wallet made in your browser, unlocked with your passkey. Read this before you create one.
group: Start here
---

A passkey wallet is a normal XRPL wallet. The difference is where its key lives: in **this browser on this device**, encrypted and unlocked with your passkey. You don't need an app.

## Create one

Go to **Create wallet with passkey** (from the Connect window or the home page) and follow the four steps:

1. **Generate wallet.** Your browser creates a new XRPL address and its seed.
2. **Back up your seed.** The seed is shown once. Write it down on paper and keep it offline. Tick the box to confirm.
3. **Create passkey.** Confirm with Face ID, fingerprint or your device PIN. The seed is encrypted with a key that only your passkey can unlock.
4. **Finish.** You are logged in with the new wallet.

Then activate it: send it at least the base reserve (currently 1 XRP on mainnet) from another wallet or an exchange.

> **The seed is the wallet.** Anyone with the seed controls the funds. Anyone without it, including the admins of this site, cannot recover them. Never type it into a website, never send it in a message, never store it in a screenshot or cloud note.

## When a PIN is needed

Some devices or browsers can't unlock the vault with the passkey alone (they lack a feature called *PRF*). Then the site asks you to set a **vault PIN** at step 3. From then on, signing needs the passkey **and** the PIN. If you forget the PIN, your seed backup still restores the wallet (see below).

## Browsers without a passkey store

Some browsers have no place of their own to keep passkeys, for example Firefox and Opera on Linux. They can only ask
for a **security key** (a USB or NFC key). The site then shows a note before the passkey step. You can:

- use a **password manager with passkeys** as a browser extension (for example Bitwarden or KeePassXC): the browser
  hands the passkey step to it;
- use a security key, or your phone if the browser offers it;
- connect with **Xaman** or **WalletConnect** instead.

Don't use browser tools that fake the passkey answer (developer extensions that ask you to paste a response): a wallet
made through them is not protected by a real passkey.

## One device only

The encrypted seed is stored in this browser only. It is not uploaded, and it is not synced to your other devices, even if your passkey is.

- **Logging in** with the passkey can work on other devices (if your passkey is synced).
- **Signing** works only in the browser where you created the wallet. **Account → Wallet vault on this device** shows whether this browser holds it.

Your passkey can live on your phone while the wallet's key is in your computer's browser. That is the case when you created the wallet on the computer and scanned the browser's QR code with your phone. To sign on that computer, the browser shows its own QR code again, you confirm on the phone, and the computer signs.

## If you lose the device or clear the browser

The vault is gone with the browser data, but the wallet is not: it lives on the XRP Ledger. Import your seed into a wallet app such as Xaman, then log in here with that app. Your balance and history are all still there.

> **Note:** clearing this site's data in your browser (cookies and site data, "Forget this site", or a cleanup tool) also deletes the vault. This site does not restore a vault from your seed, and it will never ask you to type your seed here. Keep your seed backup safe: it is the only way back to your wallet.

## Good habits

- Keep the seed backup in two safe places, offline.
- Before you put larger amounts in, send a small payment out and back, so you know everything works.
- For large amounts, consider a hardware wallet or Xaman instead of a browser wallet.
