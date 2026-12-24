// XRP payments: request validation, destination/sender checks, ledger verification and history.
// Used by Send (Xaman, WalletConnect) and by passkey-wallet signing (routes/webauthn.js).
// Scope: direct XRP payments only (no paths, no SendMax, no partial payments, no tokens).
import { xrpToDrops, dropsToXrp, getBalanceChanges, isValidClassicAddress } from "xrpl";
import { creditMemo, memoText } from "./memo.js";
import { request, nodeStatus } from "./client.js";
import { TF_FILL_OR_KILL, fromUnits, ledgerAmount, toUnits } from "./swap.js";

export const ABS_MAX_DROPS = 100_000_000_000n; // 100k XRP hard ceiling, admins can only lower it
const LSF_REQUIRE_DEST_TAG = 0x00020000;
const LSF_DISALLOW_XRP = 0x00080000;
const LSF_DEPOSIT_AUTH = 0x01000000;
const TF_PARTIAL_PAYMENT = 0x00020000;
const FALLBACK_RESERVE_BASE_DROPS = 1_000_000n; // 1 XRP (mainnet since Dec 2024)
const FALLBACK_RESERVE_INC_DROPS = 200_000n; // 0.2 XRP
const FEE_HEADROOM_DROPS = 1_000n; // what we keep aside for the fee when computing "available"

export const EXPLORERS = Object.freeze({
  mainnet: "https://livenet.xrpl.org",
  testnet: "https://testnet.xrpl.org",
  devnet: "https://devnet.xrpl.org"
});

const xrpString = (drops) => String(dropsToXrp(String(drops)));

/** Validate the form input. Returns { tx } (unsigned, not autofilled) or { error, field }. */
export function parsePaymentRequest(body, sender, { maxDrops = ABS_MAX_DROPS } = {}) {
  const destination = String(body?.destination || "").trim();
  if (!isValidClassicAddress(destination) || !destination.startsWith("r")) {
    return { error: "destination must be a valid XRPL classic address", field: "destination" };
  }
  if (destination === sender) return { error: "destination must differ from your account", field: "destination" };
  const amount = String(body?.amount_xrp ?? "").trim();
  if (!/^\d{1,11}(\.\d{1,6})?$/.test(amount) || Number(amount) <= 0) {
    return { error: "amount_xrp must be a positive XRP amount with up to 6 decimals", field: "amount_xrp" };
  }
  const drops = xrpToDrops(amount);
  const ceiling = maxDrops < ABS_MAX_DROPS ? maxDrops : ABS_MAX_DROPS;
  if (BigInt(drops) > ceiling) return { error: `amount is above the limit of ${xrpString(ceiling)} XRP per payment`, field: "amount_xrp" };
  const tx = { TransactionType: "Payment", Account: sender, Destination: destination, Amount: drops, Memos: [creditMemo("Sent")] };
  const tagRaw = body?.destination_tag;
  if (tagRaw !== undefined && tagRaw !== null && String(tagRaw).trim() !== "") {
    const s = String(tagRaw).trim();
    const tag = /^\d{1,10}$/.test(s) ? Number(s) : NaN;
    if (!Number.isInteger(tag) || tag < 0 || tag > 4294967295) {
      return { error: "destination_tag must be a whole number 0-4294967295", field: "destination_tag" };
    }
    tx.DestinationTag = tag;
  }
  return { tx };
}

/** A prepared (autofilled) transaction is still a plain direct XRP payment from the sender. */
export function paymentInScope(tx, sender) {
  return !!tx && tx.TransactionType === "Payment" && tx.Account === sender && typeof tx.Amount === "string"
    && !tx.Paths && !tx.SendMax && !tx.DeliverMin && !(Number(tx.Flags || 0) & TF_PARTIAL_PAYMENT);
}

/** Reserve and fee figures from the node (cached by nodeStatus), with safe fallbacks. */
export async function ledgerFigures() {
  let s = {};
  try { s = await nodeStatus(); } catch {}
  const toDrops = (xrp, fallback) => {
    if (xrp === null || xrp === undefined || xrp === "") return fallback;
    try { return BigInt(xrpToDrops(String(xrp))); } catch { return fallback; }
  };
  return {
    reserveBase: toDrops(s.reserve_base_xrp, FALLBACK_RESERVE_BASE_DROPS),
    reserveInc: toDrops(s.reserve_inc_xrp, FALLBACK_RESERVE_INC_DROPS),
    validatedLedger: s.validated_ledger ?? null
  };
}

async function accountInfo(account) {
  try {
    const res = await request({ command: "account_info", account, ledger_index: "validated" });
    return res.result?.account_data || null;
  } catch (err) {
    if (err?.data?.error === "actNotFound") return null;
    throw err;
  }
}

/** Balance, reserve and what can be sent. Returns { activated:false } for unfunded accounts. */
export async function accountSummary(account) {
  const [data, fig] = await Promise.all([accountInfo(account), ledgerFigures()]);
  if (!data) {
    return { activated: false, balance_drops: "0", reserve_drops: fig.reserveBase.toString(), available_drops: "0", owner_count: 0, reserve_base_drops: fig.reserveBase.toString(), reserve_inc_drops: fig.reserveInc.toString() };
  }
  const balance = BigInt(data.Balance);
  const ownerCount = Number(data.OwnerCount || 0);
  const reserve = fig.reserveBase + fig.reserveInc * BigInt(ownerCount);
  let available = balance - reserve - FEE_HEADROOM_DROPS;
  if (available < 0n) available = 0n;
  return {
    activated: true,
    balance_drops: balance.toString(),
    reserve_drops: reserve.toString(),
    available_drops: available.toString(),
    owner_count: ownerCount,
    reserve_base_drops: fig.reserveBase.toString(),
    reserve_inc_drops: fig.reserveInc.toString(),
    flags: Number(data.Flags || 0)
  };
}

/**
 * Check a payment before anyone signs it.
 * Returns { ok, errors: [{code, message, field}], warnings: [{code, message}], destination: {...}, sender: {...} }.
 * Pure decision logic lives in evaluatePayment() so it can be tested without a node.
 */
export async function checkPayment(tx) {
  const [sender, destData, fig] = await Promise.all([accountSummary(tx.Account), accountInfo(tx.Destination), ledgerFigures()]);
  let depositAuthorized = null;
  if (destData && Number(destData.Flags || 0) & LSF_DEPOSIT_AUTH) {
    try {
      const r = await request({ command: "deposit_authorized", source_account: tx.Account, destination_account: tx.Destination, ledger_index: "validated" });
      depositAuthorized = !!r.result?.deposit_authorized;
    } catch {
      depositAuthorized = null;
    }
  }
  return evaluatePayment({ tx, sender, destination: destData, depositAuthorized, reserveBase: fig.reserveBase });
}

export function evaluatePayment({ tx, sender, destination, depositAuthorized, reserveBase }) {
  const errors = [];
  const warnings = [];
  const amount = BigInt(tx.Amount);
  if (!sender.activated) {
    errors.push({ code: "SENDER_NOT_ACTIVATED", field: "amount_xrp", message: "Your wallet is not activated yet: it needs at least the base reserve before it can send." });
  } else if (amount > BigInt(sender.available_drops)) {
    errors.push({ code: "INSUFFICIENT_FUNDS", field: "amount_xrp", message: `Not enough XRP: you can send up to ${xrpString(sender.available_drops)} XRP (the reserve of ${xrpString(sender.reserve_drops)} XRP stays locked).` });
  }
  const destFlags = Number(destination?.Flags || 0);
  if (!destination) {
    if (amount < reserveBase) {
      errors.push({ code: "DESTINATION_NOT_ACTIVATED", field: "amount_xrp", message: `The destination is not activated. The first payment to a new account must be at least ${xrpString(reserveBase)} XRP.` });
    } else {
      warnings.push({ code: "DESTINATION_NEW", message: `The destination account does not exist yet. This payment activates it; ${xrpString(reserveBase)} XRP of it stays locked as its reserve.` });
    }
  } else {
    if (destFlags & LSF_REQUIRE_DEST_TAG && tx.DestinationTag === undefined) {
      errors.push({ code: "DESTINATION_TAG_REQUIRED", field: "destination_tag", message: "The destination requires a destination tag (exchanges and custodial services use it to credit your account)." });
    }
    if (destFlags & LSF_DISALLOW_XRP) {
      warnings.push({ code: "DESTINATION_DISALLOWS_XRP", message: "The destination has asked not to receive XRP. Send only if you are sure." });
    }
    if (destFlags & LSF_DEPOSIT_AUTH && depositAuthorized === false) {
      errors.push({ code: "DESTINATION_DEPOSIT_AUTH", field: "destination", message: "The destination only accepts payments from accounts it has authorized." });
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    destination: { activated: !!destination, requires_tag: !!(destFlags & LSF_REQUIRE_DEST_TAG) },
    sender
  };
}

/**
 * Compare a ledger transaction (tx command result) with what the user approved.
 * Returns { state: "pending" | "success" | "failed" | "mismatch", code?, ledger_index?, delivered_drops? }.
 */
export function evaluateLedgerTx(result, expected) {
  if (!result) return { state: "pending" };
  const tx = result.tx_json || result;
  if (!result.validated) return { state: "pending" };
  const amount = ledgerAmount(tx); // API v2 gives DeliverMax instead of Amount
  const same = tx.TransactionType === "Payment"
    && tx.Account === expected.Account
    && tx.Destination === expected.Destination
    && typeof amount === "string" && amount === expected.Amount
    && (tx.DestinationTag ?? null) === (expected.DestinationTag ?? null)
    && !(Number(tx.Flags || 0) & TF_PARTIAL_PAYMENT);
  if (!same) return { state: "mismatch", code: "TX_MISMATCH" };
  const meta = result.meta || {};
  const code = String(meta.TransactionResult || "");
  if (code !== "tesSUCCESS") return { state: "failed", code, ledger_index: result.ledger_index ?? null };
  const delivered = meta.delivered_amount ?? meta.DeliveredAmount;
  if (typeof delivered === "string" && delivered !== expected.Amount) return { state: "mismatch", code: "DELIVERED_MISMATCH" };
  return { state: "success", ledger_index: result.ledger_index ?? null, delivered_drops: typeof delivered === "string" ? delivered : expected.Amount };
}

/** Look a hash up on the ledger and evaluate it. Unknown hash -> pending. */
export async function verifyPaymentOnLedger(hash, expected) {
  if (!/^[0-9A-F]{64}$/i.test(String(hash || ""))) return { state: "pending" };
  try {
    const res = await request({ command: "tx", transaction: String(hash).toUpperCase() });
    return evaluateLedgerTx(res.result, expected);
  } catch (err) {
    if (err?.data?.error === "txnNotFound") return { state: "pending" };
    throw err;
  }
}

/**
 * Fallback when a wallet never returned the hash (WalletConnect wallets differ, or the app restarted):
 * find a validated payment from the sender that matches the approved fields, sent after startLedger.
 */
export async function findMatchingPayment(expected, startLedger) {
  const res = await request({ command: "account_tx", account: expected.Account, ledger_index_min: startLedger ? Number(startLedger) : -1, ledger_index_max: -1, limit: 30, forward: false });
  for (const item of res.result?.transactions || []) {
    const tx = item.tx_json || item.tx;
    if (!tx) continue;
    const verdict = evaluateLedgerTx({ ...item, tx_json: tx, validated: item.validated }, expected);
    if (verdict.state === "success" || verdict.state === "failed") return { ...verdict, hash: item.hash || tx.hash };
  }
  return { state: "pending" };
}

/** Validated ledger index, used for expiry (LastLedgerSequence) checks. */
export async function validatedLedgerIndex() {
  const res = await request({ command: "ledger", ledger_index: "validated" });
  return Number(res.result?.ledger_index || 0) || null;
}

function amountView(amount) {
  if (typeof amount === "string") return { currency: "XRP", value: xrpString(amount), drops: amount };
  if (amount && typeof amount === "object" && amount.currency) {
    let currency = String(amount.currency);
    if (/^[0-9A-F]{40}$/i.test(currency)) {
      const text = Buffer.from(currency, "hex").toString("utf8").replace(/\0+$/g, "");
      if (/^[\x20-\x7e]{1,20}$/.test(text)) currency = text;
    }
    return { currency, value: String(amount.value), issuer: amount.issuer || null };
  }
  return null;
}

/** Map an account_tx entry to a history row for `account`, or null for anything that is not a payment touching it. */
export function historyEntry(item, account) {
  const tx = item?.tx_json || item?.tx;
  if (!tx || tx.TransactionType !== "Payment") return null;
  const outgoing = tx.Account === account;
  const incoming = tx.Destination === account;
  if (!outgoing && !incoming) return null;
  const meta = item.meta || {};
  const delivered = meta.delivered_amount ?? meta.DeliveredAmount ?? tx.DeliverMax ?? tx.Amount;
  const closeIso = item.close_time_iso || (tx.date != null ? new Date((Number(tx.date) + 946684800) * 1000).toISOString() : null);
  return {
    hash: item.hash || tx.hash || "",
    ledger_index: item.ledger_index ?? tx.ledger_index ?? null,
    date: closeIso,
    direction: outgoing && incoming ? "self" : outgoing ? "out" : "in",
    counterparty: outgoing ? tx.Destination : tx.Account,
    amount: amountView(delivered),
    destination_tag: tx.DestinationTag ?? null,
    memo: memoText(tx),
    fee_drops: outgoing ? String(tx.Fee || "") : null,
    result: String(meta.TransactionResult || ""),
    validated: item.validated !== false
  };
}

/**
 * What a transaction moved on `account`, per currency, without the network fee: { gave, got } (amount views), from
 * the balance changes in the metadata. A swap moves one currency out and one in.
 */
function movedBy(meta, account, feeDrops) {
  const sums = new Map();
  for (const entry of getBalanceChanges(meta) || []) {
    if (entry.account !== account) continue;
    for (const b of entry.balances || []) {
      const key = b.currency === "XRP" ? "XRP" : `${b.currency}/${b.issuer}`;
      sums.set(key, (sums.get(key) || 0n) + (toUnits(b.value) ?? 0n));
    }
  }
  if (sums.has("XRP")) sums.set("XRP", sums.get("XRP") + BigInt(feeDrops || 0));
  const view = (key, units) => {
    const value = fromUnits(units < 0n ? -units : units);
    if (key === "XRP") return amountView((units < 0n ? -units : units).toString()); // micro units of XRP = drops
    const [currency, issuer] = key.split("/");
    return { ...amountView({ currency, issuer, value }), value };
  };
  let gave = null;
  let got = null;
  for (const [key, units] of sums) {
    if (units < 0n && !gave) gave = view(key, units);
    if (units > 0n && !got) got = view(key, units);
  }
  return { gave, got };
}

/**
 * A swap of `account` as a history row: an own OfferCreate with tfFillOrKill (filled at once or not at all; with a
 * platform fee it is the inner part of a Batch, the fee shows as its own payment). Orders (without fill-or-kill)
 * stay in the order book's tabs. `gave`/`got`: what really moved; when it was not filled, what was asked.
 */
export function swapEntry(item, account) {
  const tx = item?.tx_json || item?.tx;
  if (!tx || tx.TransactionType !== "OfferCreate" || tx.Account !== account || !(Number(tx.Flags || 0) & TF_FILL_OR_KILL)) return null;
  const meta = item.meta || {};
  const result = String(meta.TransactionResult || "");
  const moved = result === "tesSUCCESS" ? movedBy(meta, account, tx.Fee) : { gave: null, got: null };
  const closeIso = item.close_time_iso || (tx.date != null ? new Date((Number(tx.date) + 946684800) * 1000).toISOString() : null);
  return {
    kind: "swap",
    hash: item.hash || tx.hash || "",
    ledger_index: item.ledger_index ?? tx.ledger_index ?? null,
    date: closeIso,
    direction: "swap",
    counterparty: null,
    amount: null,
    gave: moved.gave || amountView(tx.TakerGets),
    got: moved.got || amountView(tx.TakerPays),
    filled: result === "tesSUCCESS",
    destination_tag: null,
    memo: memoText(tx),
    fee_drops: String(tx.Fee || ""),
    result,
    validated: item.validated !== false
  };
}

/** Payments and swaps of an account, newest first. marker: opaque value from the previous page. */
export async function paymentHistory(account, { limit = 20, marker } = {}) {
  const payload = { command: "account_tx", account, ledger_index_min: -1, ledger_index_max: -1, limit: Math.min(Math.max(limit, 1), 50), forward: false };
  if (marker) payload.marker = marker;
  let res;
  try {
    res = await request(payload);
  } catch (err) {
    if (err?.data?.error === "actNotFound") return { entries: [], marker: null };
    throw err;
  }
  const entries = (res.result?.transactions || []).map((t) => historyEntry(t, account) || swapEntry(t, account)).filter(Boolean);
  return { entries, marker: res.result?.marker || null };
}

/** Text for a Receive QR code. Xaman and other XRPL wallets read "rAddress?dt=TAG". */
export function receiveUri(address, tag) {
  return tag === undefined || tag === null || tag === "" ? address : `${address}?dt=${tag}`;
}
