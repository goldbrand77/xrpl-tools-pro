// XRP against RLUSD from the XRP Ledger itself: order book and AMM pool. The same file is in the app and in the hub.
export const RLUSD = Object.freeze({ currency: "524C555344000000000000000000000000000000", issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De" });
const XRP = Object.freeze({ currency: "XRP" });
const DEPTH_XRP = 100; // an offer counts only once this much can be traded: a tiny offer can't set the price
const MAX_SPREAD = 0.05;
const MIN_POOL_RLUSD = 10_000;

const xrpOf = (a) => Number(a) / 1e6;
const valid = (n) => Number.isFinite(n) && n > 0;

/** RLUSD per XRP at which DEPTH_XRP can be traded, or null. Offers come best first. */
export function priceAtDepth(offers, side) {
  let sum = 0;
  for (const o of offers || []) {
    const [xrp, usd] = side === "ask" ? [xrpOf(o.TakerGets), Number(o.TakerPays?.value)] : [xrpOf(o.TakerPays), Number(o.TakerGets?.value)];
    if (!valid(xrp) || !valid(usd)) continue;
    // Offers whose owner does not hold the amount any more are only partly there.
    const funded = side === "ask" ? o.taker_gets_funded : o.taker_pays_funded;
    sum += funded === undefined ? xrp : xrpOf(funded);
    if (sum >= DEPTH_XRP) return usd / xrp;
  }
  return null;
}

/** The price of the AMM pool, kept between the best buy and sell offer. Throws if the market gives no sensible price. */
export function priceFrom({ ask, bid, pool }) {
  const amm = pool && valid(pool.xrp) && pool.rlusd >= MIN_POOL_RLUSD ? pool.rlusd / pool.xrp : null;
  if (valid(ask) && valid(bid)) {
    const [low, high] = bid < ask ? [bid, ask] : [ask, bid];
    const middle = (low + high) / 2;
    if ((high - low) / middle <= MAX_SPREAD) return amm ? Math.min(Math.max(amm, low), high) : middle;
  }
  if (amm) return amm;
  throw new Error("no sensible XRP/RLUSD price on the ledger");
}

/** `request` sends one command to a ledger node. */
export async function readPrice(request) {
  const at = { ledger_index: "validated" };
  const [asks, bids, amm] = await Promise.all([
    request({ command: "book_offers", taker_gets: XRP, taker_pays: RLUSD, limit: 30, ...at }),
    request({ command: "book_offers", taker_gets: RLUSD, taker_pays: XRP, limit: 30, ...at }),
    request({ command: "amm_info", asset: XRP, asset2: RLUSD, ...at }).catch(() => null)
  ]);
  const a = amm?.result?.amm;
  const price = priceFrom({ ask: priceAtDepth(asks.result.offers, "ask"), bid: priceAtDepth(bids.result.offers, "bid"), pool: a ? { xrp: xrpOf(a.amount), rlusd: Number(a.amount2?.value) } : null });
  return Number(price.toFixed(6));
}

/** All RLUSD issued on the XRP Ledger. */
export async function readSupply(request) {
  const res = await request({ command: "gateway_balances", account: RLUSD.issuer, strict: true, ledger_index: "validated" });
  const n = Number(res.result.obligations?.[RLUSD.currency]);
  if (!valid(n)) throw new Error("no RLUSD supply in the answer");
  return Math.round(n);
}
