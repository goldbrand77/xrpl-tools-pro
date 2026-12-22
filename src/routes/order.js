// Place order (limit order) and cancel order, next to Swap in the same card.
// Same safeguards as Swap and Send:
//  - the server builds the transaction from the checked form (or the chosen open order), never from a page's tx;
//  - before signing it is checked to be exactly that transaction (orderInScope / cancelInScope);
//  - "success" only after the validated ledger shows exactly it. An order then reports what was filled right away
//    and whether the rest is open. No platform fee on orders (see src/xrpl/swap.js).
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
import { logger } from "../lib/logger.js";

const orderKey = (uid) => `order:${uid}`;
const intentKey = (intentUid) => `order:intent:${intentUid}`;
const saveRow = (r) => setJson(orderKey(r.uid), r, REQUEST_TTL_SEC);
/** What is given and got, by name: XRP and RLUSD (My Account) or the pool's token (AMM universe). */
const names = (direction, tokenName = "RLUSD") => (direction === "XRP_RLUSD" || direction === "XRP_TOKEN" ? ["XRP", tokenName] : [tokenName, "XRP"]);
const EXPIRY_LABEL = { none: "until canceled", "1d": "1 day", "7d": "7 days", "30d": "30 days" };

function xrplDown(res, err, what) {
  if (err?.code === "SWAP_TOKEN_MISSING") return res.status(503).json({ ok: false, error: "Orders are not available on this network right now: RLUSD does not exist here.", code: "SWAP_TOKEN_MISSING" });
  if (err?.code === "POOL_NOT_FOUND" || err?.code === "POOL_NOT_XRP") return res.status(404).json({ ok: false, error: err.message, code: err.code });
  if (err?.code === "POOL_NETWORK") return res.status(409).json({ ok: false, error: err.message, code: err.code });
  logger.error({ err: err?.message }, `[ORDER] ${what} failed`);
  return res.status(502).json({ ok: false, error: "the XRPL node did not answer, please retry", code: "XRPL_UNAVAILABLE" });
}

const blockedAnswer = (res, blocked) => (blocked.code === "RATE_LIMITED"
  ? sendRateLimited(res, { retryAfterSec: blocked.retry_after_sec }, blocked.error)
  : res.status(blocked.status).json({ ok: false, error: blocked.error, code: blocked.code }));

async function accountOffers(account) {
  try {
    return (await request({ command: "account_offers", account, ledger_index: "validated", limit: 200 })).result?.offers || [];
  } catch (err) {
    if (err?.data?.error === "actNotFound") return [];
    throw err;
  }
}

/** A price this much worse than the market must be confirmed (a typo such as 0.079 for 0.79 would sell far too cheap). */
const PRICE_CONFIRM_BPS = 500;

/**
 * How much worse than the market a new order's price is, from this network's own order book (best bid when selling
 * XRP, best ask when buying it; the AMM pool when that side is empty). null when it is not worse by more than 5 %,
 * or when the market can't be read (the order is still checked by the ledger).
 */
async function priceGap(parsed, settings) {
  let m;
  try {
    m = await swaps.readMarket(settings.token, settings.network, "0.0001");
  } catch {
    return null;
  }
  const sell = parsed.direction === "XRP_RLUSD";
  const ref = Number((sell ? m.bids?.[0]?.[0] : m.asks?.[0]?.[0]) ?? m.pool?.price);
  if (!(ref > 0)) return null;
  const price = Number(parsed.price);
  const worse = sell ? (ref - price) / ref : (price - ref) / ref;
  return worse * 10_000 > PRICE_CONFIRM_BPS ? { pct: (worse * 100).toFixed(1), market: String(ref), sell } : null;
}

/**
 * What the user asks for, checked and built: a new order ({ direction, amount, price, expiry }) or the cancel of one
 * of their open orders ({ cancel: sequence }). Returns { action } or { status, body } to answer with.
 */
/** A pool card's order: the pool's token from the node (never from the page). */
async function poolOf(body, settings) {
  if (!body?.pool) return null;
  swaps.poolNetworkCheck(settings.network);
  return swaps.poolToken(String(body.pool));
}

/** Pool order price this much worse than the pool's own price must be confirmed. */
function poolPriceGap(parsed, pool) {
  const ref = pool.price > 0 ? 1 / pool.price : null; // XRP per token in the pool
  if (!ref) return null;
  const price = Number(parsed.price);
  const sell = parsed.direction === "TOKEN_XRP";
  const worse = sell ? (ref - price) / ref : (price - ref) / ref;
  return worse * 10_000 > PRICE_CONFIRM_BPS ? { pct: (worse * 100).toFixed(1), market: Number(ref.toPrecision(6)).toString(), sell, unit: `XRP per ${pool.token.code}` } : null;
}

async function buildAction(account, body, baseSettings) {
  const pool = await poolOf(body, baseSettings);
  const settings = pool ? { ...baseSettings, token: pool.token } : baseSettings;
  if (body?.cancel !== undefined && body?.cancel !== null && body?.cancel !== "") {
    const seq = Number(body.cancel);
    if (!Number.isInteger(seq) || seq <= 0) return { status: 400, body: { ok: false, error: "order number required", code: "INVALID_ORDER" } };
    const mine = sw.openOrders(await accountOffers(account), settings.token, { pool: !!pool }).find((o) => o.sequence === seq);
    if (!mine) return { status: 404, body: { ok: false, error: "This order is not open any more.", code: "ORDER_NOT_OPEN" } };
    return { action: { kind: "cancel", tx: sw.cancelTx({ account, offerSequence: seq }), direction: mine.direction, order: mine, token: settings.token, pool } };
  }
  if (pool) {
    const parsed = sw.parsePoolOrder(body, { maxXrpDrops: settings.max_xrp_drops });
    if (parsed.error) return { status: 400, body: { ok: false, error: parsed.error, code: "INVALID_ORDER", field: parsed.field } };
    const acct = await swaps.readSwapAccount(account, settings.token);
    const check = sw.evaluateOrderCheck({ direction: parsed.direction, inUnits: parsed.in_units, ...acct, token: settings.token });
    if (check.errors.length) return { status: 409, body: { ok: false, error: check.errors[0].message, code: check.errors[0].code, field: check.errors[0].field, errors: check.errors } };
    const tx = sw.orderTx({ account, direction: parsed.direction, inUnits: parsed.in_units, outUnits: parsed.out_units, token: settings.token, expiration: sw.orderExpiration(parsed.expiry) });
    return { action: { kind: "place", tx, direction: parsed.direction, parsed, far: poolPriceGap(parsed, pool), token: settings.token, pool, new_line: !acct.line && parsed.direction === "XRP_TOKEN" } };
  }
  const parsed = sw.parseOrderRequest(body, { maxXrpDrops: settings.max_xrp_drops });
  if (parsed.error) return { status: 400, body: { ok: false, error: parsed.error, code: "INVALID_ORDER", field: parsed.field } };
  const acct = await swaps.readSwapAccount(account, settings.token);
  const check = sw.evaluateOrderCheck({ direction: parsed.direction, inUnits: parsed.in_units, ...acct });
  if (check.errors.length) return { status: 409, body: { ok: false, error: check.errors[0].message, code: check.errors[0].code, field: check.errors[0].field, errors: check.errors } };
  const tx = sw.orderTx({ account, direction: parsed.direction, inUnits: parsed.in_units, outUnits: parsed.out_units, token: settings.token, expiration: sw.orderExpiration(parsed.expiry) });
  return { action: { kind: "place", tx, direction: parsed.direction, parsed, far: await priceGap(parsed, settings) } };
}

const farText = (f) => `Your price is ${f.pct} % ${f.sell ? "below" : "above"} the market (${f.market} ${f.unit || "RLUSD per XRP"}). Check it, and confirm that you want this price.`;

/** Lines that describe the action, for Xaman's instruction, the review and the phone. */
function describe(action) {
  if (action.kind === "cancel") {
    const o = action.order;
    return { title: "Cancel order", text: `Cancel your order: ${o.give.amount} ${o.give.currency} for ${o.get.amount} ${o.get.currency}`, lines: [["Cancel order", `#${o.sequence}`], ["It gives", `${o.give.amount} ${o.give.currency}`], ["For", `${o.get.amount} ${o.get.currency}`], ["Memo", "Canceled order with XRPL TOOLS by xrpl.army"]] };
  }
  const p = action.parsed;
  const tName = action.pool ? sw.tokenName(action.token) : "RLUSD";
  const [inName, outName] = names(p.direction, tName);
  const give = `${sw.fromUnits(p.in_units)} ${inName}`;
  const get = `${sw.fromUnits(p.out_units)} ${outName}`;
  if (action.pool) {
    const verb = p.direction === "XRP_TOKEN" ? "Buy" : "Sell";
    const lines = [["You give", give], ["You get at least", get], ["Price", `${p.price} XRP per ${tName}`], ["Valid", EXPIRY_LABEL[p.expiry]]];
    if (action.new_line) lines.push(["Trust line", `None yet: the ledger sets your ${tName} trust line when the order fills (0.2 XRP reserve)`]);
    lines.push(["Memo", "Placed order with XRPL TOOLS by xrpl.army"]);
    return { title: `${verb} order: ${tName}`, text: `Place order: ${verb.toLowerCase()} ${sw.fromUnits(p.token_units)} ${tName} at ${p.price} XRP each (give ${give}, ${EXPIRY_LABEL[p.expiry]})`, lines };
  }
  return {
    title: `Place order: ${inName} to ${outName}`,
    text: `Place order: give ${give} for at least ${get} (price ${p.price} RLUSD per XRP, ${EXPIRY_LABEL[p.expiry]})`,
    lines: [["You give", give], ["You get at least", get], ["Price", `${p.price} RLUSD per XRP`], ["Valid", EXPIRY_LABEL[p.expiry]], ["Memo", "Placed order with XRPL TOOLS by xrpl.army"]]
  };
}

async function txOrNull(hash) {
  try {
    return (await request({ command: "tx", transaction: String(hash).toUpperCase() })).result;
  } catch (err) {
    if (err?.data?.error === "txnNotFound") return null;
    throw err;
  }
}

async function verifyOrder(hash, expected, row) {
  if (!/^[0-9A-F]{64}$/i.test(String(hash || ""))) return { state: "pending" };
  const res = await txOrNull(hash);
  return res ? sw.evaluateOrder(res, expected, { direction: row.direction, token: row.token }) : { state: "pending" };
}

async function findOrder(expected, startLedger, row) {
  const res = await request({ command: "account_tx", account: expected.Account, ledger_index_min: startLedger ? Number(startLedger) : -1, ledger_index_max: -1, limit: 30, forward: false });
  for (const item of res.result?.transactions || []) {
    const tx = item.tx_json || item.tx;
    if (!tx || tx.TransactionType !== expected.TransactionType) continue;
    const v = sw.evaluateOrder({ ...item, tx_json: tx }, expected, { direction: row.direction, token: row.token });
    if (v.state === "success" || v.state === "failed") return { ...v, hash: item.hash || tx.hash };
  }
  return { state: "pending" };
}

async function finish(row, status, extra = {}) {
  let next = { ...row, status, ...extra, finished_at: Date.now() };
  if (status === "success" && row.kind === "place") {
    try {
      const v = await verifyOrder(next.tx_hash, next.expected, next);
      if (v.state === "success") next = { ...next, open: v.open, offer_sequence: v.offer_sequence, filled_in: v.filled_in.toString(), filled_out: v.filled_out.toString() };
    } catch (err) {
      logger.warn({ err: err?.message, order_id: row.uid }, "[ORDER] fill not read");
    }
  }
  await saveRow(next);
  logger.info({ order_id: row.uid, kind: row.kind, status, code: next.code || null, tx_hash: next.tx_hash || null }, "[ORDER] finished");
  return next;
}

const advance = (row) => advanceRequest(row, {
  save: saveRow,
  finish,
  verify: (hash, expected) => verifyOrder(hash, expected, row),
  find: (expected, startLedger) => findOrder(expected, startLedger, row),
  mismatch: "The signed transaction is not the order you approved."
});

function successMessage(row) {
  if (row.kind === "cancel") return "Order canceled. What was still open is back in your wallet.";
  const [inName, outName] = names(row.direction, row.token_name || "RLUSD");
  const filled = row.filled_in && BigInt(row.filled_in) > 0n ? `${sw.fromUnits(BigInt(row.filled_in))} ${inName} for ${sw.fromUnits(BigInt(row.filled_out))} ${outName}` : "";
  if (row.open === false) return `Filled right away: ${filled}.`;
  if (filled) return `Placed. Filled right away: ${filled}. The rest is open on the ledger.`;
  return "Placed. Your order is open on the ledger until it is filled, expires or you cancel it.";
}

function statusBody(row, network) {
  const what = row.kind === "cancel" ? "cancel" : "order";
  const messages = {
    pending: row.late ? XAMAN_LATE : row.provider === "XAMAN" ? (row.opened ? "Opened in Xaman, waiting for your signature…" : "Scan the QR code with Xaman or open the request on your phone.") : `Confirm the ${what} in your wallet app…`,
    submitted: "Signed. Waiting for the ledger to validate it…",
    success: successMessage(row),
    failed: row.message || `The ${what} failed on the ledger (${row.code || "unknown"}).`,
    rejected: row.message || "You declined the request in your wallet. Nothing changed.",
    expired: row.message || "The request expired before it was signed. Nothing changed."
  };
  return {
    ok: true, order_id: row.uid, kind: row.kind, provider: row.provider, status: row.status, final: isFinal(row.status), late: !!row.late,
    message: messages[row.status] || "", open: row.open ?? null, tx_hash: row.tx_hash || null, ledger_index: row.ledger_index ?? null,
    explorer_url: explorerTxUrl(network, row.tx_hash), code: row.code || null
  };
}

const rowFor = (owner, provider, action, tx, startLedger, settings) => ({
  uid: randomHex(16), user_id: owner.user_account_id, wallet: owner.wallet_address, provider, status: "pending",
  kind: action.kind, direction: action.direction, token: action.token || settings.token, token_name: action.pool ? sw.tokenName(action.token) : null, pool: action.pool?.account || null,
  expected: tx, start_ledger: startLedger, created_at: Date.now()
});

/** Settings, gate and the built action for this owner. Answers the request itself and returns null when it can't go on. */
async function prepare(req, res, account, body) {
  const settings = await swaps.swapSettings();
  const blocked = await swaps.swapGate(req.owner, settings);
  if (blocked) { blockedAnswer(res, blocked); return null; }
  const built = await buildAction(account, body, settings);
  if (built.status) { res.status(built.status).json(built.body); return null; }
  if (built.action.far && body?.price_confirmed !== true) {
    res.status(409).json({ ok: false, error: farText(built.action.far), code: "PRICE_CONFIRM", field: "price" });
    return null;
  }
  return { settings, action: built.action };
}

/** Passkey wallet: prepare the exact transaction and ask for the passkey. */
async function orderIntent(req, res, signer, body) {
  let ready;
  let prepared;
  try {
    ready = await prepare(req, res, signer.wallet, body);
    if (!ready) return undefined;
    const startLedger = await pay.validatedLedgerIndex();
    prepared = await autofill({ ...ready.action.tx, LastLedgerSequence: startLedger + LEDGER_WINDOW });
  } catch (err) {
    if (err?.code === "SWAP_TOKEN_MISSING") return xrplDown(res, err, "passkey start");
    return prepareFailed(res, err);
  }
  const expected = { ...ready.action.tx, Sequence: prepared.Sequence, LastLedgerSequence: prepared.LastLedgerSequence };
  if (!sw.orderActionInScope(prepared, expected) || !prepared.LastLedgerSequence) return res.status(400).json({ ok: false, error: "unsupported webauthn signing scope", code: "TX_SCOPE_BLOCKED" });
  const intent = await startIntent(signer, { prepared, scope: ready.action.kind === "cancel" ? "ORDER_CANCEL" : "ORDER", preferred: body?.credential_id, details: { direction: ready.action.direction } });
  const row = rowFor(req.owner, "WEBAUTHN", ready.action, prepared, null, ready.settings);
  await saveRow(row);
  await setJson(intentKey(intent.intent_uid), row.uid, REQUEST_TTL_SEC);
  return res.json({ ...intent, order_id: row.uid, finish_path: "/order/passkey/finish" });
}

/** The part of a request body that describes the order (kept for the phone of a QR request). */
const orderFields = (b) => ({ direction: b?.direction, side: b?.side, pool: b?.pool, amount: b?.amount, price: b?.price, expiry: b?.expiry, cancel: b?.cancel, price_confirmed: b?.price_confirmed === true });

export function orderRouter() {
  const r = Router();

  r.get("/order/open", requireSession, rateLimit("order:open", 60, 60), async (req, res) => {
    const settings = await swaps.swapSettings();
    if (req.query.pool) {
      try {
        const pool = await poolOf({ pool: String(req.query.pool) }, settings);
        return res.json({ ok: true, orders: sw.openOrders(await accountOffers(req.owner.wallet_address), pool.token, { pool: true }) });
      } catch (err) {
        return xrplDown(res, err, "open orders");
      }
    }
    if (!settings.token) return res.json({ ok: true, orders: [] });
    try {
      return res.json({ ok: true, orders: sw.openOrders(await accountOffers(req.owner.wallet_address), settings.token) });
    } catch (err) {
      return xrplDown(res, err, "open orders");
    }
  });

  // Filled orders (newest first), read from the account's validated transactions.
  r.get("/order/filled", requireSession, rateLimit("order:filled", 30, 60), async (req, res) => {
    const settings = await swaps.swapSettings();
    if (!settings.token) return res.json({ ok: true, fills: [] });
    try {
      const account = req.owner.wallet_address;
      const out = await request({ command: "account_tx", account, ledger_index_min: -1, ledger_index_max: -1, limit: 200, forward: false });
      const fills = sw.orderFills(out.result?.transactions, account, settings.token).map((f) => ({ ...f, explorer_url: explorerTxUrl(settings.network, f.hash) }));
      return res.json({ ok: true, fills, network: settings.network });
    } catch (err) {
      if (err?.data?.error === "actNotFound") return res.json({ ok: true, fills: [] });
      return xrplDown(res, err, "filled orders");
    }
  });

  // Check an order before the review: same checks as on start, nothing is created.
  r.post("/order/check", requireSession, rateLimit("order:check", 60, 60), async (req, res) => {
    const settings = await swaps.swapSettings();
    if (settings.problem) return res.status(403).json({ ok: false, error: settings.problem.error, code: settings.problem.code });
    try {
      const built = await buildAction(req.owner.wallet_address, orderFields(req.body), settings);
      if (built.status) return res.status(built.status).json(built.body);
      const d = describe(built.action);
      const far = built.action.far;
      return res.json({ ok: true, kind: built.action.kind, title: d.title, lines: d.lines, price_warning: far ? farText(far) : null, trust_line: !!built.action.new_line });
    } catch (err) {
      return xrplDown(res, err, "check");
    }
  });

  r.post("/order/start", requireSession, async (req, res) => {
    const owner = req.owner;
    const m = await signMethod(owner);
    if (m.method === "WEBAUTHN") return res.status(409).json({ ok: false, error: "passkey wallets sign in this browser", code: "USE_PASSKEY_SIGNER" });
    if (!m.method) return res.status(409).json({ ok: false, error: m.reason, code: m.code || "ORDER_UNAVAILABLE" });
    let ready;
    let startLedger;
    try {
      ready = await prepare(req, res, owner.wallet_address, orderFields(req.body));
      if (!ready) return undefined;
      startLedger = await pay.validatedLedgerIndex();
    } catch (err) {
      return xrplDown(res, err, "start");
    }
    if (!startLedger) return xrplDown(res, new Error("no validated ledger"), "start");
    const tx = { ...ready.action.tx, LastLedgerSequence: startLedger + LEDGER_WINDOW };
    const row = rowFor(owner, m.method, ready.action, tx, startLedger, ready.settings);
    const d = describe(ready.action);
    if (m.method === "XAMAN") {
      let out;
      try {
        out = await xaman.createTransaction(tx, { instruction: `${d.text} on ${await getSetting("app.name")}`, returnUrl: `${getEnv().publicUrl}/wallet` });
      } catch (err) {
        logger.error({ err: err.message }, "[ORDER] xaman payload create failed");
        return res.status(502).json({ ok: false, error: "Xaman request could not be created", code: "XAMAN_START_FAILED" });
      }
      if (!out) return res.status(503).json({ ok: false, error: "Xaman unavailable", code: "XAMAN_UNAVAILABLE" });
      await saveRow({ ...row, xaman_uuid: out.uuid });
      return res.json({ ok: true, order_id: row.uid, provider: "XAMAN", qr: out.qr, open_url: out.open_url });
    }
    await askWalletConnect({ owner, tx, row, load: () => getJson(orderKey(row.uid)), save: saveRow });
    return res.json({ ok: true, order_id: row.uid, provider: "WALLETCONNECT" });
  });

  r.get("/order/status/:uid", requireSession, rateLimit("order:poll", 240, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    if (!/^[0-9a-f]{32}$/.test(uid)) return res.status(400).json({ ok: false, error: "order request id required", code: "INVALID_PAYLOAD" });
    let row = await getJson(orderKey(uid));
    if (!row || row.wallet !== req.owner.wallet_address || Number(row.user_id) !== Number(req.owner.user_account_id)) {
      return res.status(404).json({ ok: false, error: "order request not found", code: "ORDER_NOT_FOUND" });
    }
    try {
      row = await advance(row);
    } catch (err) {
      logger.warn({ err: err?.message, order_id: uid }, "[ORDER] status check failed, will retry");
    }
    return res.json(statusBody(row, await getSetting("xrpl.network")));
  });

  // Withdraw a request that still waits in Xaman (not the order on the ledger: that is { cancel } on start).
  r.post("/order/withdraw/:uid", requireSession, rateLimit("order:withdraw", 20, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    const row = /^[0-9a-f]{32}$/.test(uid) ? await getJson(orderKey(uid)) : null;
    if (!row || row.wallet !== req.owner.wallet_address || Number(row.user_id) !== Number(req.owner.user_account_id)) return res.status(404).json({ ok: false, error: "order request not found", code: "ORDER_NOT_FOUND" });
    if (row.status !== "pending") return res.status(409).json({ ok: false, error: "already signed, it can no longer be withdrawn", code: "ORDER_NOT_PENDING" });
    const canceled = row.provider === "XAMAN" ? await xaman.cancelPayload(row.xaman_uuid) : false;
    if (canceled) await finish(row, "rejected", { code: "CANCELED", message: "Withdrawn. Nothing changed." });
    return res.json({ ok: true, canceled });
  });

  r.post("/order/passkey/start", requireSession, async (req, res) => {
    const signer = await passkeySigner(req, res);
    if (!signer) return undefined;
    return orderIntent(req, res, signer, { ...orderFields(req.body), credential_id: req.body?.credential_id });
  });


  r.post("/order/passkey/finish", requireSession, (req, res) =>
    finishIntent(req, res, {
      accepts: (intent) => intent.tx_type === "OfferCreate" || intent.tx_type === "OfferCancel",
      scopes: ["ORDER", "ORDER_CANCEL"],
      onResult: async (intentUid, result) => {
        const uid = await getJson(intentKey(intentUid));
        const row = uid ? await getJson(orderKey(uid)) : null;
        if (!row) return logger.warn({ intent_uid: intentUid }, "[ORDER] passkey result without its order row");
        if (result.status === "SUBMITTED") return saveRow({ ...row, status: "submitted", tx_hash: result.txHash });
        const status = result.status === "VALIDATED" ? "success" : result.status === "EXPIRED" ? "expired" : "failed";
        await finish({ ...row, tx_hash: result.txHash || row.tx_hash }, status, { tx_hash: result.txHash || undefined, ledger_index: result.ledgerIndex, code: result.errorCode });
        return undefined;
      }
    }));

  return r;
}
