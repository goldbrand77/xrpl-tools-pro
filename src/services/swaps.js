// Swap XRP <-> RLUSD: who may swap, the admin's settings, what the node knows about the account,
// the stored quotes and the swap log. Transactions and maths are in src/xrpl/swap.js.
import { query } from "../db/mysql.js";
import { getJson, setJson, getRedis } from "../db/redis.js";
import { getSetting } from "./settings.js";
import { getPrice } from "./price.js";
import { consumeRateLimit } from "../middleware/security.js";
import { randomHex } from "../lib/crypto.js";
import { request } from "../xrpl/client.js";
import * as pay from "../xrpl/payment.js";
import * as sw from "../xrpl/swap.js";
import { logger } from "../lib/logger.js";

const QUOTE_TTL_SEC = Math.ceil(sw.QUOTE_TTL_MS / 1000);
const quoteKey = (id) => `swap:quote:${id}`;

/** The admin's swap settings, read once per request. `problem`: why swap is off for everybody, or null. */
export async function swapSettings() {
  const [enabled, maxXrp, perHour, feePercent, feeAccount, feeTag, network] = await Promise.all([
    getSetting("swap.enabled"), getSetting("swap.max_xrp"), getSetting("swap.max_per_hour"),
    getSetting("swap.fee_percent"), getSetting("swap.fee_account"), getSetting("swap.fee_destination_tag"), getSetting("xrpl.network")
  ]);
  const token = sw.rlusdFor(network);
  const fee = sw.feeConfig({ feeBps: Math.round(Number(feePercent || 0) * 100), feeAccount, feeTag }); // percent in the settings, hundredths inside
  let problem = null;
  if (!enabled) problem = { code: "SWAP_DISABLED", error: "Swap is turned off on this site." };
  else if (!token) problem = { code: "SWAP_NETWORK", error: `Swap is not offered on ${network}.` };
  else if (fee.error) problem = { code: "SWAP_FEE_CONFIG", error: "Swap is not available right now (the platform fee is not set up correctly).", admin: fee.error };
  return {
    enabled: !!enabled,
    network,
    token,
    fee: fee.error ? { bps: 0, account: null, tag: null } : fee,
    max_xrp_drops: BigInt(Number(maxXrp) || 0) * 1_000_000n,
    per_hour: Number(perHour) || 10,
    problem
  };
}

/** May this owner start a swap right now? null or { status, code, error }. Counts one attempt. */
export async function swapGate(owner, settings) {
  if (!owner?.connected) return { status: 401, code: "SESSION_REQUIRED", error: "connect required" };
  if (settings.problem) return { status: 403, code: settings.problem.code, error: settings.problem.error };
  if (!owner.access?.isAdmin && (await getSetting("app.maintenance_mode"))) {
    return { status: 503, code: "MAINTENANCE", error: "maintenance in progress, swapping is paused" };
  }
  const limited = await consumeRateLimit("swaps:start", `u${owner.user_account_id}`, settings.per_hour, 3600);
  if (!limited.ok) return { status: 429, code: "RATE_LIMITED", error: "too many swaps started, please retry later", retry_after_sec: limited.retryAfterSec };
  return null;
}

/** XRP figures, the RLUSD trust line and the issuer's flags, all from the validated ledger. */
export async function readSwapAccount(account, token) {
  const [summary, fig, lines, issuer] = await Promise.all([
    pay.accountSummary(account),
    pay.ledgerFigures(),
    request({ command: "account_lines", account, peer: token.issuer, ledger_index: "validated" })
      .then((r) => r.result?.lines || []).catch((err) => (err?.data?.error === "actNotFound" ? [] : Promise.reject(err))),
    request({ command: "account_info", account: token.issuer, ledger_index: "validated" }).then((r) => r.result?.account_data || {})
      .catch((err) => (err?.data?.error === "actNotFound" ? null : Promise.reject(err)))
  ]);
  if (!issuer) throw Object.assign(new Error("the RLUSD issuer does not exist on this network"), { code: "SWAP_TOKEN_MISSING" });
  return { summary, reserveInc: fig.reserveInc, line: sw.tokenLine(lines, token), issuerFlags: Number(issuer.Flags || 0) };
}

/** The market price (RLUSD per XRP) for the price impact, or null when it is not known. */
export async function marketPrice() {
  try {
    const p = await getPrice();
    return Number.isFinite(p?.rlusd) && p.rlusd > 0 ? p.rlusd : null;
  } catch {
    return null;
  }
}

/** XRP value of what the user gives, for the limit per swap (RLUSD at the quote's own price). */
export function xrpValueDrops(q) {
  if (q.direction === "XRP_RLUSD") return q.amount_units;
  return q.price > 0 ? BigInt(Math.ceil(Number(q.amount_units) / q.price)) : q.expected_out_units;
}

// ---------- quotes ----------

export const toStored = (q) => Object.fromEntries(Object.entries(q).map(([k, v]) => [k, typeof v === "bigint" ? `${v}n` : v]));
export const fromStored = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v]));

/** Keep a quote for 30 seconds, bound to the user and wallet that asked for it. Returns its id. */
export async function storeQuote(owner, quote, extra = {}) {
  const id = randomHex(16);
  await setJson(quoteKey(id), { ...toStored(quote), ...extra, user_id: owner.user_account_id, wallet: owner.wallet_address, at: Date.now() }, QUOTE_TTL_SEC);
  return id;
}

/** Take a quote (once): only the same user and wallet, only while it is fresh. null otherwise. */
export async function takeQuote(owner, id) {
  if (!/^[0-9a-f]{32}$/.test(String(id || ""))) return null;
  const key = quoteKey(id);
  let raw;
  try {
    // GET + DEL in one MULTI: a quote can be used only once (GETDEL needs Redis 6.2, older servers are still common).
    const [[, value]] = await getRedis().multi().get(key).del(key).exec();
    raw = value;
  } catch {
    raw = null;
  }
  const row = raw ? JSON.parse(raw) : null;
  if (!row || row.wallet !== owner.wallet_address || Number(row.user_id) !== Number(owner.user_account_id)) return null;
  if (Date.now() - Number(row.at) > sw.QUOTE_TTL_MS) return null;
  return fromStored(row);
}

export { getJson, setJson };

// ---------- log ----------

export async function logSwapStart({ swapUid, userId, wallet, provider, quote }) {
  try {
    await query(
      `INSERT INTO swap_log (swap_uid, user_id, wallet_address, provider, direction, amount_in, expected_out, min_out, limit_bps, fee_bps, fee_xrp, fee_status, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
      [swapUid, userId, wallet, provider, quote.direction, sw.fromUnits(quote.amount_units), sw.fromUnits(quote.expected_out_units), sw.fromUnits(quote.min_out_units),
        quote.limit_bps, quote.fee_bps || 0, quote.fee_drops > 0n ? sw.fromUnits(quote.fee_drops) : null, quote.fee_drops > 0n ? "PENDING" : "NONE"]
    );
  } catch (err) {
    logger.warn({ err: err.message }, "[SWAP] log insert failed");
  }
}

/** status: VALIDATED | KILLED | FAILED | REJECTED | EXPIRED (SUBMITTED keeps it PENDING). */
export async function logSwapUpdate(swapUid, { status, txHash, ledgerIndex, errorCode, inUnits, outUnits, feeStatus, feeTxHash } = {}) {
  try {
    await query(
      `UPDATE swap_log SET status = ?, tx_hash = COALESCE(?, tx_hash), ledger_index = COALESCE(?, ledger_index), error_code = COALESCE(?, error_code),
         delivered_in = COALESCE(?, delivered_in), delivered_out = COALESCE(?, delivered_out),
         fee_status = COALESCE(?, fee_status), fee_tx_hash = COALESCE(?, fee_tx_hash)
        WHERE swap_uid = ?`,
      [status === "SUBMITTED" ? "PENDING" : status, txHash || null, ledgerIndex ?? null, errorCode ? String(errorCode).slice(0, 64) : null,
        inUnits !== undefined ? sw.fromUnits(inUnits) : null, outUnits !== undefined ? sw.fromUnits(outUnits) : null, feeStatus || null, feeTxHash || null, swapUid]
    );
  } catch (err) {
    logger.warn({ err: err.message }, "[SWAP] log update failed");
  }
}

// ---------- market view for the Swap tab: order book and AMM pool of XRP / RLUSD ----------
const BOOK_LEVELS = 15;
const BOOK_FRESH_MS = 5_000;
const BOOK_OFFERS = 200; // offers read per side: enough to fill 15 levels when the grouping is coarse
/** Price steps the order book can be grouped by (RLUSD per XRP). */
export const BOOK_GROUPS = Object.freeze(["0.0001", "0.001", "0.01", "0.1"]);
const bookCache = new Map(); // `${network}:${issuer}` -> { at, asks, bids, pool } (raw offers, grouped per request)

/** "Auto": two decimals below the price's first digit (0.79 -> 0.001, 1.85 -> 0.01), within the steps offered. */
export function autoGroup(price) {
  if (!(price > 0)) return "0.001";
  const step = 10 ** (Math.floor(Math.log10(price)) - 2);
  return BOOK_GROUPS.find((g) => Number(g) >= step - 1e-12) || BOOK_GROUPS.at(-1);
}

/**
 * Offers grouped by price (RLUSD per XRP) in steps of `group`, best first. side "ask": XRP for sale (taker gets XRP),
 * "bid": RLUSD for sale. Bids round down and asks round up to the step, as exchanges do, so a level never shows a better
 * price than its offers. Each level: [price, xrp, rlusd]. Unfunded parts of an offer do not count.
 */
export function bookLevels(offers, side, levels = BOOK_LEVELS, group = "0.0001") {
  const step = Number(group);
  const places = (String(group).split(".")[1] || "").length;
  const out = [];
  for (const o of offers || []) {
    const [gets, pays] = [o.taker_gets_funded ?? o.TakerGets, o.taker_pays_funded ?? o.TakerPays];
    const xrp = side === "ask" ? Number(gets) / 1e6 : Number(pays) / 1e6;
    const rlusd = side === "ask" ? Number(pays?.value) : Number(gets?.value);
    if (!(xrp > 0) || !(rlusd > 0)) continue;
    // A partly funded offer keeps its price: scale the other side with the funded part.
    const fullXrp = side === "ask" ? Number(o.TakerGets) / 1e6 : Number(o.TakerPays) / 1e6;
    const fullRlusd = side === "ask" ? Number(o.TakerPays?.value) : Number(o.TakerGets?.value);
    const price = fullRlusd / fullXrp;
    if (!Number.isFinite(price) || price <= 0) continue;
    const n = side === "ask" ? Math.ceil(price / step - 1e-9) : Math.floor(price / step + 1e-9);
    const key = Number((n * step).toFixed(places));
    if (!(key > 0)) continue;
    const amountXrp = side === "ask" ? xrp : rlusd / price;
    const last = out[out.length - 1];
    if (last && last[0] === key) { last[1] += amountXrp; last[2] += amountXrp * price; continue; }
    if (out.length === levels) break;
    out.push([key, amountXrp, amountXrp * price]);
  }
  return out.map(([p, x, r]) => [p, Number(x.toFixed(2)), Number(r.toFixed(2))]);
}

/**
 * Order book and pool for the network's RLUSD. The offers are cached a few seconds; `group` ("auto" or one of
 * BOOK_GROUPS) only changes how they are put together.
 */
export async function readMarket(token, network, group = "auto") {
  const key = `${network}:${token.issuer}`;
  let raw = bookCache.get(key);
  if (!raw || Date.now() - raw.at >= BOOK_FRESH_MS) {
    const XRP = { currency: "XRP" };
    const at = { ledger_index: "validated" };
    const [asks, bids, amm] = await Promise.all([
      request({ command: "book_offers", taker_gets: XRP, taker_pays: token, limit: BOOK_OFFERS, ...at }),
      request({ command: "book_offers", taker_gets: token, taker_pays: XRP, limit: BOOK_OFFERS, ...at }),
      request({ command: "amm_info", asset: XRP, asset2: token, ...at }).catch(() => null)
    ]);
    const a = amm?.result?.amm;
    const poolXrp = a ? Number(a.amount) / 1e6 : 0;
    const poolRlusd = a ? Number(a.amount2?.value) : 0;
    raw = {
      at: Date.now(),
      asks: asks.result?.offers || [],
      bids: bids.result?.offers || [],
      pool: poolXrp > 0 && poolRlusd > 0 ? { xrp: Math.round(poolXrp), rlusd: Math.round(poolRlusd), price: Number((poolRlusd / poolXrp).toFixed(4)), fee_pct: a.trading_fee !== undefined ? Number(a.trading_fee) / 1000 : null } : null
    };
    bookCache.set(key, raw);
  }
  // The price "Auto" goes by: the best offers, else the pool.
  const best = bookLevels(raw.asks, "ask", 1)[0]?.[0] || bookLevels(raw.bids, "bid", 1)[0]?.[0] || raw.pool?.price || 0;
  const auto = autoGroup(best);
  const used = BOOK_GROUPS.includes(group) ? group : auto;
  return {
    asks: bookLevels(raw.asks, "ask", BOOK_LEVELS, used),
    bids: bookLevels(raw.bids, "bid", BOOK_LEVELS, used),
    pool: raw.pool,
    group: used,
    group_auto: auto,
    groups: BOOK_GROUPS,
    at: new Date(raw.at).toISOString()
  };
}
