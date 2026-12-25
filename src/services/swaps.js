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
  const [enabled, maxXrp, perHour, feePercent, feeAccount, feeTag, network, pairMin] = await Promise.all([
    getSetting("swap.enabled"), getSetting("swap.max_xrp"), getSetting("swap.max_per_hour"),
    getSetting("swap.fee_percent"), getSetting("swap.fee_account"), getSetting("swap.fee_destination_tag"), getSetting("xrpl.network"),
    getSetting("swap.pair_min_tvl_xrp")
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
    pair_min_tvl_xrp: Number.isFinite(Number(pairMin)) ? Number(pairMin) : 1000,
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

const linesWith = (account, issuer) => request({ command: "account_lines", account, peer: issuer, ledger_index: "validated" })
  .then((r) => r.result?.lines || []).catch((err) => (err?.data?.error === "actNotFound" ? [] : Promise.reject(err)));
const issuerOf = (issuer) => request({ command: "account_info", account: issuer, ledger_index: "validated" }).then((r) => r.result?.account_data || {})
  .catch((err) => (err?.data?.error === "actNotFound" ? null : Promise.reject(err)));

/** XRP figures, the RLUSD trust line and the issuer's flags, all from the validated ledger. */
export async function readSwapAccount(account, token) {
  const [summary, fig, lines, issuer] = await Promise.all([pay.accountSummary(account), pay.ledgerFigures(), linesWith(account, token.issuer), issuerOf(token.issuer)]);
  if (!issuer) throw Object.assign(new Error(`the ${sw.tokenName(token)} issuer does not exist on this network`), { code: token.code ? "POOL_NOT_FOUND" : "SWAP_TOKEN_MISSING" });
  return { summary, reserveInc: fig.reserveInc, line: sw.tokenLine(lines, token), issuerFlags: Number(issuer.Flags || 0) };
}

/** Token -> token: XRP figures and, for both tokens, the user's trust line and the issuer's flags. */
export async function readPairAccount(account, give, get) {
  const same = give.issuer === get.issuer;
  const [summary, fig, l1, i1, l2, i2] = await Promise.all([pay.accountSummary(account), pay.ledgerFigures(),
    linesWith(account, give.issuer), issuerOf(give.issuer), same ? null : linesWith(account, get.issuer), same ? null : issuerOf(get.issuer)]);
  const [lines2, issuer2] = same ? [l1, i1] : [l2, i2];
  if (!i1 || !issuer2) throw Object.assign(new Error("An issuer of these tokens does not exist on this network."), { code: "POOL_NOT_FOUND" });
  return {
    summary,
    reserveInc: fig.reserveInc,
    give: { token: give, line: sw.tokenLine(l1, give), issuerFlags: Number(i1.Flags || 0) },
    get: { token: get, line: sw.tokenLine(lines2, get), issuerFlags: Number(issuer2.Flags || 0) }
  };
}

// ---------- pools of the AMM universe ----------
/** The AMM universe shows mainnet pools: trading them needs a site on mainnet. */
export function poolNetworkCheck(network) {
  if (network !== "mainnet") throw Object.assign(new Error(`The AMM universe shows XRP Ledger mainnet pools. This site runs on ${network}, so trading here works only when it runs on mainnet.`), { code: "POOL_NETWORK" });
}
const ADDRESS = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;
const POOL_TTL_MS = 15_000;
const poolCache = new Map();

/**
 * The token of an XRP pool, read from the node (never from the page): { account, token, price, trading_fee_bps }.
 * price: tokens per XRP in the pool right now. Throws POOL_NOT_FOUND / POOL_NOT_XRP.
 */
const NO_POOL = () => Object.assign(new Error("This pool does not exist on the network this site uses."), { code: "POOL_NOT_FOUND" });

/** A pool's amm_info from the validated ledger (cached a few seconds). Throws POOL_NOT_FOUND. */
async function readAmm(account) {
  if (!ADDRESS.test(account)) throw Object.assign(new Error("This is not a pool address."), { code: "POOL_NOT_FOUND" });
  const hit = ammCache.get(account);
  if (hit && Date.now() - hit.at < POOL_TTL_MS) return hit.amm;
  let amm;
  try {
    amm = (await request({ command: "amm_info", amm_account: account, ledger_index: "validated" })).result?.amm;
  } catch (err) {
    if (["actNotFound", "actMalformed", "ammNotFound", "invalidParams"].includes(err?.data?.error)) throw NO_POOL();
    throw err;
  }
  if (!amm) throw NO_POOL();
  ammCache.set(account, { at: Date.now(), amm });
  if (ammCache.size > 500) ammCache.delete(ammCache.keys().next().value);
  return amm;
}
const ammCache = new Map();

export async function poolToken(account) {
  const hit = poolCache.get(account);
  if (hit && Date.now() - hit.at < POOL_TTL_MS) return hit.value;
  const amm = await readAmm(account);
  const [a, b] = [amm.amount, amm.amount2];
  const xrp = typeof a === "string" ? a : typeof b === "string" ? b : null;
  const tok = typeof a === "object" ? a : typeof b === "object" ? b : null;
  if (!xrp || !tok) throw Object.assign(new Error("Swaps here are for XRP pools. This pool holds two tokens."), { code: "POOL_NOT_XRP" });
  const token = Object.freeze({ currency: tok.currency, issuer: tok.issuer, code: sw.tokenName({ currency: tok.currency, issuer: tok.issuer }) });
  const price = Number(tok.value) / (Number(xrp) / 1e6);
  const value = { account, token, price: Number.isFinite(price) && price > 0 ? price : null, trading_fee_bps: Number(amm.trading_fee || 0) / 10 };
  poolCache.set(account, { at: Date.now(), value });
  if (poolCache.size > 500) poolCache.delete(poolCache.keys().next().value);
  return value;
}

/** XRP per token in the token's own XRP pool on the node (cached a few seconds), or null when it has none. */
export async function xrpPerToken(token) {
  const key = `${token.issuer}:${token.currency}`;
  const hit = xrpPriceCache.get(key);
  if (hit && Date.now() - hit.at < POOL_TTL_MS) return hit.value;
  let value = null;
  try {
    const amm = (await request({ command: "amm_info", asset: { currency: "XRP" }, asset2: { currency: token.currency, issuer: token.issuer }, ledger_index: "validated" })).result?.amm;
    const xrp = [amm?.amount, amm?.amount2].find((x) => typeof x === "string");
    const tok = [amm?.amount, amm?.amount2].find((x) => typeof x === "object");
    const v = xrp && tok ? Number(xrp) / 1e6 / Number(tok.value) : NaN;
    value = Number.isFinite(v) && v > 0 ? v : null;
  } catch (err) {
    if (!["actNotFound", "ammNotFound", "invalidParams", "actMalformed"].includes(err?.data?.error)) throw err;
  }
  xrpPriceCache.set(key, { at: Date.now(), value });
  if (xrpPriceCache.size > 1000) xrpPriceCache.delete(xrpPriceCache.keys().next().value);
  return value;
}
const xrpPriceCache = new Map();

/** Calm size: about 1 % price move in a constant-product pool (x / (R + x) = 1 %), before the pool's fee. */
const calmUnits = (reserve) => sw.toUnits((Number(reserve) / 99).toFixed(6)) ?? 0n;

/**
 * A token/token pool, read from the node (never from the page): both tokens with their reserves and XRP prices, the
 * pool's size in XRP. Throws POOL_NOT_FOUND, or POOL_HAS_XRP for an XRP pool (those swap with XRP_TOKEN / TOKEN_XRP).
 */
export async function poolPair(account) {
  const amm = await readAmm(account);
  const [a, b] = [amm.amount, amm.amount2];
  if (typeof a !== "object" || typeof b !== "object") throw Object.assign(new Error("This pool has an XRP side: swap it with XRP."), { code: "POOL_HAS_XRP" });
  const side = async (x) => {
    const token = Object.freeze({ currency: x.currency, issuer: x.issuer, code: sw.tokenName(x) });
    return { token, reserve: Number(x.value), xrp_per_token: await xrpPerToken(token) };
  };
  const tokens = await Promise.all([side(a), side(b)]);
  const known = tokens.filter((t) => t.xrp_per_token && t.reserve > 0);
  // Both sides of a pool are worth the same: one known XRP price is enough.
  const tvl = known.length === 2 ? known[0].reserve * known[0].xrp_per_token + known[1].reserve * known[1].xrp_per_token
    : known.length === 1 ? 2 * known[0].reserve * known[0].xrp_per_token : null;
  for (const [i, t] of tokens.entries()) {
    const o = tokens[1 - i];
    // A token without an XRP pool: its XRP value through this pool's own price.
    if (!t.xrp_per_token && o.xrp_per_token && t.reserve > 0) t.xrp_per_token = (o.reserve * o.xrp_per_token) / t.reserve;
    t.calm_units = calmUnits(t.reserve);
  }
  return { account, tokens, tvl_xrp: tvl, trading_fee_bps: Number(amm.trading_fee || 0) / 10 };
}

/** The pool's give token and get token from the page's choice of what to give. Throws POOL_TOKEN. */
export function pairSides(pool, giveCurrency, giveIssuer) {
  const i = pool.tokens.findIndex((t) => t.token.currency === String(giveCurrency || "") && t.token.issuer === String(giveIssuer || ""));
  if (i < 0) throw Object.assign(new Error("Choose one of this pool's two tokens to give."), { code: "POOL_TOKEN" });
  return { give: pool.tokens[i], get: pool.tokens[1 - i] };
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
  if (sw.isPair(q.direction)) return q.give_xrp_drops ?? 0n;
  if (q.direction === "XRP_RLUSD" || q.direction === "XRP_TOKEN") return q.amount_units;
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
      `INSERT INTO swap_log (swap_uid, user_id, wallet_address, provider, direction, token_currency, token_issuer, pool_account, get_currency, get_issuer, via, amount_in, expected_out, min_out, limit_bps, fee_bps, fee_xrp, fee_status, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
      [swapUid, userId, wallet, provider, quote.direction, quote.token?.currency || null, quote.token?.issuer || null, quote.pool || null,
        quote.pair?.get.currency || null, quote.pair?.get.issuer || null, quote.via || (quote.pair ? "POOL" : null), sw.fromUnits(quote.amount_units), sw.fromUnits(quote.expected_out_units), sw.fromUnits(quote.min_out_units),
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
