---
title: AMM universe, token pages and the risk shield
description: How the live map of XRP Ledger AMM pools works, what the token and pool pages show, and how the risk shield rates a pool.
group: Using the app
---

The XRP Ledger has its own exchange built in, and since 2024 its own automated market makers (AMM): pools that hold two assets and trade one against the other at a price set by the ratio of the two. Anyone can create a pool for any pair of assets. **{{app}}** shows all of them on one live map, the **AMM universe**, and gives every token with a pool of its own page.

## The map

Every planet is a pool. Pools of a token with XRP circle the sun in the middle, which stands for XRP; pools of two tokens are linked to the pools of their tokens. The larger a planet, the more liquidity the pool holds.

- **Live trades** light up the pools they touch. The numbers come straight from the XRP Ledger, through our own node.
- **Money flow** draws an arc when one account sells one token and buys another within 10 minutes.
- **Fee voters** are the accounts that voted on a pool's trading fee. The fee of an AMM pool is set by the votes of its liquidity providers.
- **Colour** shows size, health, risk or score; change it under **Filters**.
- **Click a planet** to open its card: price, liquidity, volume, the largest liquidity providers, the risk check and the trade panel (swap, order, liquidity).
- **Share a pool**: open it and click **Copy link** at the top. The link opens this pool with its holders and connected pools directly, without the rest of the map.

## Token pages

Each token with an AMM pool of at least 100 XRP has a page at `/token/<code>-<issuer>`. It shows:

- the **price in XRP**: the XRP in the pool divided by the tokens in it;
- the **change** over 24 hours and 7 days, the **volume** and the number of trades;
- the **holders** of the token and its market value;
- a **chart** of the daily closing price over the last 90 days;
- the **risk check** described below;
- **how much you can trade**: the expected slippage of a swap of 100 to 10,000 XRP;
- the token's **pools with other tokens**, and the links its issuer publishes about itself.

The list of all tokens is at [/tokens](/tokens), all pools at [/pools](/pools), and pools created in the last 24 hours at [/pools/new](/pools/new).

Anyone can issue a token on the XRP Ledger under any code. Two tokens can share a code and still be completely different assets. A token is defined by its **code and its issuer address** together: always check the issuer.

## Risk shield

The risk shield reads the settings of a token's issuer on the XRP Ledger and the structure of the pool's liquidity, and rates the pool **low**, **medium** or **high** risk. A pool starts at 100 points; every finding against it takes points away:

| Finding | Points |
| --- | --- |
| The token is reported as a scam in the xrpl.to token database | 100 |
| The issuer has frozen all trust lines (global freeze) | 50 |
| The 5 largest liquidity providers hold 80 % or more of the LP tokens, not locked | 35 |
| The token uses the code of a listed stablecoin, but from another issuer | 30 |
| The issuer can claw back tokens from holders | 25 |
| The 5 largest liquidity providers hold half or more of the LP tokens, not locked | 15 |
| The issuer still holds its keys: it can change its settings and issue more tokens | 10 |
| The issuer holds half or more of the LP tokens | 10 |
| The issuer can freeze trust lines | 5 |

75 points or more is **low** risk, 45 to 74 **medium**, below 45 **high**.

Findings in a token's favour are listed too: a **blackholed** issuer (its keys are given up, so its settings and supply can never change), an issuer that gave up the right to freeze, and LP tokens that are **locked** (held by blackholed accounts).

Stablecoins and bridged assets are run by their issuer on purpose: keys, freeze and clawback are part of how they work. For those, the issuer's controls are shown as "managed by the issuer" and not counted; the liquidity structure still counts.

**Scam reports** come from the community token database of [xrpl.to](https://xrpl.to) (tokens tagged "Scam"), read every 6 hours. A reported token is always **high** risk. Xaman uses such reports for its own scam list and refuses to sign transactions with those tokens: with a Xaman wallet, the swap and order panels stay closed for them and say why. Other wallets can still trade after ticking that they checked the token themselves.

A pool with high risk is never listed for search engines.

The risk shield is a reading of public ledger data and community reports, not a judgement of a project or its team. A low rating does not make a token safe, and it is not financial advice.

## Price, slippage and fees

A swap against a pool changes the ratio of its two sides, so each further unit costs a little more. The larger the swap compared with the pool, the higher the **price impact**. The token pages show the expected slippage for several swap sizes, and the size up to which a trade moves the price little. See [Swap](/help/swap) for slippage tolerance and the checks before you sign.

Every AMM pool charges a **trading fee** of 0 % to 1 %, voted by its liquidity providers. The fee stays in the pool and goes to them.

## Where the data comes from

All numbers come from the XRP Ledger, read live by our own node, and from the analytics of the {{app}} hub (volume, holders, history). Nothing is copied from other sites. The pool list is refreshed every few minutes; live trades show within seconds.
