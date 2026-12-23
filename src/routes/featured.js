// Feature a pool: pay for a featured spot in the AMM universe with the connected wallet. The order (price, sales
// account, order number) comes from the module hub; this app reads it there by number and key, never from the page,
// and builds exactly one Payment from it: the order number as destination tag and as a memo, plus the credit memo.
// Signing: Xaman (QR), WalletConnect or the passkey wallet in this browser. "Success" only after the validated
// ledger shows exactly that payment; the hub then sees it on the sales account and starts the feature.
// The hub reads the XRP Ledger mainnet, so wallet payments are offered on mainnet only (elsewhere the page shows the
// payment details for any mainnet wallet).
import { Router } from "express";
import { getEnv } from "../config/env.js";
import { getSetting } from "../services/settings.js";
import { randomHex } from "../lib/crypto.js";
import { getJson, setJson } from "../db/redis.js";
import { rateLimit, requireSession, sendRateLimited } from "../middleware/security.js";
import { sendGate, maxPaymentDrops } from "../services/payments.js";
import { creditMemo } from "../xrpl/memo.js";
import * as pay from "../xrpl/payment.js";
import { request, autofill } from "../xrpl/client.js";
import { RLUSD } from "../xrpl/market.js";
import * as xaman from "../providers/xaman.js";
import { REQUEST_TTL_SEC, LEDGER_WINDOW, XAMAN_LATE, advanceRequest, askWalletConnect, explorerTxUrl, isFinal, signMethod } from "../services/wallet_requests.js";
import { finishIntent, passkeySigner, prepareFailed, startIntent } from "../webauthn/signing.js";
import { hubHeaders, hubOrigin } from "./amm.js";
import { logger } from "../lib/logger.js";

const ORDER_NO = /^\d{9}$/;
const ORDER_KEY = /^[0-9a-f]{32}$/;
const TF_PARTIAL_PAYMENT = 0x00020000;
const payKey = (uid) => `featurepay:${uid}`;
const intentKey = (intentUid) => `featurepay:intent:${intentUid}`;
const saveRow = (r) => setJson(payKey(r.uid), r, REQUEST_TTL_SEC);
const hex = (text) => Buffer.from(String(text), "utf8").toString("hex").toUpperCase();
const PACKAGES = { basic: "Basic", professional: "Professional", individual: "Individual" };

/** One JSON request to the hub's AMM API. */
export async function hubJson(path, { method = "GET", body } = {}) {
  const res = await fetch(`${await hubOrigin()}/api/v1/amm${path}`, {
    method,
    headers: hubHeaders({ Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }),
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(15_000)
  });
  const text = await res.text();
  if (text.length > 64 * 1024) throw new Error("the hub's answer is too long");
  let json;
  try { json = JSON.parse(text); } catch { throw new Error("the hub's answer is not JSON"); }
  return { status: res.status, body: json };
}

/** What is still to pay, in millionths (XRP drops, or RLUSD × 1e6). */
function dueUnits(order) {
  const units = (v) => { const [i, f = ""] = String(v).split("."); return BigInt(i) * 1_000_000n + BigInt((f + "000000").slice(0, 6)); };
  const due = units(order.amount) - units(order.paid || "0");
  return due > 0n ? due : 0n;
}
const unitsText = (u) => { const s = u.toString().padStart(7, "0"); return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, ""); };

/** The Payment for an order from the hub, or { error, code, status }. */
export function featurePaymentTx(account, order) {
  if (!order || !ORDER_NO.test(String(order.order_no)) || !/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(String(order.destination || ""))) return { status: 502, code: "BAD_ORDER", error: "The hub's order can't be read." };
  if (order.status === "paid") return { status: 409, code: "ALREADY_PAID", error: "This order is paid already." };
  if (order.status === "expired") return { status: 409, code: "ORDER_EXPIRED", error: "This order has expired. Please start a new one." };
  if (order.destination === account) return { status: 409, code: "SELF", error: "The sales account can't pay itself." };
  const due = dueUnits(order);
  if (due <= 0n) return { status: 409, code: "ALREADY_PAID", error: "Nothing is left to pay." };
  let Amount;
  if (order.currency === "XRP") Amount = due.toString();
  else if (order.currency === "RLUSD" && order.issuer === RLUSD.issuer) Amount = { currency: RLUSD.currency, issuer: RLUSD.issuer, value: unitsText(due) };
  else return { status: 502, code: "BAD_ORDER", error: "The hub's order names an unknown currency." };
  const tx = {
    TransactionType: "Payment", Account: account, Destination: order.destination, Amount, DestinationTag: Number(order.order_no),
    Memos: [creditMemo("Featured a pool"), { Memo: { MemoType: hex("order"), MemoData: hex(order.order_no) } }]
  };
  return { tx, due: unitsText(due) };
}

/** A prepared transaction is still exactly that payment (only Sequence, Fee, LastLedgerSequence added). */
export function featurePaymentInScope(prepared, expected) {
  if (!prepared || prepared.TransactionType !== "Payment" || prepared.Account !== expected.Account || prepared.Destination !== expected.Destination) return false;
  if (prepared.DestinationTag !== expected.DestinationTag || JSON.stringify(prepared.Amount) !== JSON.stringify(expected.Amount)) return false;
  if (prepared.Paths || prepared.SendMax || prepared.DeliverMin || (Number(prepared.Flags || 0) & TF_PARTIAL_PAYMENT)) return false;
  return JSON.stringify(prepared.Memos) === JSON.stringify(expected.Memos);
}

/** Compare a ledger transaction with the approved payment: { state: pending | success | failed | mismatch }. */
export function evaluateFeaturePayment(result, expected) {
  if (!result || !result.validated) return { state: "pending" };
  const tx = result.tx_json || result;
  const same = tx.TransactionType === "Payment" && tx.Account === expected.Account && tx.Destination === expected.Destination
    && tx.DestinationTag === expected.DestinationTag && JSON.stringify(tx.Amount ?? tx.DeliverMax) === JSON.stringify(expected.Amount)
    && !(Number(tx.Flags || 0) & TF_PARTIAL_PAYMENT);
  if (!same) return { state: "mismatch", code: "TX_MISMATCH" };
  const code = String(result.meta?.TransactionResult || "");
  if (code !== "tesSUCCESS") return { state: "failed", code, ledger_index: result.ledger_index ?? null };
  return { state: "success", ledger_index: result.ledger_index ?? null };
}

async function verify(hash, expected) {
  if (!/^[0-9A-F]{64}$/i.test(String(hash || ""))) return { state: "pending" };
  try {
    return evaluateFeaturePayment((await request({ command: "tx", transaction: String(hash).toUpperCase() })).result, expected);
  } catch (err) {
    if (err?.data?.error === "txnNotFound") return { state: "pending" };
    throw err;
  }
}
async function find(expected, startLedger) {
  const res = await request({ command: "account_tx", account: expected.Account, ledger_index_min: startLedger ? Number(startLedger) : -1, ledger_index_max: -1, limit: 30, forward: false });
  for (const item of res.result?.transactions || []) {
    const tx = item.tx_json || item.tx;
    if (!tx || tx.TransactionType !== "Payment") continue;
    const v = evaluateFeaturePayment({ ...item, tx_json: tx }, expected);
    if (v.state === "success" || v.state === "failed") return { ...v, hash: item.hash || tx.hash };
  }
  return { state: "pending" };
}

async function finish(row, status, extra = {}) {
  const next = { ...row, status, ...extra, finished_at: Date.now() };
  await saveRow(next);
  logger.info({ feature_pay: row.uid, order_no: row.order_no, status, code: next.code || null, tx_hash: next.tx_hash || null }, "[FEATURE] payment finished");
  return next;
}
const advance = (row) => advanceRequest(row, { save: saveRow, finish, verify, find, mismatch: "The signed transaction is not the payment you approved." });

function statusBody(row, network) {
  const messages = {
    pending: row.late ? XAMAN_LATE : row.provider === "XAMAN" ? (row.opened ? "Opened in Xaman, waiting for your signature…" : "Scan the QR code with Xaman or open the request on your phone.") : "Confirm the payment in your wallet app…",
    submitted: "Signed. Waiting for the ledger to validate it…",
    success: "Paid. The hub checks the sales account and starts the feature in a few seconds.",
    failed: row.message || `The payment failed on the ledger (${row.code || "unknown"}).`,
    rejected: row.message || "You declined the request in your wallet. Nothing was paid.",
    expired: row.message || "The request expired before it was signed. Nothing was paid."
  };
  return { ok: true, feature_pay_id: row.uid, order_no: row.order_no, provider: row.provider, status: row.status, final: isFinal(row.status), message: messages[row.status] || "", tx_hash: row.tx_hash || null, explorer_url: explorerTxUrl(network, row.tx_hash), code: row.code || null };
}

const blockedAnswer = (res, blocked) => (blocked.code === "RATE_LIMITED"
  ? sendRateLimited(res, { retryAfterSec: blocked.retry_after_sec }, blocked.error)
  : res.status(blocked.status).json({ ok: false, error: blocked.error, code: blocked.code }));

/** Order from the hub, gate, the payment and the wallet's funds. Answers itself and returns null when it can't go on. */
async function prepare(req, res, account) {
  const no = String(req.body?.order_no || ""), key = String(req.body?.key || "");
  if (!ORDER_NO.test(no) || !ORDER_KEY.test(key)) { res.status(400).json({ ok: false, code: "INVALID_ORDER", error: "order number and key required" }); return null; }
  if ((await getSetting("xrpl.network")) !== "mainnet") { res.status(409).json({ ok: false, code: "NOT_MAINNET", error: "Featured pools are paid on the XRP Ledger mainnet. This app is on another network: use the payment details with a mainnet wallet." }); return null; }
  const blocked = await sendGate(req.owner);
  if (blocked) { blockedAnswer(res, blocked); return null; }
  let hub;
  try { hub = await hubJson(`/featured/orders/${no}?key=${key}`); } catch (err) {
    logger.warn({ err: err.message }, "[FEATURE] hub not reachable");
    res.status(502).json({ ok: false, code: "HUB_UNAVAILABLE", error: "The hub can't be reached right now. Please retry." }); return null;
  }
  if (hub.status !== 200 || !hub.body?.order) { res.status(404).json({ ok: false, code: "ORDER_NOT_FOUND", error: "This order is not known to the hub." }); return null; }
  const order = hub.body.order;
  const built = featurePaymentTx(account, order);
  if (built.error) { res.status(built.status).json({ ok: false, code: built.code, error: built.error }); return null; }
  try {
    if (order.currency === "XRP") {
      if (BigInt(built.tx.Amount) > (await maxPaymentDrops())) { res.status(409).json({ ok: false, code: "OVER_LIMIT", error: "This amount is above this app's limit per payment. Use the payment details with your wallet." }); return null; }
      const check = await pay.checkPayment(built.tx);
      if (!check.ok) { res.status(409).json({ ok: false, error: check.errors[0].message, code: check.errors[0].code }); return null; }
    } else {
      const lines = (await request({ command: "account_lines", account, peer: RLUSD.issuer, ledger_index: "validated" })).result?.lines || [];
      const have = Number(lines.find((l) => l.currency === RLUSD.currency)?.balance || 0);
      if (have < Number(built.due)) { res.status(409).json({ ok: false, code: "NOT_ENOUGH_RLUSD", error: `Your wallet holds ${have} RLUSD; this order needs ${built.due} RLUSD.` }); return null; }
    }
  } catch (err) {
    if (err?.data?.error === "actNotFound") { res.status(409).json({ ok: false, code: "ACCOUNT_NOT_FOUND", error: "This wallet is not activated yet." }); return null; }
    logger.error({ err: err?.message }, "[FEATURE] check failed");
    res.status(502).json({ ok: false, code: "XRPL_UNAVAILABLE", error: "the XRPL node did not answer, please retry" }); return null;
  }
  return { order, tx: built.tx, due: built.due };
}

const rowFor = (owner, provider, ready, tx, startLedger) => ({
  uid: randomHex(16), user_id: owner.user_account_id, wallet: owner.wallet_address, provider, status: "pending",
  order_no: ready.order.order_no, expected: tx, start_ledger: startLedger, created_at: Date.now()
});
const describe = (ready) => `Feature ${ready.order.pair} for ${ready.order.days} days (${PACKAGES[ready.order.package] || ready.order.package}): pay ${ready.due} ${ready.order.currency} to xrpl.army, order ${ready.order.order_no}`;

export function featuredPayRouter() {
  const r = Router();

  r.post("/featured/pay/start", requireSession, async (req, res) => {
    const owner = req.owner;
    const m = await signMethod(owner);
    if (m.method === "WEBAUTHN") return res.status(409).json({ ok: false, error: "passkey wallets sign in this browser", code: "USE_PASSKEY_SIGNER" });
    if (!m.method) return res.status(409).json({ ok: false, error: m.reason, code: m.code || "PAY_UNAVAILABLE" });
    const ready = await prepare(req, res, owner.wallet_address);
    if (!ready) return undefined;
    let startLedger;
    try { startLedger = await pay.validatedLedgerIndex(); } catch { startLedger = null; }
    if (!startLedger) return res.status(502).json({ ok: false, error: "the XRPL node did not answer, please retry", code: "XRPL_UNAVAILABLE" });
    const tx = { ...ready.tx, LastLedgerSequence: startLedger + LEDGER_WINDOW };
    const row = rowFor(owner, m.method, ready, tx, startLedger);
    if (m.method === "XAMAN") {
      let out;
      try {
        out = await xaman.createTransaction(tx, { instruction: `${describe(ready)} on ${await getSetting("app.name")}`, returnUrl: `${getEnv().publicUrl}/` });
      } catch (err) {
        logger.error({ err: err.message }, "[FEATURE] xaman payload create failed");
        return res.status(502).json({ ok: false, error: "Xaman request could not be created", code: "XAMAN_START_FAILED" });
      }
      if (!out) return res.status(503).json({ ok: false, error: "Xaman unavailable", code: "XAMAN_UNAVAILABLE" });
      await saveRow({ ...row, xaman_uuid: out.uuid });
      return res.json({ ok: true, feature_pay_id: row.uid, provider: "XAMAN", qr: out.qr, open_url: out.open_url });
    }
    await askWalletConnect({ owner, tx, row, load: () => getJson(payKey(row.uid)), save: saveRow });
    return res.json({ ok: true, feature_pay_id: row.uid, provider: "WALLETCONNECT" });
  });

  r.get("/featured/pay/status/:uid", requireSession, rateLimit("featurepay:poll", 240, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    let row = /^[0-9a-f]{32}$/.test(uid) ? await getJson(payKey(uid)) : null;
    if (!row || row.wallet !== req.owner.wallet_address || Number(row.user_id) !== Number(req.owner.user_account_id)) return res.status(404).json({ ok: false, error: "payment request not found", code: "NOT_FOUND" });
    try { row = await advance(row); } catch (err) { logger.warn({ err: err?.message, feature_pay: uid }, "[FEATURE] status check failed, will retry"); }
    return res.json(statusBody(row, await getSetting("xrpl.network")));
  });

  r.post("/featured/pay/withdraw/:uid", requireSession, rateLimit("featurepay:withdraw", 20, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    const row = /^[0-9a-f]{32}$/.test(uid) ? await getJson(payKey(uid)) : null;
    if (!row || row.wallet !== req.owner.wallet_address) return res.status(404).json({ ok: false, error: "payment request not found", code: "NOT_FOUND" });
    if (row.status !== "pending") return res.status(409).json({ ok: false, error: "already signed, it can no longer be withdrawn", code: "NOT_PENDING" });
    const canceled = row.provider === "XAMAN" ? await xaman.cancelPayload(row.xaman_uuid) : false;
    if (canceled) await finish(row, "rejected", { code: "CANCELED", message: "Withdrawn. Nothing was paid." });
    return res.json({ ok: true, canceled });
  });

  r.post("/featured/pay/passkey/start", requireSession, async (req, res) => {
    const signer = await passkeySigner(req, res);
    if (!signer) return undefined;
    const ready = await prepare(req, res, signer.wallet);
    if (!ready) return undefined;
    let prepared;
    try {
      const startLedger = await pay.validatedLedgerIndex();
      prepared = await autofill({ ...ready.tx, LastLedgerSequence: startLedger + LEDGER_WINDOW });
    } catch (err) {
      return prepareFailed(res, err);
    }
    if (!featurePaymentInScope(prepared, ready.tx) || !prepared.LastLedgerSequence) return res.status(400).json({ ok: false, error: "unsupported webauthn signing scope", code: "TX_SCOPE_BLOCKED" });
    const intent = await startIntent(signer, { prepared, scope: "FEATURE_PAYMENT", preferred: req.body?.credential_id, details: { order_no: ready.order.order_no } });
    const row = rowFor(req.owner, "WEBAUTHN", ready, prepared, null);
    await saveRow(row);
    await setJson(intentKey(intent.intent_uid), row.uid, REQUEST_TTL_SEC);
    return res.json({ ...intent, feature_pay_id: row.uid, finish_path: "/featured/pay/passkey/finish" });
  });

  r.post("/featured/pay/passkey/finish", requireSession, (req, res) =>
    finishIntent(req, res, {
      accepts: (intent) => intent.tx_type === "Payment",
      scopes: ["FEATURE_PAYMENT"],
      onResult: async (intentUid, result) => {
        const uid = await getJson(intentKey(intentUid));
        const row = uid ? await getJson(payKey(uid)) : null;
        if (!row) return logger.warn({ intent_uid: intentUid }, "[FEATURE] passkey result without its row");
        if (result.status === "SUBMITTED") return saveRow({ ...row, status: "submitted", tx_hash: result.txHash });
        const status = result.status === "VALIDATED" ? "success" : result.status === "EXPIRED" ? "expired" : "failed";
        await finish({ ...row, tx_hash: result.txHash || row.tx_hash }, status, { tx_hash: result.txHash || undefined, ledger_index: result.ledgerIndex, code: result.errorCode });
        return undefined;
      }
    }));

  return r;
}
