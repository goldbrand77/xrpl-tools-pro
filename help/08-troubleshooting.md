---
title: Troubleshooting
description: The most common problems and what to do about them.
group: Problems and questions
---

## Login

**The Connect window shows no login method.**
The admin hasn't turned one on yet. If you are the admin, open Admin → Settings.

**The Xaman QR code doesn't react / "Request expired".**
Sign-in requests are valid for a few minutes. Click **Back** and start again. Make sure Xaman is on the same network as this site (mainnet or testnet).

**WalletConnect: nothing happens in my wallet.**
Check that the wallet supports XRPL over WalletConnect v2. Try **Copy link** and paste it into the wallet. Some wallets need the app in the foreground.

**"This browser does not support passkeys."**
Use a current Chrome, Edge, Safari or Firefox, and make sure the device has a screen lock (PIN, fingerprint or face).

**Passkey login says no passkey is found.**
Passkey login works only for a wallet that has a passkey on this site. If you logged in with Xaman or WalletConnect before, add one under Account → Passkeys.

## Sending

**"Your wallet is not activated yet."**
Send at least the base reserve to your address from another wallet or an exchange first.

**"Not enough XRP: you can send up to …"**
Part of your balance is the reserve and stays locked. Send at most the amount shown, or click **Max**.

**"The destination requires a destination tag."**
Ask the receiver for the tag. Exchanges always need it.

**"Your WalletConnect session has ended."**
The connection was closed in your wallet. Disconnect, connect again, and repeat the payment.

**The passkey wallet can't sign on this device.**
The vault exists only in the browser where the wallet was created. Use that browser, or import your seed into Xaman and log in with Xaman. See [Passkey wallet and seed backup](/help/passkey-wallet).

**The payment shows "Expired".**
Nobody signed in time, or the network didn't take it before its time window closed. Nothing was sent. Start again.

**"The result is not known yet."**
You signed, but the XRP Ledger node stopped answering before it confirmed the transaction. It may still have gone through. Look at your history or open the transaction link before you try again, so that you don't send twice.

**Maintenance in progress.**
The admin has paused logins and sending for a while. Try again later.

## For admins

**The XRPL node shows "disconnected".**
Admin → Overview shows the last error. Test the node under Settings → XRPL node, or switch to the fallback.

**The setup code expired.**
Run `sudo {{cli}} setup-code` on the server. It only works while no admin exists.

**A module is "not running".**
The rest of the site is not affected. Open the module under Admin → Modules: the page shows the reason. Go back to the earlier version, or remove the module and install it again.

**"The server updater is not running."**
Modules and updates are installed by a small service on the server. Run `sudo {{cli}} update` once; it sets the service up again.

**Something else.**
On the server: `sudo {{cli}} doctor`, then `sudo {{cli}} logs`.
