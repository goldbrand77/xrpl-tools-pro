---
title: Connect a wallet
description: Log in with Xaman, WalletConnect or a passkey.
group: Start here
---

Click **Connect** in the top bar. The window lists the login methods this site offers. You can switch between methods at any time: log out, then connect again another way.

## Xaman

1. Choose **Xaman**. A QR code appears.
2. Open the Xaman app on your phone and scan the code.
3. Review the sign-in request in Xaman and approve it.

On a phone with Xaman installed, tap **Open in Xaman** instead of scanning.

The sign-in request does not move any funds. It only proves that you control the address.

## WalletConnect

1. Choose **WalletConnect**. A QR code appears.
2. Scan it with your XRPL wallet (any wallet with WalletConnect v2 support), or click **Copy link** and paste the link into the wallet.
3. Approve the connection in the wallet.

The connection stays open in your wallet while you are logged in. If you end it in the wallet, log in again before you send a payment.

## Passkey login

Choose **Log in with passkey** and confirm with Face ID, fingerprint, your device PIN or a security key. You don't type an address: the passkey knows which wallet it belongs to.

A passkey works for login once one exists for your wallet:

- A **passkey wallet** gets its passkey when it is created.
- An Xaman or WalletConnect user can add one under **Account → Passkeys → Add passkey for this wallet**, if the admin allows it. From then on the passkey alone logs you in.

Passkeys are often synced by your platform (iCloud Keychain, Google Password Manager). Logging in with a synced passkey works on your other devices too. **Signing** with a passkey wallet does not: see [Passkey wallet and seed backup](/help/passkey-wallet).

## Create wallet with passkey

No wallet yet? Choose **Create wallet with passkey**. This makes a brand-new XRPL wallet in your browser. Details are on the next page.

## Continue with X or Google

If the site offers it, you can join with your X or Google account. After you sign in there, the site creates a new wallet in your browser, the same way as **Create wallet with passkey** above: write down the seed, create the passkey, done. Your X or Google account then belongs to this wallet.

Next time, log in with **Log in with passkey**. Signing in with X or Google again does not open the wallet; the site only tells you which wallet your account belongs to. The site never gets your X or Google password, and it can't post or read anything in your name.

## What the site can see

The site learns your public address and which method you used. It never sees your seed, your private key or your passkey. Your session is kept with a secure cookie on this browser.
