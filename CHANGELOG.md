# Changelog

## v0.9.1 (2026-12-31)

- **Direct links to a pool's own universe**: `/?pool=<pool address>&view=pool` opens the pool with its LP holders and connected pools right away, exactly as if you had clicked into it, without showing the whole universe first. Add `&tab=swap`, `order` or `liquidity` to choose the tab of the card. `/?account=<address>` opens an account the same way. Links without `view=pool` still open the main universe with the pool ringed.
- **The address follows the view**: opening a pool or an account in the AMM universe changes the address in the browser, and the browser's back and forward buttons move between the views.
- **Copy link** next to Back and Universe copies the link to the pool or account you are looking at.

## v0.9.0 (2026-12-27)

- **Any token to any token (route swaps)**: in the AMM universe, a pair search without a direct pool (for example `FUZZY/RLUSD`) now offers **Swap FUZZY → RLUSD · best route by the XRP Ledger**. The swap card compares the ledger's path finding with one offer bridged through XRP and uses the one that pays more. The card shows the route (for example *FUZZY → XRP → RLUSD · order book*), price, price impact and the least you get. A route through paths is a payment to your own wallet: you pay at most the amount typed and get at least the minimum, or nothing happens. A missing trust line and the platform fee, if any, go into the same transaction, so you sign once. At least one of the two tokens needs an XRP pool. The swap log keeps the token bought and the way the swap went (database migration 016).
- **Continue with X or Google (social login)**: the Connect window can offer **Continue with X** and **Continue with Google**. A new user signs in with the provider and creates a new XRPL wallet in the browser, secured with a passkey. The seed is shown once and never leaves the browser. The X or Google account is then linked to that wallet, so it can't be used to create a second wallet. Signing in again with a linked account does not log you in: the window names the wallet and asks you to use its passkey (or its seed on another device). The app stores only the provider's account id, the display name and, for Google, a hash of a verified e-mail address, never tokens. Both providers are off by default. The admin turns them on and enters the OAuth client in **Admin → Settings → Social login** (database migration 017).
- **Token picker in the swap card**: every swap card starts with **You pay [token] ⇅ You get [token]**. Click a token to pick another one: XRP and your own tokens first (with balance), then every token with an XRP pool, deepest first, searchable by code, name or issuer. The card follows the choice: a token for XRP opens its XRP pool, two tokens with a shared pool open that pool, any other pair the best route. A **Swap** button next to the search opens a swap card directly.
- **Every token with the same code**: searching a pair like `FUZZY ARMY` lists a route for each token with that code (several issuers use ARMY, for example), with the name, issuer and pool depth, deepest first. Before, only the token with the largest pool was offered.
- **Swaps are checked with their real limit**: the price check now also dry-runs the exact transaction that is sent, with its minimum. A fill-or-kill offer can be killed although the average price is inside the slippage, because the ledger stops at the first unit that is worse than the limit (seen with ARMY → FUZZY through an AMM pool and the order book). The card then names the smallest slippage that works (with a button to set it), a route swap uses the ledger's paths instead, or the card says to swap in two steps through XRP. No transaction is sent that the ledger would kill at once.
- **Two steps through XRP in one transaction**: when one offer can't fill a token → token swap with a price limit and the ledger finds no path (for example ARMY → FUZZY), the card swaps in two steps: your token → XRP, then XRP → the other token. Both are fill-or-kill offers with their own limit, in ONE Batch transaction that the ledger applies completely or not at all, so you sign once. The second step sells only the XRP the first step brings at least; anything above that stays in your wallet, and the card and the result say how much. The swap log keeps these swaps as `STEPS`.
- Search results show the token you pay and the token you get on two lines, without a scroll bar.
- Fixed: a WalletConnect wallet that signed and sent a swap but reported the ledger's result (for example tecKILLED) was shown as "Your wallet did not sign". The swap is now looked up on the ledger and shown with its real result and explorer link.
- The admin overview lists **Join with X** and **Join with Google** under Login providers. The help says which X keys to use: the OAuth 2.0 Client ID and Client Secret, not the Consumer Key or Bearer Token.

## v0.8.4 (2026-12-25)

- **Scam reports in the risk shield**: tokens reported as a scam in the [xrpl.to](https://xrpl.to) token database are marked **high risk** with the reason, and the data source is linked ("Data by xrpl.to") on the pool card, in the trade panel and on token and pool pages. Xaman refuses to sign for tokens on its scam list and shows a red screen without a way on; with a Xaman wallet, Swap and Order now stay closed for those tokens and say why. Other wallets can still trade after ticking that they checked the token. Withdrawing liquidity stays possible. (Needs a module hub that sends the new reason.)

## v0.8.3 (2026-12-25)

- Fixed: **Cancel** under a Xaman QR code (Swap, Order, Liquidity, featured pool payment) did nothing once the request was already opened on the phone, for example after the 60-second timeout. Xaman can't cancel an opened request, because it can still be signed there. The card now says so, asks you to decline it in Xaman, and offers **Stop waiting here**, which frees the card (a later signature still goes through and shows in your history). A request that was already signed says so and waits for the ledger's answer.

## v0.8.2 (2026-12-25)

- A pool link (`/?pool=…&tab=swap`, used by the token and pool pages and the Telegram trade buttons) now opens the **main universe**: the camera flies to the pool, a blue ring marks it, and its card opens on the chosen tab. Everything works as on the home page (fee voters, your wallet's lines, dragging a planet with its connections). Closing the card removes the ring; the pool's own holder view is one click on the planet. A pool too small for the map's size filter still opens its own view.

## v0.8.1 (2026-12-24)

- Fixed: the AMM universe could stop drawing its lines (LP holders, fee voters, your wallet) and planets could no longer be dragged, mostly when opened with a pool link (`/?pool=…`). Pools created on the ledger since the hub started were added with lines by address while the map was switching views, and the 3D graph stopped at an address it could not find. New pools, wallet lines and holder cluster lines now point at their planets directly.

## v0.8.0 (2026-12-24)

- **AMM universe on the home page**: every AMM pool of the XRP Ledger as a planet in a 3D map, sized by its liquidity, with live trades as sparks. Search by token, code or address; filters for size, fee voters and money flow; with "reduce motion" the map moves without animation. Data comes from the module hub and our own XRPL nodes.
- **Pool card**: liquidity, holders, trading fee, the largest LP holders, wallet clusters among them, analytics from the hub (health, depth, slippage, 24 h change) and a **risk shield** from the issuer's settings on the ledger and the LP structure (low, medium, high; stablecoins, bridged assets and gateway currencies marked separately; lookalike token codes flagged). Facts, not financial advice. Click the issuer or pool address to open it in the universe; the icon behind it copies the full address.
- **Trade in the pool card**: **Swap** any token for XRP (a missing trust line is set in the same transaction), place **Orders** at your own price, and add or take out **Liquidity** (both tokens or one), vote on the pool's trading fee and bid for its auction slot. Fill-or-kill swaps with the ledger's own dry run as the quote, as in My Account.
- **Swap inside token/token pools** (for example FUZZY/DROP): give one token, get the other in one transaction. The XRP Ledger takes the best route: the pool, the order book, or through both tokens' XRP pools. The platform fee, if any, is paid in XRP. A "calm size" shows how much moves the pool's price less than 1 %. New setting `swap.pair_min_tvl_xrp` (default 1,000 XRP): smaller token/token pools get no swap.
- **Token links**: the token section shows the issuer's website and social links (from its xrpl.toml or its account domain). A click first opens a short "You are leaving XRPL TOOLS" window with the full address.
- While a swap, order, liquidity change or feature payment waits for your wallet or the ledger, the message shows a spinner and a soft glow. Stablecoins, bridged assets and gateway currencies no longer show the "Check before you buy" notice.
- **Ledger brain**: money flow between pools (click the icons for the pool of both tokens, a token name for its XRP pool), whale moves, new pools in their first hour, AMM vs order book gaps, a 24-hour time machine and a pool score.
- **My XRPL**: the connected wallet as its own star, with its LP positions, tokens and issued tokens, and chances in its pools. Balances are read again from the ledger shortly after your own swaps, orders, trust lines and payments, and every 2 minutes while the page is open.
- **Featured pools**: pools featured by xrpl.army carry a ring and a ★ label. Anyone can **feature a pool** from its card: 7 days, 30 days or an individual number of days, paid in XRP or RLUSD from the connected wallet or from any wallet (an order number as destination tag and memo). Paid features are labelled "featured · paid" and are a promotion, not a recommendation; size, score and risk shield stay the same. High-risk, lookalike and frozen pools can't be featured. A pool that is already featured can be **featured to the next level**: the new days are added after the current end, and from level 2 the pool wears a gold crown ♛ with a bigger ring in the universe.
- **Pages for search engines** (Settings → Search engines, off by default): a page for every token and pool above a minimum size, token and pool lists, new pools, the XRP market and the swap, each with its own title, description, share picture, breadcrumbs and structured data, plus sitemaps and robots.txt. The help pages and legal pages get descriptions and links to related pages too. New help page "AMM universe".
- **Faster**: pages and scripts are sent compressed, files with a version stamp are cached for a year, and the 3D map loads after the page shows. The home page is ready in about a second instead of ten.
- **Moving to a new address**: set `PREVIOUS_PUBLIC_URL` to the old address and `PUBLIC_URL` to the new one. The old address sends every page to the same page on the new one (301), passkeys stay registered for the old domain and keep working on the new one (Chrome, Edge, Safari), and users bring wallets saved in their browser over with **My Account → Security → Move it here**: still encrypted, and kept only after one unlock. See help → Settings → Moving to a new address.
- **`sudo xrpl-tools move NEW_DOMAIN`**: moves an install to a new address in one step (backup first, same release, certificate and nginx site for the new name). Every later update, also automatic ones, keeps the move. `--old-site own` leaves the old name's nginx site to you (for example a landing page), `--behind-cloudflare` takes visitors' real addresses from Cloudflare, `--previous-domain none` ends the move. Your own nginx lines for the site go in `/etc/nginx/xrpl-tools.d/*.conf` and stay across updates.
- Browsers without a passkey store of their own (for example Firefox and Opera on Linux, which can only ask for a security key) get a short note in the Connect window, at "Create wallet with passkey" and at "Add passkey": use a password manager with passkeys, a security key or a phone, or connect with Xaman or WalletConnect. Help → Passkey wallet explains it.
- A sent payment that was fine on the ledger could show "The signed transaction is not the payment you approved". Nodes answering in API version 2 name the amount `DeliverMax` instead of `Amount`; the checks for payments and for the swap fee now read both.
- `/readyz` no longer shows the XRPL node's address or its error text (Admin → Overview still has them).
- Installer: the check for other nginx sites that already serve the install's names now finds them (it skipped the links in `sites-enabled`) and runs before anything changes, so a clash leaves the install as it was.
- For operators: new table `swap_log` columns for pools (migration 015); new settings `amm.hub_url` (empty: the module hub), `seo.public_pages`, `seo.min_xrp` and `seo.news_url`; new env values `PREVIOUS_PUBLIC_URL`, `AMM_HUB_KEY` (higher hub limits for an approved app) and `STATS_TO_HUB` (page view counts for the hub's statistics, off by default; no cookie, no IP address is sent). Third-party: 3d-force-graph 1.81.4 (MIT), vendored in `public/vendor/`; compression 1.8.2 (MIT).

## v0.7.1 (2026-12-24)

- Fixed: a sent payment that was fine on the ledger could show "The signed transaction is not the payment you approved". Nodes answering in API version 2 name the amount `DeliverMax` instead of `Amount`; the checks for payments and for the swap fee now read both. (Hotfix for production on top of v0.7.0; the same fix is in v0.8.0.)

## v0.7.0 (2026-12-20)

- **Only for yourself** (`install.sh --local`): XRPL TOOLS on an Ubuntu 22.04 / 24.04 computer without a domain, at `http://localhost:5890`. Nothing is reachable from the network: no nginx, no certificate, firewall unchanged, the app listens on 127.0.0.1 only and answers only requests for `localhost`. The module hub works as on a server.
- **Get this App** shows the personal install next to the server command.
- The setup page takes the code from the link (`/setup#code=…`). The code stays in the browser.
- `install.sh --progress-file FILE` writes the progress as JSON lines, for tools that follow the install.
- Fixed: on small phones (320 px) the price card's Trade button pushed My Account wider than the screen. Title and Trade now share the top line; the 24 h change moves below when space is short.

## v0.6.1 (2026-12-20)

- **My Account**: the tabs are now **Swap**, **Send**, **Receive**, **History**. **Swap** opens first.
- **Address book** on the **Send** tab: save recipients with name, address, destination tag, group and note. They are sorted by name under their first letter, with a search. Click a name to fill in the payment. A saved address shows its name in the form and in the review, and a new one can be saved straight from the form. Only you see your address book.
- **History**: swaps appear in **My Account → History** with the label **Swap**: what left your account and what came in, or **not filled** if the price moved. With a platform fee, the fee is its own payment. The tab is now called "Payments and swaps".
- **Orders**: a price more than 5 % worse than the market (below the best buyer when you sell XRP, above the best seller when you buy) is shown in the review and must be confirmed with a tick. This catches typos such as 0.079 instead of 0.79.
- **Module hub settings**: the daily check-in is part of **Admin → Settings → Module hub**: **What is sent?** opens the whole message there. The separate Check-in page and the notice on the admin overview are gone. The warning about changing the hub is at the top, **Set back to default** sits next to **Save** and also switches the daily check-in back on. An empty hub key shows that the built-in key is used.
- **Passkey wallet**: when the wallet's key is stored, the site asks the browser to keep this storage, so the browser doesn't delete it on its own.
- Security: each passkey signature can only be finished by the feature that started it; limits for withdrawing a wallet request (it calls Xaman, whose limit all users share) and for the account summary; cancel of a swap request checks the user as well as the wallet.

## v0.6.0 (2026-12-19)

- **Swap XRP and RLUSD** in My Account, tab "Swap". The price comes from the XRP Ledger itself: the server asks the node to try the swap before you sign, so you see what you will get, the lowest amount you accept and the price impact. The swap is filled at once on the ledger's exchange (order book or AMM pool, whichever is better) or not at all, and the result shows what really moved. Sign with Xaman, WalletConnect or your passkey wallet.
- **Slippage tolerance**: a slider from 0 to 10 %, 0.5 % by default. If the price moves more than that before your swap is filled, nothing is swapped and only the network fee is used. Large price impact is shown in yellow (above 1 %) and red (above 5 %, you confirm it first).
- **Place order**: the switch at the top of the swap card. Choose **Market** (the price now) or **Limit** (your own price), how much you give and how long the order stays (until canceled, 1, 7 or 30 days). The order waits on the ledger's exchange until it is filled, expires or you cancel it; while it is open, 0.2 XRP stay locked. No platform fee on orders.
- **Market view** next to the card: a price chart of XRP in RLUSD (candles from 5 minutes to 1 day, from the module hub; chart by TradingView Lightweight Charts), and a card with three tabs: **Order book** (15 levels per side, a price step to choose: Auto, 0.0001, 0.001, 0.01 or 0.1, the share of bids and asks as a bar, and the AMM pool), **Open** (your open orders, with Cancel) and **Filled** (what your orders bought or sold).
- **My Account, new top cards**: the XRP card shows first what you can send, then the reserve and the account balance; the RLUSD card shows what you hold, its value in XRP, your open offers (one click opens them in the order book) and your trust lines; the third card shows the XRP price in RLUSD with the change over 1 hour, 24 hours and 7 days, a small price line, the 24-hour low and high, and a button to trade.
- **Platform fee for admins** (Settings → Swap): a percentage, 0 by default, at most 3 %, with a fee wallet. The fee travels in the **same transaction** as the swap (an XRPL Batch, all or nothing): one signature, and it is paid only when the swap went through.
- Settings → Swap also sets the maximum per swap and the swaps per user and hour, and switches Swap off.
- Every swap and order carries a public memo, for example "Swapped with XRPL TOOLS by xrpl.army" or "Placed order with XRPL TOOLS by xrpl.army".
- **Modules**: a module that was left out after the app stopped while it was starting can be started again with **Try again** on its admin page. Planned restarts (updates, deploys) no longer count as a stop.
- Settings: decimal values such as 0.25 can be typed; the arrows move in steps of 0.1. Settings → Advanced, module hub: a notice explains what changing the hub connection turns off, and **Set back to default** restores it.
- Passkey wallet: a browser that doesn't hold the wallet's key explains where to sign. The help says that clearing a site's data in the browser also deletes the wallet vault, and that the site never asks you to type your seed.
- **Design without a module**: Admin → Design (template, colors, font, corners, logo) is there on every install, without the Website Builder and without the Coding Agent. The menu and pages still come with the Website Builder; switching it off, even with "Delete all page data", keeps design and logo.
- **Updates**: the Updates page shows "What's new" for the installed version, and release notes are shown as lists.
- **Codex on a server**: connecting the ChatGPT plan explains the last step in three steps; pasting the address of the last page connects right away, and a Paste button reads it from the clipboard.
- Notes and hints in the app are shown in one smaller size.
- For operators: new table `swap_log`; new settings group `swap` (Swap is on by default, platform fee 0). The chart needs a module hub that serves `/api/v1/price/candles`; without it the chart says so and the rest of the swap works. New dependency `lightweight-charts` (Apache-2.0).

## v0.5.2 (2026-12-18)

- **Xaman**: the server follows each sign request on Xaman's WebSocket instead of asking Xaman's API again and again. A request now costs two calls to Xaman: one to create it and one to read the signed result. Only if the WebSocket can't be reached does the app ask the API, at most every 10 seconds and only within the request's minute. The app keeps to 10 calls to Xaman per minute.

## v0.5.1 (2026-12-17)

- **Home** shows the active modules with a button that opens them. Visitors connect their wallet first if a module needs it. Admins see a hint when no module is active yet.
- **Xaman**: a sign request is valid for 60 seconds. After that the app stops asking Xaman, removes the QR code and says that the request timed out. If you had already opened the request, the app keeps looking for it on the ledger. All requests to Xaman are limited per minute and pause when Xaman refuses them.
- Home: the explanation of the three ways to connect is shown only to visitors who aren't connected.

## v0.5.0 (2026-12-16)

- **Modules from the hub**: install, update, step back and remove with a click under Admin → Modules. Every package is signed and checked on your server; a version that doesn't start is replaced by the previous one automatically.
- **Account Controller**, the first module (free): the tab "Controller" in My Account shows users their reserve, trust lines, offers and settings in plain words, and lets them remove what they don't need to get locked XRP back. Every change is explained by the app and signed in the user's own wallet (Xaman, WalletConnect or passkey wallet).
- Modules add a tab to **My Account** or, if they are bigger, an entry to the main menu. A tab is loaded when it is opened, so a module with a problem doesn't affect sending and receiving.
- **XRP price** in RLUSD and the RLUSD supply on the XRP Ledger: on Home, My Account (with the value of your balance) and the admin overview, and as a block for your own pages. Switch it off under Settings → General.
- **Daily check-in** with the module hub: your installation tells it its address, version and active modules once a day. Never wallets, users or payments. Admin → Check-in shows the exact message and switches it off; servers that are already running see a notice seven days before the first message.
- My Account: the balance says that tokens (IOUs) and NFTs are not included, and tabs that come from a module have a small module icon.
- Every transaction made with the app carries a short public memo in one style, for example "Removed trustline with XRPL TOOLS by xrpl.army". The signing dialog shows it.
- Fix: a payment with Xaman or WalletConnect was shown in red after it had succeeded.
- Fix: when the XRPL node stopped answering right after a passkey payment was sent, the payment was reported as failed although it could still go through. The server now keeps looking until the ledger has the answer, and says so if it isn't known yet.
- Fix: a repeated request during a passkey payment could mark the payment as failed while it was still on its way.
- Security: limits against too many requests count an IPv6 network instead of each address, and answers from the module hub are cut off while they arrive if they are too large.
- Privacy Policy and Help name the log of changes that users sign through modules.
- For operators: new database tables. New option `--no-checkin` for `install.sh`. Modules are installed to `/var/lib/xrpl-tools-modules`, which only root can write.

## v0.4.0 (2026-12-16)

- **Coding Agent** module (free, off until an admin activates it): describe a page and an agent builds it. Choose between **Claude Code** (your Anthropic API key, billed by Anthropic) and **Codex** (your ChatGPT plan, connected in the browser). The agent works on a draft only; you check it, look at the preview and publish it under `/p/`. Every version can be put back online.
- The agent runs as its own system user in a sandbox: it sees only the draft, has no command line and no network. A gateway outside the sandbox adds your key or login, so the agent never has it. Published pages run isolated and can't read logins or reach a wallet.
- **Website Builder** module (free): pages from ready-made blocks (slider with images and videos, gallery, text with image, cards, FAQ, prices, countdown and more), your own start page, menu, colors, design templates and logo. Edit texts, images and links directly, without an agent. Videos from YouTube load only after a click.
- **My Account** replaces the Wallet page. The balance and the history update by themselves when a payment is confirmed.
- **Legal pages**: Terms, Privacy Policy, new Risk Notice and an optional imprint, filled from a few questions under Settings → Legal pages. Cookie panel in the footer, age limit, and automatic deletion of old support messages and logs.
- **Admin panel**: a new menu with sections and a search for every setting; one page per settings topic, with links into Help. "Get this App" page for people who want to run their own copy.
- Help: new pages for the Coding Agent, the Website Builder, settings and legal pages.
- For operators: one new database table. The agents are downloaded when the module is activated and need about 600 MB of disk space. Uploads up to 10 MB (nginx).

## v0.3.1 (2026-12-15)

- New logo: a white "A" with a blue bar on a dark rounded square. SVG favicon with PNG fallbacks; the icon also stays visible on light backgrounds (browser tabs, wallet apps).

## v0.3.0 (2026-12-14)

- **Wallet** page: balance, reserve and what is available to send; **Send XRP** with a review step; **Receive** with QR code (optionally with a destination tag); payment history with links to the explorer.
- Send with Xaman (QR / open on the phone), WalletConnect (request in the wallet app) or the passkey wallet on this device. A payment counts as sent only after the ledger validated exactly what was approved.
- Checks before signing: not enough XRP above the reserve, new destination accounts (need the base reserve), destinations that require a tag, accept no XRP or only authorized senders.
- Admin settings *Send and receive*: sending on/off, maximum per payment, payments per hour. Maintenance mode pauses sending. Payments in the admin audit log.
- Every payment carries the memo "Sent with XRPL Tools by xrpl.army" (shown in the review step). Text memos of received payments are shown in the history.
- The passkey payment card moved from Account to Wallet.
- **Updates from the admin panel**: Admin → Updates shows the release on offer with its notes and installs it with one click. Security fixes install automatically by default, in a nightly window you choose (Settings → Updates: off / security / all, channel stable or beta). The hub signs its release list; every release names its git commit, and the server refuses a release whose tag points anywhere else. The app only asks for an update: a root timer (`xrpl-tools-updater`) checks the release and installs it, with backup, health check and automatic rollback.
- Hubs: `xrpl-tools release publish | list | withdraw`. New releases reach community installs 24 h after publishing.
- `xrpl-tools update` checks the commit against the signed release list; `--signed-only` refuses unlisted tags. `install.sh --commit HASH`.
- Custom folder `/var/lib/xrpl-tools/custom` for your own pages and files: never touched by updates, included in backups (with a hub's modules and release list).
- **Help** (book icon in the top bar): a wiki that explains how to use the program. Getting started, connecting a wallet, the passkey wallet and seed backup, send and receive, modules, troubleshooting, FAQ; admin pages for the admin panel and for updates and backups. Search with `/`. Pages are Markdown files in `help/`, rendered on the server without raw HTML. Help is also open during setup.
- **Support** (`/support`): a contact form with topics, ticket number, spam protection and a per-visitor limit. Messages arrive in **Admin → Messages**; a bell icon in the top bar shows new ones. Admins read, close or delete them; closing and deleting are audited.
- **Terms of Service** (`/terms`) and **Privacy Policy** (`/privacy`) for a non-custodial XRPL site, filled with the operator details from Settings → Support and legal. Footer links to Help, Support, Terms and Privacy on every page.
- New logo: favicon, home-screen icon, header and the icon shown in wallet apps.
- Mobile: the top bar shows the logo, the bell (admins), Connect and a menu button; the menu holds all links, Help, Support and the connected wallet with Disconnect.
- Footer link to the source code on GitHub.
- Stylesheets and scripts carry a version stamp and are revalidated, so a browser never mixes cached old files with new pages after an update.

## v0.2.1 (2026-12-14)

- Passkey wallet with a passkey on a phone (QR): one extra scan to lock the vault instead of up to three; PIN vault right away when the passkey can't do it.
- `xrpl-tools update --source DIR` works without a tag again.
- Security: `zod` ≥ 4.6.7 (high severity advisory, via WalletConnect).
- CI on GitHub: tests, shellcheck, audit, secret scan; nightly installer VM tests and e2e.
- Footer credit on every page: "Created with ❤️ for the XRP Community · powered by xrpl.army", plus app version. `NOTICE` file.
- `install.sh --instance NAME`: a further, separate install on the same server (used for staging).
- `xrpl-tools uninstall [--keep-data]`.
- Registry hubs: `xrpl-tools module list | set | remove` manage published modules and their `module.json`.
- Releases: release candidates `vX.Y.Z-rc.N` for staging; `xrpl-tools update` without a tag installs only final releases.

## v0.2.0 (2026-12-14)

Installer, setup wizard and module list.

- One-line installer `install.sh` for Ubuntu 22.04/24.04: private Node.js, own Redis on a Unix socket, own MySQL database over the local socket, systemd, nginx + Let's Encrypt, ufw. Works next to existing sites. Rerun repairs, keeps secrets and never downgrades by accident.
- `xrpl-tools` command: status, doctor, logs, backup, update (backup, health check, automatic rollback), rollback, restart, setup-code, hub-key.
- Setup wizard: no admin yet → every page leads to `/setup`. One-time code from the installer, connect or create a wallet, claim admin.
- Admin panel: **Admins** page (env and database admins), **Modules** page.
- Module registry: a hub publishes the folders of its `repositories/` directory as a signed (Ed25519) list; installations verify it, cache it and refuse older or tampered lists.
- Default XRPL node for new installs: `wss://s2.ripple.com`, fallback `wss://s1.ripple.com`. Clio servers are shown correctly.
- Setup wizard can take Xaman / WalletConnect keys before the first admin logs in.
- `/healthz` reports the version. MIT license.

## v0.1.0

Root stack: admin panel with settings, wallet connect (Xaman, WalletConnect, passkey), passkey wallet onboarding, audit log.
