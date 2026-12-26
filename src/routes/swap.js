// Swap XRP <-> RLUSD (built in). Same safeguards as Send (routes/send.js):
//  - the quote comes from the node's `simulate`, is bound to the user and wallet, lives 30 seconds and is used once;
//  - the server builds the transaction from the stored quote, never from values the page sends;
//  - one OfferCreate with tfSell | tfFillOrKill: all at once at the limit, or nothing (tecKILLED), never an open offer;
//  - "success" only after the validated ledger shows exactly the approved swap, with what really moved.
// Platform fee above 0: swap and fee payment go as ONE Batch transaction with tfAllOrNothing, one signature.
// The ledger applies both or neither, so the fee is paid only when the swap went through.
import { Router } from "express";
import { getEnv } from "../config/env.js";
import { getSetting } from "../services/settings.js";
import { randomHex } from "../lib/crypto.js";
import { getJson, setJson } from "../db/redis.js";
import { rateLimit, requireSession, sendRateLimited } from "../middleware/security.js";
import * as swaps from "../services/swaps.js";
import * as sw from "../xrpl/swap.js";
import { request, autofill } from "../xrpl/client.js";
import * as pay from "../xrpl/payment.js";
import * as xaman from "../providers/xaman.js";
import { REQUEST_TTL_SEC, LEDGER_WINDOW, XAMAN_LATE, advanceRequest, askWalletConnect, explorerTxUrl, isFinal, signMethod } from "../services/wallet_requests.js";
import { finishIntent, passkeySigner, prepareFailed, startIntent } from "../webauthn/signing.js";
import { getCandles, CANDLE_INTERVALS } from "../services/price.js";
import { logger } from "../lib/logger.js";

const swapKey = (uid) => `swap:${uid}`;
const intentKey = (intentUid) => `swap:intent:${intentUid}`;
/** The fee wallet itself pays no platform fee (a payment to itself is not possible). */
const feeFor = (settings, wallet) => (settings.fee.bps > 0 && settings.fee.account === wallet ? { bps: 0, account: null, tag: null } : settings.fee);
const KILLED_MESSAGE = "The price moved. Nothing was swapped, only the network fee was used.";
const NOT_APPLIED_MESSAGE = "The price moved. Nothing was swapped and no platform fee was paid, only the network fee was used.";
const isBatch = (expected) => expected?.TransactionType === "Batch";

function xrplDown(res, err, what) {
  if (err?.code === "SWAP_TOKEN_MISSING") {
    return res.status(503).json({ ok: false, error: "Swap is not available on this network right now: RLUSD does not exist here.", code: "SWAP_TOKEN_MISSING" });
  }
  if (err?.code === "POOL_NOT_FOUND" || err?.code === "POOL_NOT_XRP" || err?.code === "POOL_HAS_XRP") return res.status(404).json({ ok: false, error: err.message, code: err.code });
  if (err?.code === "POOL_TOKEN") return res.status(400).json({ ok: false, error: err.message, code: err.code, field: "give" });
  if (err?.code === "POOL_NETWORK") return res.status(409).json({ ok: false, error: err.message, code: err.code });
  logger.error({ err: err?.message }, `[SWAP] ${what} failed`);
  return res.status(502).json({ ok: false, error: "the XRPL node did not answer, please retry", code: "XRPL_UNAVAILABLE" });
}

const blockedAnswer = (res, blocked) => (blocked.code === "RATE_LIMITED"
  ? sendRateLimited(res, { retryAfterSec: blocked.retry_after_sec }, blocked.error)
  : res.status(blocked.status).json({ ok: false, error: blocked.error, code: blocked.code }));

async function txOrNull(hash) {
  try {
    return (await request({ command: "tx", transaction: String(hash).toUpperCase() })).result;
  } catch (err) {
    if (err?.data?.error === "txnNotFound") return null;
    throw err;
  }
}

/**
 * Swap with a platform fee: the Batch is read from the ledger, then its inner swap and fee payment by their ids.
 * All or nothing: a validated Batch without its inner swap means nothing was applied (the swap could not be filled).
 */
async function verifyBatch(hash, expected, row) {
  const outer = await txOrNull(hash);
  if (!outer?.validated) return { state: "pending" };
  const tx = outer.tx_json || outer.tx;
  const ledger_index = outer.ledger_index ?? null;
  if (!sw.sameBatch(tx, expected)) return { state: "mismatch", code: "TX_MISMATCH" };
  const code = String(outer.meta?.TransactionResult || "");
  if (code !== "tesSUCCESS") return { state: "failed", code, ledger_index };
  const ids = sw.innerHashes(tx);
  const parts = sw.batchParts(expected);
  const inner = await txOrNull(ids.swap);
  if (!inner?.validated) return { state: "failed", code: "BATCH_NOT_APPLIED", ledger_index };
  const v = parts.swap2 ? await verifySteps(inner, ids, parts, row, ledger_index) : sw.evaluateSwap(inner, parts.swap, { direction: row.direction, token: row.token, pair: row.pair });
  if (v.state !== "success") return { ...v, state: v.state === "killed" ? "failed" : v.state };
  const fee = ids.fee ? await txOrNull(ids.fee) : null;
  return { ...v, ledger_index, fee_hash: fee?.validated && fee.meta?.TransactionResult === "tesSUCCESS" ? ids.fee : null };
}

/**
 * A swap in two steps (RS-117): the first offer gave the token and got XRP, the second gave XRP and got the bought
 * token. The user gave what the first step took and got what the second step brought; the XRP the first step got above
 * what the second one sold stayed in the wallet.
 */
async function verifySteps(inner, ids, parts, row, ledger_index) {
  const v1 = sw.evaluateSwap(inner, parts.swap, { direction: "TOKEN_XRP", token: row.pair.give });
  if (v1.state !== "success") return v1;
  const inner2 = await txOrNull(ids.swap2);
  if (!inner2?.validated) return { state: "failed", code: "BATCH_NOT_APPLIED", ledger_index };
  const v2 = sw.evaluateSwap(inner2, parts.swap2, { direction: "XRP_TOKEN", token: row.pair.get });
  if (v2.state !== "success") return v2;
  return { state: "success", ledger_index, in_units: v1.in_units, out_units: v2.out_units, xrp_kept_units: v1.out_units - v2.in_units };
}

/** The ledger's view of a swap transaction, as the shared request code expects it (tecKILLED counts as failed). */
async function verifySwap(hash, expected, row) {
  if (!/^[0-9A-F]{64}$/i.test(String(hash || ""))) return { state: "pending" };
  if (isBatch(expected)) return verifyBatch(hash, expected, row);
  try {
    const res = await request({ command: "tx", transaction: String(hash).toUpperCase() });
    const v = sw.evaluateSwap(res.result, expected, { direction: row.direction, token: row.token, pair: row.pair });
    return v.state === "killed" ? { ...v, state: "failed" } : v;
  } catch (err) {
    if (err?.data?.error === "txnNotFound") return { state: "pending" };
    throw err;
  }
}

/** A wallet that returned no hash: look for the approved swap among the account's newest transactions. */
async function findSwap(expected, startLedger, row) {
  const res = await request({ command: "account_tx", account: expected.Account, ledger_index_min: startLedger ? Number(startLedger) : -1, ledger_index_max: -1, limit: 30, forward: false });
  for (const item of res.result?.transactions || []) {
    const tx = item.tx_json || item.tx;
    if (isBatch(expected)) {
      if (!tx || tx.TransactionType !== "Batch" || !sw.sameBatch(tx, expected)) continue;
      const v = await verifyBatch(item.hash || tx.hash, expected, row);
      if (v.state === "success" || v.state === "failed") return { ...v, hash: item.hash || tx.hash };
      continue;
    }
    if (!tx || tx.TransactionType !== expected.TransactionType) continue;
    const v = sw.evaluateSwap({ ...item, tx_json: tx }, expected, { direction: row.direction, token: row.token, pair: row.pair });
    if (v.state === "success" || v.state === "killed" || v.state === "failed") return { ...v, state: v.state === "killed" ? "failed" : v.state, hash: item.hash || tx.hash };
  }
  return { state: "pending" };
}

/** Final answer for a swap, kept in Redis and in the swap log. On success it records what really moved. */
async function finish(row, status, extra = {}) {
  let next = { ...row, status, ...extra, finished_at: Date.now() };
  if (status === "success") {
    try {
      const v = await verifySwap(next.tx_hash, next.expected, next);
      if (v.state === "success") next = { ...next, in_units: v.in_units.toString(), out_units: v.out_units.toString(), fee_hash: v.fee_hash || null, ...(v.xrp_kept_units > 0n ? { xrp_kept: sw.fromUnits(v.xrp_kept_units) } : {}) };
    } catch (err) {
      logger.warn({ err: err?.message, swap_id: row.uid }, "[SWAP] amounts not read, the log keeps the quote");
    }
    if (next.out_units && BigInt(next.out_units) < BigInt(row.min_out_units)) {
      logger.error({ swap_id: row.uid, out: next.out_units, min: row.min_out_units }, "[SWAP] got less than the approved minimum");
    }
  }
  if (status === "failed" && sw.KILLED_CODES.has(next.code)) next.message = KILLED_MESSAGE;
  if (status === "failed" && next.code === "BATCH_NOT_APPLIED") next.message = NOT_APPLIED_MESSAGE;
  await setJson(swapKey(row.uid), next, REQUEST_TTL_SEC);
  const killed = status === "failed" && (sw.KILLED_CODES.has(next.code) || next.code === "BATCH_NOT_APPLIED");
  const logStatus = killed ? "KILLED" : { success: "VALIDATED", failed: "FAILED", rejected: "REJECTED", expired: "EXPIRED" }[status];
  await swaps.logSwapUpdate(row.uid, {
    status: logStatus, txHash: next.tx_hash, ledgerIndex: next.ledger_index, errorCode: next.code,
    inUnits: next.in_units !== undefined ? BigInt(next.in_units) : undefined, outUnits: next.out_units !== undefined ? BigInt(next.out_units) : undefined,
    // With a fee: paid in the same Batch as the swap, or not at all.
    ...(row.fee_xrp ? { feeStatus: status === "success" ? (next.fee_hash ? "PAID" : "FEE_UNCONFIRMED") : "NOT_CHARGED", feeTxHash: next.fee_hash || undefined } : {})
  });
  return next;
}

const advance = (row) => advanceRequest(row, {
  save: (r) => setJson(swapKey(r.uid), r, REQUEST_TTL_SEC),
  finish,
  verify: (hash, expected) => verifySwap(hash, expected, row),
  find: (expected, startLedger) => findSwap(expected, startLedger, row),
  mismatch: "The signed transaction is not the swap you approved."
});

/** What is given and got, by name: XRP and the token (RLUSD in My Account, any token from a pool card). */
const names = (row) => {
  if (row.pair) return [sw.tokenName(row.pair.give), sw.tokenName(row.pair.get)];
  const name = row.token_name || sw.tokenName(row.token);
  return row.direction === "XRP_RLUSD" || row.direction === "XRP_TOKEN" ? ["XRP", name] : [name, "XRP"];
};

function statusBody(row, network) {
  const [inName, outName] = names(row);
  const messages = {
    pending: row.late ? XAMAN_LATE : row.provider === "XAMAN" ? (row.opened ? "Opened in Xaman, waiting for your signature…" : "Scan the QR code with Xaman or open the request on your phone.") : "Confirm the swap in your wallet app…",
    submitted: "Signed. Waiting for the ledger to validate it…",
    success: `Swapped. Validated in ledger ${row.ledger_index ?? ""}.${row.xrp_kept ? ` ${row.xrp_kept} XRP from the first step stayed in your wallet.` : ""}`,
    failed: row.message || `The swap failed on the ledger (${row.code || "unknown"}). Nothing was swapped.`,
    rejected: row.message || "You declined the request in your wallet. Nothing was swapped.",
    expired: row.message || (row.code === "PAYLOAD_EXPIRED" ? "The request timed out after 60 seconds. Nothing was swapped. Please start again." : "The request expired before it was signed. Nothing was swapped.")
  };
  return {
    ok: true,
    swap_id: row.uid,
    provider: row.provider,
    status: row.status,
    final: isFinal(row.status),
    late: !!row.late,
    message: messages[row.status] || "",
    killed: sw.KILLED_CODES.has(row.code) || row.code === "BATCH_NOT_APPLIED",
    gave: row.in_units ? { amount: sw.fromUnits(row.in_units), currency: inName } : null,
    got: row.out_units ? { amount: sw.fromUnits(row.out_units), currency: outName } : null,
    tx_hash: row.tx_hash || null,
    ledger_index: row.ledger_index ?? null,
    explorer_url: explorerTxUrl(network, row.tx_hash),
    code: row.code || null,
    fee: row.fee_xrp ? { xrp: row.fee_xrp, status: row.status === "success" ? (row.fee_hash ? "PAID" : "UNCONFIRMED") : isFinal(row.status) ? "NOT_CHARGED" : "PENDING", tx_hash: row.fee_hash || null } : null
  };
}

/**
 * The pair of a request: RLUSD (My Account) or, with `pool`, the token of that XRP pool, read from the node.
 * Returns { settings, pool, price } with settings.token set to the pair's token.
 */
async function pairFor(body, settings) {
  if (!body?.pool) return { settings, pool: null, price: await swaps.marketPrice() };
  swaps.poolNetworkCheck(settings.network);
  const p = await swaps.poolToken(String(body.pool));
  return { settings: { ...settings, token: p.token }, pool: p.account, price: p.price };
}

/** Token/token pools below the least size get no swap: every swap would move their price too much. */
function pairUsable(pool, settings) {
  if (pool.tvl_xrp === null) return { code: "NO_XRP_PRICE", error: "Neither token of this pool has an XRP pool, so its size and the fee can't be worked out. Swaps are not offered here." };
  if (pool.tvl_xrp < settings.pair_min_tvl_xrp) return { code: "POOL_THIN", error: `This pool holds about ${Math.round(pool.tvl_xrp)} XRP in value. Swaps inside token/token pools start at ${settings.pair_min_tvl_xrp} XRP.` };
  return null;
}

/** Token -> token inside a token/token pool: the pool, both tokens and the user's lines from the node, then the quote. */
async function quotePair(owner, body, settings) {
  swaps.poolNetworkCheck(settings.network);
  const pool = await swaps.poolPair(String(body.pool));
  const thin = pairUsable(pool, settings);
  if (thin) return { status: 409, body: { ok: false, ...thin } };
  const { give, get } = swaps.pairSides(pool, body?.give?.currency, body?.give?.issuer);
  const parsed = sw.parseSwapRequest(body, { pair: true });
  if (parsed.error) return { status: 400, body: { ok: false, error: parsed.error, code: "INVALID_SWAP", field: parsed.field } };
  const acct = await swaps.readPairAccount(owner.wallet_address, give.token, get.token);
  const pre = sw.evaluatePairCheck({ amountUnits: parsed.amount_units, ...acct });
  if (pre.errors.length) return { status: 409, body: { ok: false, error: pre.errors[0].message, code: pre.errors[0].code, field: pre.errors[0].field, errors: pre.errors } };
  const pair = { give: give.token, get: get.token };
  const q = await sw.quoteSwap({ request, account: owner.wallet_address, direction: parsed.direction, amountUnits: parsed.amount_units, limitBps: parsed.limit_bps, pair,
    fee: feeFor(settings, owner.wallet_address), marketPrice: give.reserve > 0 ? get.reserve / give.reserve : null, giveXrpPerToken: give.xrp_per_token });
  if (q.error) return { status: q.code === "SIMULATE_UNSUPPORTED" || q.code === "NETWORK_BUSY" ? 503 : 409, body: { ok: false, error: q.error, code: q.code } };
  // token: what the swap log keeps as the swap's token (the one given); new_line: the bought token's trust line is set in the same Batch.
  Object.assign(q, { pool: pool.account, pair, token: give.token, token_name: sw.tokenName(get.token), new_line: !acct.get.line });
  if (swaps.xrpValueDrops(q) > settings.max_xrp_drops) {
    return { status: 400, body: { ok: false, error: `amount is above the limit of ${sw.fromUnits(settings.max_xrp_drops)} XRP per swap (in XRP value)`, code: "INVALID_SWAP", field: "amount" } };
  }
  const check = sw.evaluatePairCheck({ amountUnits: parsed.amount_units, ...acct, feeDrops: q.fee_drops, impactBps: q.impact_bps, impactConfirmed: body?.impact_confirmed === true });
  return { quote: q, check, account: acct };
}

/**
 * Route swap (Sprint 13): any token for any other token, without a pool that holds both. Two quotes side by side:
 * the node's path finding (a Payment to the user's own account through the paths it found) and one fill-or-kill offer
 * (the ledger bridges it through XRP by itself). The card gets whichever delivers more; on a tie the offer.
 */
async function quoteRouted(owner, body, settings) {
  const give = sw.parseToken(body?.give);
  const get = sw.parseToken(body?.get);
  if (!give) return { status: 400, body: { ok: false, error: "Choose the token you pay.", code: "INVALID_TOKEN", field: "give" } };
  if (!get) return { status: 400, body: { ok: false, error: "Choose the token you get.", code: "INVALID_TOKEN", field: "get" } };
  if (give.currency === get.currency && give.issuer === get.issuer) return { status: 400, body: { ok: false, error: "Pay and get are the same token.", code: "SAME_TOKEN", field: "get" } };
  swaps.poolNetworkCheck(settings.network); // the universe's tokens are mainnet tokens
  const parsed = sw.parseSwapRequest(body, { pair: true });
  if (parsed.error) return { status: 400, body: { ok: false, error: parsed.error, code: "INVALID_SWAP", field: parsed.field } };
  const wallet = owner.wallet_address;
  const acct = await swaps.readPairAccount(wallet, give, get);
  const pre = sw.evaluatePairCheck({ amountUnits: parsed.amount_units, ...acct });
  if (pre.errors.length) return { status: 409, body: { ok: false, error: pre.errors[0].message, code: pre.errors[0].code, field: pre.errors[0].field, errors: pre.errors } };
  const [gx, tx] = await Promise.all([swaps.xrpPerToken(give), swaps.xrpPerToken(get)]);
  if (!gx && !tx) return { status: 409, body: { ok: false, error: "Neither token has an XRP pool, so the value of this swap can't be worked out. Route swaps need at least one of them.", code: "NO_XRP_PRICE" } };
  const pair = { give, get };
  const [offer, route] = await Promise.all([
    sw.quoteSwap({ request, account: wallet, direction: sw.PAIR_DIRECTION, amountUnits: parsed.amount_units, limitBps: parsed.limit_bps, pair }),
    sw.quoteRoute({ request, account: wallet, receiver: acct.get.line ? wallet : get.issuer, amountUnits: parsed.amount_units, pair })
  ]);
  const offerOut = offer.error ? 0n : offer.expected_out_units;
  const routeOut = route.error ? 0n : route.expected_out_units;
  // No route through paths and one offer can't fill with the price limit: two offers through XRP in one Batch (RS-117).
  const steps = routeOut <= 0n && (offer.error || offer.fills === false) && !["SIMULATE_UNSUPPORTED", "NETWORK_BUSY"].includes(offer.code)
    ? await sw.quoteSteps({ request, account: wallet, amountUnits: parsed.amount_units, limitBps: parsed.limit_bps, pair })
    : null;
  const stepsOut = steps && !steps.error ? steps.expected_out_units : 0n;
  if (offerOut <= 0n && routeOut <= 0n && stepsOut <= 0n) {
    const why = [offer, route].find((x) => x.code && !["NO_LIQUIDITY", "NO_ROUTE"].includes(x.code)) || route;
    return { status: ["SIMULATE_UNSUPPORTED", "ROUTE_UNSUPPORTED", "NETWORK_BUSY"].includes(why.code) ? 503 : 409, body: { ok: false, error: why.error, code: why.code } };
  }
  // The path payment checks only the total it delivers; an offer that can't fill at the limit is never chosen over it.
  const usePaths = routeOut > offerOut || (routeOut > 0n && offer.fills === false);
  const useSteps = !usePaths && stepsOut > 0n;
  const expected = usePaths ? routeOut : useSteps ? stepsOut : offerOut;
  // XRP values: the given token's own XRP price, else through the bought token's price and this quote.
  const giveXrpPerToken = gx ?? (tx * Number(expected)) / Number(parsed.amount_units);
  const q = sw.pairQuote({ amountUnits: parsed.amount_units, expected, limitBps: parsed.limit_bps, fee: feeFor(settings, wallet), marketPrice: gx && tx ? gx / tx : null, giveXrpPerToken });
  const venues = usePaths ? route.venues : useSteps ? steps.venues : offer.traded?.venues || [];
  Object.assign(q, {
    pool: null, pair, token: give, token_name: sw.tokenName(get), new_line: !acct.get.line,
    via: usePaths ? "PATHS" : useSteps ? "STEPS" : "OFFER",
    fills: usePaths ? null : useSteps ? true : offer.fills, need_bps: usePaths || useSteps ? null : offer.need_bps,
    // text: the stored quote keeps only top-level BigInts
    route: usePaths
      ? { paths: route.paths, out_units: q.expected_out_units.toString(), hops: route.hops, venues }
      : useSteps
        ? { hops: [sw.tokenName(give), "XRP", sw.tokenName(get)], venues, xrp_units: steps.xrp_units.toString(), xrp_expected_units: steps.xrp_expected_units.toString() }
        : { hops: offer.traded?.xrp ? [sw.tokenName(give), "XRP", sw.tokenName(get)] : [sw.tokenName(give), sw.tokenName(get)], venues }
  });
  if (q.net_min_units <= 0n) return { status: 409, body: { ok: false, error: "The amount is too small for a swap.", code: "TOO_SMALL" } };
  if (swaps.xrpValueDrops(q) > settings.max_xrp_drops) {
    return { status: 400, body: { ok: false, error: `amount is above the limit of ${sw.fromUnits(settings.max_xrp_drops)} XRP per swap (in XRP value)`, code: "INVALID_SWAP", field: "amount" } };
  }
  const check = sw.evaluatePairCheck({ amountUnits: parsed.amount_units, ...acct, feeDrops: q.fee_drops, impactBps: q.impact_bps, impactConfirmed: body?.impact_confirmed === true });
  return { quote: q, check, account: acct };
}

/** The account checked again right before signing: { errors, line } (line: the bought token's trust line exists). */
async function recheck(wallet, q, settings, impactConfirmed) {
  if (sw.isPair(q.direction)) {
    const acct = await swaps.readPairAccount(wallet, q.pair.give, q.pair.get);
    const check = sw.evaluatePairCheck({ amountUnits: q.amount_units, ...acct, feeDrops: q.fee_drops, impactBps: q.impact_bps, impactConfirmed });
    return { errors: check.errors, line: !!acct.get.line };
  }
  const token = tokenOf(q, settings);
  const acct = await swaps.readSwapAccount(wallet, token);
  const check = sw.evaluateSwapCheck({ direction: q.direction, amountUnits: q.amount_units, ...acct, impactBps: q.impact_bps, impactConfirmed, token });
  return { errors: check.errors, line: !!acct.line };
}

/** Quote + checks for this owner. Returns { quote, check, account } or { status, body } to answer with. */
async function quoteFor(owner, body, baseSettings) {
  if (body?.pool && body?.direction === sw.PAIR_DIRECTION) return quotePair(owner, body, baseSettings);
  if (body?.route === true && body?.direction === sw.PAIR_DIRECTION) return quoteRouted(owner, body, baseSettings);
  const { settings, pool, price } = await pairFor(body, baseSettings);
  const parsed = sw.parseSwapRequest(body, { maxXrpDrops: settings.max_xrp_drops, pool: !!pool });
  if (parsed.error) return { status: 400, body: { ok: false, error: parsed.error, code: "INVALID_SWAP", field: parsed.field } };
  const token = settings.token;
  const acct = await swaps.readSwapAccount(owner.wallet_address, token);
  const pre = sw.evaluateSwapCheck({ direction: parsed.direction, amountUnits: parsed.amount_units, ...acct, token });
  if (pre.errors.length) return { status: 409, body: { ok: false, error: pre.errors[0].message, code: pre.errors[0].code, field: pre.errors[0].field, errors: pre.errors } };
  const q = await sw.quoteSwap({ request, account: owner.wallet_address, direction: parsed.direction, amountUnits: parsed.amount_units, limitBps: parsed.limit_bps, token, fee: feeFor(settings, owner.wallet_address), marketPrice: price });
  if (!q.error && pool) Object.assign(q, { pool, token, token_name: sw.tokenName(token), new_line: !acct.line && parsed.direction === "XRP_TOKEN" });
  if (q.error) return { status: q.code === "SIMULATE_UNSUPPORTED" || q.code === "NETWORK_BUSY" ? 503 : 409, body: { ok: false, error: q.error, code: q.code } };
  if ((parsed.direction === "RLUSD_XRP" || parsed.direction === "TOKEN_XRP") && swaps.xrpValueDrops(q) > settings.max_xrp_drops) {
    return { status: 400, body: { ok: false, error: `amount is above the limit of ${sw.fromUnits(settings.max_xrp_drops)} XRP per swap`, code: "INVALID_SWAP", field: "amount" } };
  }
  if (q.net_min_units <= 0n) return { status: 409, body: { ok: false, error: "The amount is too small: after the platform fee nothing would be left.", code: "TOO_SMALL" } };
  const check = sw.evaluateSwapCheck({ direction: parsed.direction, amountUnits: parsed.amount_units, ...acct, impactBps: q.impact_bps, impactConfirmed: body?.impact_confirmed === true, token });
  return { quote: q, check, account: acct };
}

/** The token a quote trades: its pool's token, or RLUSD from the settings. */
const tokenOf = (q, settings) => q.token || settings.token;

/**
 * The approved transaction for a quote, with the ledger window. Buying a token without a trust line: the trust line
 * goes into the same Batch as the swap (all or nothing), so the wallet signs once.
 */
async function approvedTx(owner, q, settings, { line = true } = {}) {
  const startLedger = await pay.validatedLedgerIndex();
  if (!startLedger) throw new Error("no validated ledger");
  const token = tokenOf(q, settings);
  // A route swap through paths: a Payment to the account itself; the paths come from our own quote only.
  const route = q.via === "PATHS" ? { paths: q.route.paths, out_units: BigInt(q.route.out_units) } : null;
  // Two steps (RS-117): both offers from the stored quote, always in a Batch (all or nothing).
  const [swap, swap2 = null] = q.via === "STEPS"
    ? sw.stepsTx({ account: owner.wallet_address, pair: q.pair, inUnits: q.in_units, xrpUnits: BigInt(q.route.xrp_units), minOut: q.min_out_units })
    : [sw.swapTx({ account: owner.wallet_address, direction: q.direction, inUnits: q.in_units, minOut: q.min_out_units, token, pair: q.pair || null, route })];
  const bought = sw.isPair(q.direction) ? q.pair.get : q.pool && q.direction === "XRP_TOKEN" ? token : null;
  const trust = bought && !line ? sw.trustTx({ account: owner.wallet_address, token: bought }) : null;
  if (q.fee_drops <= 0n && !trust && !swap2) return { tx: { ...swap, LastLedgerSequence: startLedger + LEDGER_WINDOW }, startLedger };
  const f = feeFor(settings, owner.wallet_address);
  const fee = q.fee_drops > 0n ? sw.feeTx({ account: owner.wallet_address, feeAccount: f.account, feeTag: f.tag, feeDrops: q.fee_drops }) : null;
  const batch = sw.batchTx({ swap, swap2, fee, trust });
  return { tx: { ...batch, LastLedgerSequence: startLedger + LEDGER_WINDOW }, startLedger };
}

/** The server fills in sequences and network fee (a Batch's inner sequences must be fixed before signing) and checks the result. */
async function preparedTx(tx) {
  const prepared = await autofill(tx);
  const expected = isBatch(tx)
    ? { ...tx, Sequence: prepared.Sequence, LastLedgerSequence: prepared.LastLedgerSequence, RawTransactions: tx.RawTransactions.map((r, i) => ({ RawTransaction: { ...r.RawTransaction, Sequence: prepared.RawTransactions[i]?.RawTransaction?.Sequence } })) }
    : { ...tx, Sequence: prepared.Sequence, LastLedgerSequence: prepared.LastLedgerSequence };
  const ok = (isBatch(tx) ? sw.batchInScope(prepared, expected) : sw.swapInScope(prepared, expected)) && !!prepared.LastLedgerSequence;
  return ok ? prepared : null;
}

/** The quote was made with other fee settings than the ones in force now. */
const feeChanged = (q, settings, wallet) => {
  const fee = feeFor(settings, wallet);
  // Token -> token: a tiny amount can round to no fee at all, so only the rate counts.
  if (sw.isPair(q.direction)) return Number(q.fee_bps || 0) !== fee.bps;
  return (q.fee_drops > 0n) !== (fee.bps > 0) || (q.fee_drops > 0n && Number(q.fee_bps ?? fee.bps) !== fee.bps);
};

/** Take a fresh quote and check the account again. Returns { q, settings } or answers and returns null. */
async function claimQuote(req, res) {
  const owner = req.owner;
  const settings = await swaps.swapSettings();
  const q = await swaps.takeQuote(owner, req.body?.quote_id);
  if (!q) { res.status(409).json({ ok: false, error: "This price is no longer valid. Please get a new one.", code: "QUOTE_EXPIRED" }); return null; }
  if (feeChanged(q, settings, owner.wallet_address)) { res.status(409).json({ ok: false, error: "The platform fee changed. Please get a new price.", code: "QUOTE_EXPIRED" }); return null; }
  if (q.fills === false) { const e = sw.limitError(q); res.status(409).json({ ok: false, error: e.message, code: e.code, field: e.field, errors: [e] }); return null; }
  const blocked = await swaps.swapGate(owner, settings);
  if (blocked) { blockedAnswer(res, blocked); return null; }
  const check = await recheck(owner.wallet_address, q, settings, req.body?.impact_confirmed === true);
  if (check.errors.length) { res.status(409).json({ ok: false, error: check.errors[0].message, code: check.errors[0].code, field: check.errors[0].field, errors: check.errors }); return null; }
  return { q, settings, line: check.line };
}

const rowFor = (owner, provider, q, tx, startLedger, settings) => ({
  fee_xrp: q.fee_drops > 0n ? sw.fromUnits(q.fee_drops) : null,
  uid: randomHex(16),
  user_id: owner.user_account_id,
  wallet: owner.wallet_address,
  provider,
  status: "pending",
  direction: q.direction,
  token: tokenOf(q, settings),
  token_name: q.token_name || null,
  pool: q.pool || null,
  pair: q.pair || null,
  via: q.via || null,
  min_out_units: q.min_out_units.toString(),
  expected: tx,
  start_ledger: startLedger,
  created_at: Date.now()
});

/**
 * Prepare the approved swap for the passkey wallet and ask for the passkey. Checks the account again, then answers the
 * request itself.
 */
async function passkeyIntent(req, res, signer, q, settings, { impactConfirmed = req.body?.impact_confirmed === true } = {}) {
  if (feeChanged(q, settings, signer.wallet)) return res.status(409).json({ ok: false, error: "The platform fee changed. Please get a new price.", code: "QUOTE_EXPIRED" });
  let prepared;
  try {
    const check = await recheck(signer.wallet, q, settings, impactConfirmed);
    if (check.errors.length) return res.status(409).json({ ok: false, error: check.errors[0].message, code: check.errors[0].code, errors: check.errors });
    const { tx } = await approvedTx(req.owner, q, settings, { line: check.line });
    prepared = await preparedTx(tx);
  } catch (err) {
    if (err?.code === "SWAP_TOKEN_MISSING") return xrplDown(res, err, "passkey start");
    return prepareFailed(res, err);
  }
  if (!prepared) {
    return res.status(400).json({ ok: false, error: "unsupported webauthn signing scope", code: "TX_SCOPE_BLOCKED" });
  }
  const intent = await startIntent(signer, { prepared, scope: "SWAP", preferred: req.body?.credential_id, details: { direction: q.direction } });
  // The swap row (what the ledger answer is checked against) and the link from the passkey intent to it.
  const row = rowFor(req.owner, "WEBAUTHN", q, prepared, null, settings);
  await setJson(swapKey(row.uid), row, REQUEST_TTL_SEC);
  await setJson(intentKey(intent.intent_uid), row.uid, REQUEST_TTL_SEC);
  await swaps.logSwapStart({ swapUid: row.uid, userId: signer.uid, wallet: signer.wallet, provider: "PASSKEY", quote: q });
  return res.json({ ...intent, swap_id: row.uid, finish_path: "/swap/passkey/finish" });
}

/** The Swap tab of a token/token pool: both tokens, the user's balances, the pool's size and calm sizes. */
async function pairInfo(owner, account, settings) {
  const pool = await swaps.poolPair(account);
  const acct = await swaps.readPairAccount(owner.wallet_address, pool.tokens[0].token, pool.tokens[1].token);
  const lines = [acct.give, acct.get];
  const thin = pairUsable(pool, settings);
  return {
    pool: pool.account,
    pair: true,
    tokens: pool.tokens.map((t, i) => ({
      currency: t.token.currency,
      issuer: t.token.issuer,
      name: sw.tokenName(t.token),
      reserve: Number(t.reserve.toPrecision(10)),
      xrp_per_token: t.xrp_per_token ? Number(t.xrp_per_token.toPrecision(8)) : null,
      // about 1 % price move: the hive's "calm" size for one swap
      calm: sw.fromUnits(t.calm_units),
      balance: sw.fromUnits(lines[i].line && lines[i].line.balance_units > 0n ? lines[i].line.balance_units : 0n),
      trustline: !!lines[i].line,
      frozen: !!lines[i].line?.frozen || (lines[i].issuerFlags & 0x00400000) !== 0
    })),
    tvl_xrp: pool.tvl_xrp === null ? null : Math.round(pool.tvl_xrp),
    min_tvl_xrp: settings.pair_min_tvl_xrp,
    usable: !thin,
    unusable_reason: thin?.error || null,
    trading_fee_bps: pool.trading_fee_bps,
    activated: acct.summary.activated,
    xrp_available: sw.fromUnits(BigInt(acct.summary.available_drops || 0) > 0n ? BigInt(acct.summary.available_drops) : 0n)
  };
}

/** A token from the query string, "currency:issuer" (the route card's two tokens). */
const queryToken = (v) => { const [currency, issuer] = String(v || "").split(":"); return sw.parseToken({ currency, issuer }); };

/** The route card: both tokens with the user's balances and XRP prices, in the order asked (give, get). */
async function routeInfo(owner, give, get) {
  const acct = await swaps.readPairAccount(owner.wallet_address, give, get);
  const [gx, tx] = await Promise.all([swaps.xrpPerToken(give), swaps.xrpPerToken(get)]);
  const side = (s, x) => ({
    currency: s.token.currency,
    issuer: s.token.issuer,
    name: sw.tokenName(s.token),
    xrp_per_token: x ? Number(x.toPrecision(8)) : null,
    calm: "0",
    balance: sw.fromUnits(s.line && s.line.balance_units > 0n ? s.line.balance_units : 0n),
    trustline: !!s.line,
    frozen: !!s.line?.frozen || (s.issuerFlags & 0x00400000) !== 0
  });
  return {
    pair: true,
    route: true,
    tokens: [side(acct.give, gx), side(acct.get, tx)],
    usable: !!(gx || tx),
    unusable_reason: gx || tx ? null : "Neither token has an XRP pool, so the value of a swap can't be worked out.",
    activated: acct.summary.activated,
    xrp_available: sw.fromUnits(BigInt(acct.summary.available_drops || 0) > 0n ? BigInt(acct.summary.available_drops) : 0n)
  };
}

export function swapRouter() {
  const r = Router();

  // What the Swap card needs: on or off and why, the choices, the fee, both balances.
  r.get("/swap/info", requireSession, rateLimit("swap:info", 60, 60), async (req, res) => {
    const owner = req.owner;
    const settings = await swaps.swapSettings();
    const maintenance = !owner.access?.isAdmin && (await getSetting("app.maintenance_mode"));
    const m = await signMethod(owner);
    const base = {
      ok: true,
      enabled: !settings.problem && !maintenance && !!m.method,
      method: m.method,
      reason: settings.problem?.error || (maintenance ? "Maintenance in progress: swapping is paused." : m.reason || null),
      code: settings.problem?.code || (maintenance ? "MAINTENANCE" : m.code || null),
      slippage_bps: { min: 0, max: sw.MAX_LIMIT_BPS, step: sw.LIMIT_STEP_BPS, default: sw.DEFAULT_LIMIT_BPS },
      max_xrp: sw.fromUnits(settings.max_xrp_drops),
      platform_fee_bps: feeFor(settings, owner.wallet_address).bps,
      quote_ttl_sec: sw.QUOTE_TTL_MS / 1000
    };
    if (owner.access?.isAdmin && settings.problem?.admin) base.admin_reason = settings.problem.admin;
    if (req.query.route === "1") {
      // The route card (any token for any other token): both tokens as asked.
      const [give, get] = [queryToken(req.query.give), queryToken(req.query.get)];
      if (!give || !get || (give.currency === get.currency && give.issuer === get.issuer)) return res.status(400).json({ ok: false, error: "Choose two different tokens.", code: "INVALID_TOKEN" });
      try {
        swaps.poolNetworkCheck(settings.network);
        return res.json({ ...base, ...(await routeInfo(owner, give, get)) });
      } catch (err) {
        return xrplDown(res, err, "route info");
      }
    }
    if (req.query.pool) {
      // A pool card in the AMM universe: the same answer for that pool's token.
      try {
        swaps.poolNetworkCheck(settings.network);
        if (req.query.pair === "1") return res.json({ ...base, ...(await pairInfo(owner, String(req.query.pool), settings)) });
        const p = await swaps.poolToken(String(req.query.pool));
        const acct = await swaps.readSwapAccount(owner.wallet_address, p.token);
        const xrpMax = BigInt(acct.summary.available_drops || 0) - (acct.line ? 0n : acct.reserveInc);
        return res.json({
          ...base,
          pool: p.account,
          token: { currency: p.token.currency, issuer: p.token.issuer, name: sw.tokenName(p.token) },
          price_token_per_xrp: p.price,
          trading_fee_bps: p.trading_fee_bps,
          activated: acct.summary.activated,
          xrp_available: sw.fromUnits(xrpMax > 0n ? xrpMax : 0n),
          token_balance: sw.fromUnits(acct.line && acct.line.balance_units > 0n ? acct.line.balance_units : 0n),
          token_trustline: !!acct.line,
          token_frozen: !!acct.line?.frozen || (acct.issuerFlags & 0x00400000) !== 0
        });
      } catch (err) {
        return xrplDown(res, err, "info");
      }
    }
    if (!settings.token) return res.json(base);
    try {
      const acct = await swaps.readSwapAccount(owner.wallet_address, settings.token);
      const newLine = acct.line ? 0n : acct.reserveInc;
      const xrpMax = BigInt(acct.summary.available_drops || 0) - newLine;
      return res.json({
        ...base,
        activated: acct.summary.activated,
        xrp_available: sw.fromUnits(xrpMax > 0n ? xrpMax : 0n),
        rlusd_balance: sw.fromUnits(acct.line && acct.line.balance_units > 0n ? acct.line.balance_units : 0n),
        rlusd_trustline: !!acct.line,
        rlusd_frozen: !!acct.line?.frozen
      });
    } catch (err) {
      return xrplDown(res, err, "info");
    }
  });

  // Market view next to the card: order book and AMM pool of this network, price history (mainnet price, from the hub).
  r.get("/swap/market", requireSession, rateLimit("swap:market", 60, 60), async (req, res) => {
    const settings = await swaps.swapSettings();
    if (!settings.token) return res.json({ ok: true, network: settings.network, asks: [], bids: [], pool: null });
    try {
      return res.json({ ok: true, network: settings.network, ...(await swaps.readMarket(settings.token, settings.network, String(req.query.group || "auto"))) });
    } catch (err) {
      return xrplDown(res, err, "market");
    }
  });

  r.get("/swap/chart", requireSession, rateLimit("swap:chart", 60, 60), async (req, res) => {
    const interval = String(req.query.interval || "15m");
    if (!CANDLE_INTERVALS.includes(interval)) return res.status(400).json({ ok: false, error: `interval must be one of ${CANDLE_INTERVALS.join(", ")}`, code: "INVALID_INTERVAL" });
    const { list, reason } = await getCandles(interval);
    return res.json({ ok: true, interval, pair: "XRP/RLUSD", network: "mainnet", candles: list, reason: reason || null });
  });

  r.post("/swap/quote", requireSession, rateLimit("swap:quote", 30, 60), async (req, res) => {
    const owner = req.owner;
    const settings = await swaps.swapSettings();
    if (settings.problem) return res.status(403).json({ ok: false, error: settings.problem.error, code: settings.problem.code });
    let out;
    try {
      out = await quoteFor(owner, req.body, settings);
    } catch (err) {
      return xrplDown(res, err, "quote");
    }
    if (out.status) return res.status(out.status).json(out.body);
    if (out.quote.fills === false) out.check.errors.push(sw.limitError(out.quote, out.quote.via === "OFFER" ? [sw.tokenName(out.quote.pair.give), sw.tokenName(out.quote.pair.get)] : null));
    const quoteId = await swaps.storeQuote(owner, out.quote);
    return res.json({
      ok: true,
      quote_id: quoteId,
      valid_for_sec: sw.QUOTE_TTL_MS / 1000,
      quote: sw.publicQuote(out.quote),
      trust_line: !!out.quote.new_line, // buying a token without a trust line: it is set in the same transaction
      can_swap: out.check.errors.length === 0,
      errors: out.check.errors,
      warnings: out.check.warnings,
      memo: out.quote.new_line ? "Set trust line with XRPL TOOLS by xrpl.army · Swapped with XRPL TOOLS by xrpl.army" : "Swapped with XRPL TOOLS by xrpl.army"
    });
  });

  r.post("/swap/start", requireSession, async (req, res) => {
    const owner = req.owner;
    const m = await signMethod(owner);
    if (m.method === "WEBAUTHN") return res.status(409).json({ ok: false, error: "passkey wallets sign in this browser", code: "USE_PASSKEY_SIGNER" });
    if (!m.method) return res.status(409).json({ ok: false, error: m.reason, code: m.code || "SWAP_UNAVAILABLE" });
    let claimed;
    let built;
    try {
      claimed = await claimQuote(req, res);
      if (!claimed) return undefined;
      built = await approvedTx(owner, claimed.q, claimed.settings, { line: claimed.line });
      // A Batch (swap + platform fee) goes to the wallet fully prepared: its inner sequences are part of what is signed.
      if (isBatch(built.tx)) {
        built.tx = await preparedTx(built.tx);
        if (!built.tx) return res.status(400).json({ ok: false, error: "unsupported signing scope", code: "TX_SCOPE_BLOCKED" });
      }
    } catch (err) {
      return xrplDown(res, err, "start");
    }
    const { q, settings } = claimed;
    const row = rowFor(owner, m.method, q, built.tx, built.startLedger, settings);
    const [inName, outName] = names(row);
    const summary = { give: `${sw.fromUnits(q.amount_units)} ${inName}`, get_at_least: `${sw.fromUnits(q.min_out_units)} ${outName}`, network: settings.network };
    if (q.fee_drops > 0n) summary.platform_fee = `${sw.fromUnits(q.fee_drops)} XRP, in the same transaction`;
    if (sw.batchParts(built.tx)?.trust) summary.trust_line = `${outName}, set in the same transaction`;
    if (q.via === "STEPS") summary.steps = `${inName} → XRP → ${outName}, two swaps in the same transaction`;

    if (m.method === "XAMAN") {
      let out;
      try {
        out = await xaman.createTransaction(built.tx, {
          instruction: `Swap ${summary.give} to ${outName} (at least ${summary.get_at_least})${summary.steps ? ` in two steps through XRP` : ""}${summary.trust_line ? `, with a new ${outName} trust line` : ""}${q.fee_drops > 0n ? `, platform fee ${sw.fromUnits(q.fee_drops)} XRP (only if the swap goes through)` : ""} on ${await getSetting("app.name")}`,
          returnUrl: `${getEnv().publicUrl}/wallet`
        });
      } catch (err) {
        logger.error({ err: err.message }, "[SWAP] xaman payload create failed");
        return res.status(502).json({ ok: false, error: "Xaman request could not be created", code: "XAMAN_START_FAILED" });
      }
      if (!out) return res.status(503).json({ ok: false, error: "Xaman unavailable", code: "XAMAN_UNAVAILABLE" });
      await setJson(swapKey(row.uid), { ...row, xaman_uuid: out.uuid }, REQUEST_TTL_SEC);
      await swaps.logSwapStart({ swapUid: row.uid, userId: owner.user_account_id, wallet: owner.wallet_address, provider: "XAMAN", quote: q });
      return res.json({ ok: true, swap_id: row.uid, provider: "XAMAN", qr: out.qr, open_url: out.open_url, swap: summary });
    }

    await swaps.logSwapStart({ swapUid: row.uid, userId: owner.user_account_id, wallet: owner.wallet_address, provider: "WALLETCONNECT", quote: q });
    await askWalletConnect({ owner, tx: built.tx, row, load: () => getJson(swapKey(row.uid)), save: (x) => setJson(swapKey(row.uid), x, REQUEST_TTL_SEC) });
    return res.json({ ok: true, swap_id: row.uid, provider: "WALLETCONNECT", swap: summary });
  });

  r.get("/swap/status/:uid", requireSession, rateLimit("swap:poll", 240, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    if (!/^[0-9a-f]{32}$/.test(uid)) return res.status(400).json({ ok: false, error: "swap id required", code: "INVALID_PAYLOAD" });
    let row = await getJson(swapKey(uid));
    if (!row || row.wallet !== req.owner.wallet_address || Number(row.user_id) !== Number(req.owner.user_account_id)) {
      return res.status(404).json({ ok: false, error: "swap request not found", code: "SWAP_NOT_FOUND" });
    }
    try {
      row = await advance(row);
    } catch (err) {
      logger.warn({ err: err?.message, swap_id: uid }, "[SWAP] status check failed, will retry");
    }
    return res.json(statusBody(row, await getSetting("xrpl.network")));
  });

  r.post("/swap/cancel/:uid", requireSession, rateLimit("swap:cancel", 20, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    const row = /^[0-9a-f]{32}$/.test(uid) ? await getJson(swapKey(uid)) : null;
    if (!row || row.wallet !== req.owner.wallet_address || Number(row.user_id) !== Number(req.owner.user_account_id)) return res.status(404).json({ ok: false, error: "swap request not found", code: "SWAP_NOT_FOUND" });
    if (row.status !== "pending") return res.status(409).json({ ok: false, error: "already signed, it can no longer be canceled", code: "SWAP_NOT_PENDING" });
    const canceled = row.provider === "XAMAN" ? await xaman.cancelPayload(row.xaman_uuid) : false;
    if (canceled) await finish(row, "rejected", { code: "CANCELED", message: "Canceled. Nothing was swapped." });
    return res.json({ ok: true, canceled });
  });

  // Passkey wallet: the server prepares the exact swap, the browser signs it after the passkey check. -----------
  r.post("/swap/passkey/start", requireSession, async (req, res) => {
    const signer = await passkeySigner(req, res);
    if (!signer) return undefined;
    let claimed;
    try {
      claimed = await claimQuote(req, res);
    } catch (err) {
      return prepareFailed(res, err);
    }
    if (!claimed) return undefined;
    return passkeyIntent(req, res, signer, claimed.q, claimed.settings);
  });


  r.post("/swap/passkey/finish", requireSession, (req, res) =>
    finishIntent(req, res, {
      // Payment: a route swap (to the wallet itself); the prepared transaction was checked against the quote before.
      accepts: (intent) => intent.tx_type === "OfferCreate" || intent.tx_type === "Batch" || intent.tx_type === "Payment",
      scopes: ["SWAP"],
      onResult: async (intentUid, result) => {
        const swapUid = await getJson(intentKey(intentUid));
        const row = swapUid ? await getJson(swapKey(swapUid)) : null;
        if (!row) return logger.warn({ intent_uid: intentUid }, "[SWAP] passkey result without its swap row");
        if (result.status === "SUBMITTED") {
          await setJson(swapKey(row.uid), { ...row, status: "submitted", tx_hash: result.txHash }, REQUEST_TTL_SEC);
          return swaps.logSwapUpdate(row.uid, result);
        }
        const status = result.status === "VALIDATED" ? "success" : result.status === "EXPIRED" ? "expired" : "failed";
        await finish({ ...row, tx_hash: result.txHash || row.tx_hash }, status, { tx_hash: result.txHash || undefined, ledger_index: result.ledgerIndex, code: result.errorCode });
        return undefined;
      }
    }));

  return r;
}
