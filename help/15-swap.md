---
title: Swap XRP and RLUSD
description: Swap XRP to RLUSD and back in My Account, see the amount before you sign, and understand slippage.
group: Using the app
---

With **Swap** in **My Account** you can change XRP into RLUSD, or RLUSD back into XRP. The swap happens directly on the XRP Ledger, using its exchange and its AMM pool. This site never holds your funds: you sign the swap in your own wallet, and the result arrives in your own account within seconds.

RLUSD is a US dollar stablecoin issued by Ripple on the XRP Ledger.

## Swap step by step

1. Open **My Account** and go to the **Swap** card.
2. Choose the direction: **XRP → RLUSD** or **RLUSD → XRP**.
3. Enter the amount you want to give, or click **Max**.
4. The card shows what you get **right now**, the price, and the **minimum** you will get (see *Slippage tolerance* below). The numbers refresh every few seconds while you look at them.
5. Click **Review swap**, check the summary, then click **Confirm and sign** and sign in your wallet:
   - **Xaman:** scan the QR code, or tap **Open in Xaman** on your phone. The request ends after 60 seconds if you don't sign it.
   - **WalletConnect:** approve the request in your connected wallet.
   - **Passkey wallet:** confirm with your passkey (and PIN, if your vault uses one). Signing happens in the browser where you created the wallet: see [Passkey wallet and seed backup](/help/passkey-wallet).
6. The card follows the swap until the ledger has **validated** it, and then shows exactly what you gave and what you got, with a link to the transaction in the XRPL explorer.

You can click **Cancel request** while the request waits in your wallet. Once you have signed, the swap can't be stopped.

## Slippage tolerance

Prices on the market change every few seconds. The **slippage tolerance** protects you: it is how much less than the shown amount you accept, for example 0.5 %.

- If you get the shown amount or more, the swap goes through. A better price is yours.
- If the market moved so much that you would get less than the **minimum**, **nothing is swapped**. Your funds stay where they were, and only the tiny network fee is used. Get a new price and try again.

A swap is always done **completely or not at all**. It never leaves an open order on the ledger.

Set it with the slider, from 0 % to 10 % in steps of 0.1 %. It starts at 0.5 %. A smaller value protects you better but fails more often when the market is busy or the amount is large. A larger value goes through more often, but you may get up to that much less.

## Chart and order book

Next to the card you see the market:

- **Chart:** the price of XRP in RLUSD on mainnet, as candles of 5 minutes up to one day. The history comes from the module hub; if your site's admin has switched the hub connection off, there is no chart.
- **Order book:** the open offers on the XRP Ledger's exchange, buyers (**bids**) on the left and sellers (**asks**) on the right, best price on top. The selector at the top groups the prices in steps of 0.0001 to 0.1; **Auto** picks a step that fits the price. Grouped bids round down and asks round up, so a level never looks better than its offers. Below the book, a bar shows the share of bids and asks in the levels shown, and the **AMM pool** with its size and fee.

Your swap uses whatever is better at that moment: the offers in the book or the pool. The card's quote already includes this.

The card with the order book has three tabs: **Order book**, **Open** (your open orders, each with **Cancel**) and **Filled** (what your orders bought or sold, newest first, each with a link to the transaction).

## Place order

A swap is filled at once or not at all. With **Place order** (the switch at the top of the card) you set your own price instead, and your order waits on the XRP Ledger's exchange until somebody takes it.

1. Choose **Sell XRP** or **Buy XRP** and enter how much you give.
2. Choose the order type. **Market** takes the price now: the best offer on the order book, or the AMM pool if the book has none. **Limit** is your own price: as soon as you type a price, the order becomes a limit order. It fills only at your price or better and waits on the book until the market gets there.
3. Choose how long the order stays: until canceled, 1 day, 7 days or 30 days.
4. **Review order**, then sign in your wallet, as with a swap. If your price is more than 5 % worse than the market (below the best buyer when you sell XRP, above the best seller when you buy it), the review says so, and you sign only after you tick that you want this price. This catches typos such as 0.079 instead of 0.79.

Good to know:

- If the book already has a matching offer, your order fills at once, in full or in part. The rest stays open.
- You always give exactly the amount you entered. If somebody offers a better price, you get more than shown.
- While your order is open, the XRP Ledger keeps **0.2 XRP** of your wallet locked. You get it back when the order is filled, expires or is canceled.
- To cancel, open the **Open** tab next to the chart and choose **Cancel**. You sign the cancel like any other transaction; it costs only the network fee.
- There is no platform fee on orders, only the network fee of a few drops.

## Price impact

Large swaps move the price, because they use up the best offers first. The card shows this as **price impact**:

| Price impact | What you see |
| --- | --- |
| below 1 % | nothing special |
| 1 % to 5 % | a yellow warning |
| above 5 % | a red warning, and you have to tick a box before you can continue |

If the market has not enough for your amount right now, the card tells you. Try a smaller amount or try again later.

## Costs

- **Network fee:** a tiny amount of XRP, usually far below 0.001 XRP.
- **Market:** the price includes the fee of the AMM pool and the difference between buy and sell prices. It is already part of the amount the card shows.
- **Platform fee:** your site's admin may charge a small fee, at most 3 %. By default there is none. If there is one, the card shows it in XRP before you sign, and it is paid in XRP to the site's fee wallet. The swap and the fee travel in **one transaction** that you sign once. The XRP Ledger applies all of it or nothing: if the swap goes through, the fee is paid with it; if nothing was swapped, you pay no platform fee. Your wallet must know this kind of transaction (a "Batch"); current Xaman and Joey Wallet versions do.

## Your first RLUSD and the reserve

To hold RLUSD, your account needs a **trust line** for RLUSD. If you don't have one yet, your first swap to RLUSD creates it automatically, nothing extra to sign. The XRP Ledger keeps **0.2 XRP** of your balance as reserve for it. The card includes this when it shows how much you can swap.

When you swap all your RLUSD back to XRP and the trust line is empty, the ledger removes it again and the 0.2 XRP become available again.

## Checks before you sign

The swap is blocked if:

- your wallet is not activated yet,
- you want to give more than you have (for XRP: more than is available after the reserve and the fee),
- your RLUSD is frozen by its issuer,
- the amount is above the limit your site's admin has set, or swapping is paused.

## Swap results

| What you see | Meaning |
| --- | --- |
| *Scan the QR code with Xaman* or *Confirm the swap in your wallet app* | The request waits in your wallet. |
| *Signed. Waiting for the ledger to validate it* | Sent to the network. This usually takes a few seconds. |
| *Swapped. Validated in ledger …* | Done. The card shows what you gave and what you got. |
| *The price moved. Nothing was swapped* | The market was worse than your minimum. Only the network fee was used. |
| *The swap failed on the ledger* | The network refused it, and the message says why. Nothing was swapped. |
| *You declined the request* or *The request expired* | Nothing was sent. |

Every swap carries a short public memo, *Swapped with XRPL TOOLS by xrpl.army*. Swaps appear in your history (**My Account → History**) with the label **Swap**: what you gave and what you got, or **not filled**.

## Any token to any token

In the AMM universe you can swap one token for another even when no pool holds both. There are three ways to start:

- **The Swap button** next to the search opens a swap card (XRP to RLUSD to begin with).
- **You pay / You get** at the top of every swap card: click a token and pick another one from the list. The list shows XRP and your own tokens first, with how much you hold, then every token with an XRP pool, the deepest pool first. Type to find a token by code, name or issuer address. The **⇅** button turns the direction around. The card follows your choice: a token for XRP opens the token's XRP pool, two tokens that share a pool open that pool, any other pair opens a route.
- **The search**: type the pair, for example `FUZZY/RLUSD`. If no pool holds both, the results offer **Swap FUZZY → RLUSD**.

Several tokens can use the same code, for example a few different ARMY tokens from different issuers. The search then lists every combination with each token's name and issuer, the pair with the deepest XRP pools first, so you can pick the exact token you mean. Check the issuer before you swap. Only tokens whose XRP pool is in the universe list can be picked: lower **Min. liquidity** in the filters to see smaller ones.

The XRP Ledger finds the route itself: through XRP, other currencies, AMM pools and order books. The server compares these ways and the card shows the one that works best:

- **One offer**, bridged through XRP where that pays more. It fills at once at your limit or not at all, like every other swap.
- **A route along the paths the ledger found**: a payment from your wallet to your own wallet in the other token. You pay at most the amount you typed and get at least the amount under **At least**. If the ledger can't deliver that much, nothing happens and only the network fee is used.
- **Two steps through XRP in one transaction**, when one offer can't be filled with a price limit and the ledger finds no path: first your token to XRP, then XRP to the other token. Each step is a fill-or-kill offer with its own limit, and both go into one transaction that the ledger applies completely or not at all. You sign once. The second step sells only the XRP the first step brings at least. If the first step brings more, the rest stays in your wallet; the card says up to how much. The **Route** line then reads, for example, *ARMY → XRP → FUZZY · two steps*.

Before you can sign, the card dry-runs the exact transaction with its minimum (with two steps: each step on its own). If the XRP Ledger couldn't fill it at your slippage, the button stays off and the card says what works: a higher slippage (one click sets it), a smaller amount, or two separate swaps through XRP. The dry run of the second step needs that much XRP in your wallet already; if it is missing, the card offers the two separate swaps.

The **Route** line shows the steps, for example *FUZZY → XRP → RLUSD · order book*. The ledger picks the final route at the moment it applies the swap. What is guaranteed is the most you pay and the least you get. A missing trust line for the token you get is set in the same transaction, and so is the platform fee, if there is one. At least one of the two tokens needs an XRP pool, because the swap's value in XRP decides the limit per swap and the fee.

## Good to know

- RLUSD is issued by Ripple, not by this site. Its issuer can freeze RLUSD and can take it back from an account ("clawback"), for example on a court order. This is a feature of RLUSD, and the same in every wallet and app.
- This site only prepares the transaction and shows market data from the XRP Ledger. It does not give investment advice and does not trade for you.
- Swaps on the XRP Ledger are final. Check the amount and the direction before you sign.

## If Swap is missing

Your site's admin can switch Swap off or pause it. Swap also needs an XRPL node that can calculate a swap in advance. If the node can't, the card says *Swap is not available right now*, and the admin sees the reason in the admin panel.
