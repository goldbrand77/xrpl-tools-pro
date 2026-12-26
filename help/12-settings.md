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

### Moving to a new address

Keep the old domain registered, point the new one at your server, and run `sudo xrpl-tools move new.example.com` on the server (details in the install guide, "Moving to a new address"). Then:

- the old address sends every page to the same page on the new one (301), so links and search results keep working;
- passkeys stay registered for the old domain, and the old address tells browsers they may be used on the new one (Chrome, Edge and Safari; Firefox users add a new passkey once);
- wallets saved in a browser move with **My Account → Security → Move it here** (or `/vault-move`): a small window of the old address hands over the encrypted vault, and each wallet is kept after it unlocks once. The old copy stays.

Also add the new address in the Xaman developer console and in WalletConnect (Reown) before the switch.

## Passkey wallet

People can create a wallet in their browser. Its secret key is encrypted on their device; your server never sees it. See [Passkey wallet](/help/passkey-wallet).

Some devices can't protect a wallet with the passkey alone. **Allow a PIN as backup** lets them use a PIN in addition.

## Social login

People without a wallet can join with **Continue with X** or **Continue with Google**. After the sign-in at X or Google, the site creates a new wallet in their browser, exactly like **Create wallet with passkey**: the seed is shown once, the wallet is secured with a passkey on their device, and they are logged in. Your server never sees the secret key, and it keeps no X or Google password or token. It stores the account's id and public name (a Google e-mail only as a fingerprint, never the address), so one X or Google account can create only one wallet.

X or Google is only for joining. People who joined before log in with the passkey of their wallet; if they sign in with X or Google again, the connect window tells them which wallet the account belongs to.

Social login needs the passkey wallet switched on (see above). To set it up:

- **X:** in the X developer portal, open your app → **Settings** → **User authentication settings** → **Set up** (or **Edit**):
  - **App permissions:** Read is enough for joining. If the same X app also posts for your site, choose **Read and write**.
  - **Type of App:** **Web App, Automated App or Bot**.
  - **Callback URI / Redirect URL:** your site's address followed by `/api/v1/onboarding/social/x/callback`, for example `https://example.com/api/v1/onboarding/social/x/callback`. One X app can have several callback addresses.
  - **Website URL:** your site's address.

  After **Save**, X shows the **OAuth 2.0 Client ID** and **Client Secret** once. Copy both into the fields here. If you missed the secret, open **Keys and tokens** → **OAuth 2.0 Client ID and Client Secret** and choose **Regenerate**. The **Consumer Key**, **Consumer Key Secret** and **Bearer Token** on the same page are X's older keys (OAuth 1.0a). Social login doesn't use them.
- **Google:** in the Google Cloud console, open **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Web application**. Authorized redirect URI: your site's address followed by `/api/v1/onboarding/social/google/callback`. Fill in the consent screen with your site's name and the scopes `openid`, `email` and `profile`. Copy the client ID and client secret here.

Switch **Join with X** or **Join with Google** on and save. The buttons appear in the connect window.

## Send and receive

Switch sending off, or limit the amount per payment and the number of payments per hour. Receiving always works: the XRP Ledger delivers payments without this site.

## Swap

[Swap](/help/swap) lets people change XRP into RLUSD and back under **My Account**. Each swap is filled at once on the exchange of the XRP Ledger, or not at all.

- **Swap allowed:** switch the Swap card on or off. During maintenance, swapping is paused too.
- **Maximum per swap** and **swaps per hour** protect your users and your site.
- **Platform fee:** 0 by default. If you set one (at most 3 %), enter your **fee wallet** too. The fee is paid in XRP. The swap and the fee payment go to the XRP Ledger as one transaction that users sign once (a Batch, all or nothing). If the swap goes through, the fee is paid with it. If nothing was swapped, nobody pays a fee. Without a valid fee wallet, Swap stays off and the admin panel says why.

Swap needs an XRPL node that can calculate a transaction in advance (`simulate`). The public nodes of the default setup can.

## Support

Switches the [support form](/support) on or off and limits how many messages one visitor can send per hour. You read them under **Admin → Messages**.

## Search engines

**Public market pages** adds pages that search engines can find: a page for every token with an AMM pool of at least 100 XRP (`/token/…`), one for every token/token pool (`/pool/…`), the lists `/tokens`, `/pools` and `/pools/new`, the XRP/RLUSD market and a swap page. Each page has its own title, description and structured data, and the site gets a sitemap (`/sitemap.xml`). The text of every page is written from live ledger numbers; nothing is copied from other sites.

Help and legal pages then get their own search engine tags too, and every help page is in the sitemap. It is **off** by default. Switch it on only for your main public site: if many sites show the same pages, search engines treat them as copies.

- **Minimum XRP to index:** pages of smaller pools stay reachable but ask search engines not to list them (`noindex`). Pools with a high risk level are never listed.
- **News site:** the address of your own news site about the XRP Ledger market, if you have one. Token pages link to it.
- `/robots.txt` always keeps search engines out of the admin panel, My Account, the wallet and the API.

## Module hub

The list of modules comes from a hub and carries its signature. Change its address or key only if you run your own hub.

**Daily check-in** tells the hub once a day that your installation exists. See [Daily check-in](/help/check-in).
