// Swap XRP <-> RLUSD (built in). One OfferCreate with tfSell | tfFillOrKill: it is filled completely at once
// at the approved price limit, or not at all (tecKILLED), and it never leaves an offer on the ledger.
// The quote comes from the node's `simulate` (order book and AMM pool together). Without `simulate` there is no swap:
// a home-made estimate could show the user a wrong amount.
// Optional platform fee (admin setting, default 0): a separate XRP Payment, signed together with the swap and submitted
// only after the swap succeeded (the Batch amendment is not active on mainnet, checked 2026-12-19).
// Amounts are handled as whole "micro units" (BigInt): drops for XRP, 0.000001 for RLUSD. Never floats.
import { getBalanceChanges, hashes, isValidClassicAddress } from "xrpl";
import { creditMemo } from "./memo.js";

export const TF_SELL = 0x00080000;
export const TF_FILL_OR_KILL = 0x00040000;
// Batch (amendment BatchV1_1, enabled on mainnet and testnet): swap + platform fee in one transaction, one signature.
export const TF_ALL_OR_NOTHING = 0x00010000;
export const TF_INNER_BATCH = 0x40000000;
const TF_FULLY_CANONICAL = 0x80000000;
export const DECIMALS = 6; // XRP drops and the RLUSD precision we work with
const UNIT = 10n ** BigInt(DECIMALS);
export const BPS = 10_000n;

export const DIRECTIONS = Object.freeze(["XRP_RLUSD", "RLUSD_XRP"]);
// Any token in its XRP pool (the AMM universe): buy = XRP in, sell = token in.
export const POOL_DIRECTIONS = Object.freeze(["XRP_TOKEN", "TOKEN_XRP"]);
/** A token/token pool (AMM universe): the user gives one of the pool's two tokens and gets the other one. */
export const PAIR_DIRECTION = "TOKEN_TOKEN";
export const TF_SET_NO_RIPPLE = 0x00020000;
/** Trust line limit for a line set up by a swap (the most a wallet can hold without changing it). */
export const TRUST_LIMIT = "1000000000000000";
const MAX_SIG_DIGITS = 15; // a token amount on the XRPL keeps 15 significant digits
// Slippage tolerance, chosen by the user with a slider: 0 to 10 % in steps of 0.1 %, default 0.5 %.
// It depends on the pool and the amount, so there is no admin setting for it.
export const DEFAULT_LIMIT_BPS = 50;
export const MAX_LIMIT_BPS = 1000;
export const LIMIT_STEP_BPS = 10;
export const ABS_MAX_FEE_BPS = 300; // platform fee: at most 3 %
export const QUOTE_TTL_MS = 30_000;
export const IMPACT_WARN_BPS = 100; // yellow above 1 %
export const IMPACT_CONFIRM_BPS = 500; // red above 5 %, the user must tick a box
const MAX_NETWORK_FEE_DROPS = 100_000n; // a wallet may raise the network fee, but not above 0.1 XRP

const RLUSD_CURRENCY = "524C555344000000000000000000000000000000";
/** RLUSD issuers, fixed in the code per network (SW-D5). Source: docs.ripple.com, RLUSD on the XRPL. */
export const RLUSD_ISSUERS = Object.freeze({
  mainnet: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De",
  testnet: "rQhWct2fv4Vc4KRjRgMrxa8xPN9Zx9iLKV"
});

/** The token side of the pair for a network, or null when swap is not offered there. */
export function rlusdFor(network) {
  const issuer = RLUSD_ISSUERS[String(network || "")];
  return issuer ? Object.freeze({ currency: RLUSD_CURRENCY, issuer }) : null;
}

// ---------- decimal helpers ----------

/** "12.5", "-0.000001", "1.5e-7" -> whole micro units, cut toward zero. Returns null for anything else. */
export function toUnits(value, decimals = DECIMALS) {
  const s = String(value ?? "").trim();
  const m = /^(-)?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) return null;
  const [, minus, int, frac = "", exp = "0"] = m;
  const digits = int + frac;
  const want = int.length + Number(exp) + decimals; // digits that stay in front of the cut
  let units;
  if (want <= 0) units = 0n;
  else if (want >= digits.length) units = BigInt(digits + "0".repeat(want - digits.length));
  else units = BigInt(digits.slice(0, want));
  return minus && units !== 0n ? -units : units;
}

/** Whole micro units -> "12.5" (no trailing zeros). */
export function fromUnits(units, decimals = DECIMALS) {
  const n = BigInt(units);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const base = 10n ** BigInt(decimals);
  const int = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${int}${frac ? "." + frac : ""}`;
}

const isXrpIn = (direction) => direction === "XRP_RLUSD" || direction === "XRP_TOKEN";
export const isPair = (direction) => direction === PAIR_DIRECTION;
/** What a swap gives and gets: a token, or null for XRP. pair: { give, get } tokens of a token/token swap. */
export function sidesOf({ direction, token, pair = null }) {
  if (isPair(direction)) return { give: pair.give, get: pair.get };
  return isXrpIn(direction) ? { give: null, get: token } : { give: token, get: null };
}
/** Display name of a token: its code (a 40-hex code as text when it is readable). */
export function tokenName(token) {
  if (!token) return "RLUSD";
  if (token.code) return token.code;
  const c = String(token.currency || "");
  if (/^[0-9A-F]{40}$/i.test(c)) {
    const text = Buffer.from(c, "hex").toString("latin1").replace(/\0+$/, "");
    return /^[\x20-\x7e]{1,20}$/.test(text) ? text : `${c.slice(0, 8)}…`;
  }
  return c;
}

// ---------- input ----------

/**
 * Check the form input. Returns { direction, amount_units, limit_bps } or { error, field }.
 * amount_units: what the user gives, in drops (XRP) or micro RLUSD.
 */
export function parseSwapRequest(body, { maxXrpDrops = null, pool = false, pair = false } = {}) {
  const direction = String(body?.direction || "");
  const allowed = pair ? [PAIR_DIRECTION] : pool ? POOL_DIRECTIONS : DIRECTIONS;
  if (!allowed.includes(direction)) return { error: `direction must be ${allowed.join(" or ")}`, field: "direction" };
  const amount = String(body?.amount ?? "").trim();
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(amount)) return { error: "amount must be a positive number with up to 6 decimals", field: "amount" };
  const units = toUnits(amount);
  if (!units || units <= 0n) return { error: "amount must be more than 0", field: "amount" };
  if (isXrpIn(direction) && maxXrpDrops !== null && units > BigInt(maxXrpDrops)) {
    return { error: `amount is above the limit of ${fromUnits(maxXrpDrops)} XRP per swap`, field: "amount" };
  }
  const raw = body?.limit_bps === undefined || body?.limit_bps === "" ? DEFAULT_LIMIT_BPS : Number(body.limit_bps);
  if (!Number.isInteger(raw) || raw < 0 || raw > MAX_LIMIT_BPS) {
    return { error: `slippage must be between 0 % and ${MAX_LIMIT_BPS / 100} %`, field: "limit_bps" };
  }
  return { direction, amount_units: units, limit_bps: raw };
}

// ---------- fee and price limit ----------

/** Platform fee in drops. XRP -> RLUSD: share of what the user gives. RLUSD -> XRP: share of the expected XRP. */
export function platformFeeDrops({ direction, amountUnits, expectedOutUnits = 0n, feeBps = 0, giveXrpDrops = 0n }) {
  const bps = BigInt(Math.max(0, Math.min(Number(feeBps) || 0, ABS_MAX_FEE_BPS)));
  if (bps === 0n) return 0n;
  // Token -> token: a share of the XRP value of what the user gives, paid in XRP (nobody needs a trust line for it).
  const base = isPair(direction) ? BigInt(giveXrpDrops) : isXrpIn(direction) ? BigInt(amountUnits) : BigInt(expectedOutUnits);
  return (base * bps) / BPS;
}

/** XRP -> RLUSD with a fee: the user's amount covers swap + fee, so the swap itself gets amount - fee. */
export function swapInputUnits({ direction, amountUnits, feeBps = 0 }) {
  if (!isXrpIn(direction)) return BigInt(amountUnits);
  return BigInt(amountUnits) - platformFeeDrops({ direction, amountUnits, feeBps });
}

/** Least amount the user accepts: expected minus the price limit, rounded down. */
export function minOutUnits(expectedOutUnits, limitBps) {
  return (BigInt(expectedOutUnits) * (BPS - BigInt(limitBps))) / BPS;
}

/** Price impact in basis points: how much worse the swap is than the market price (RLUSD per XRP). */
export function priceImpactBps({ direction, inUnits, outUnits, marketPrice }) {
  const price = Number(marketPrice);
  if (!(price > 0) || !(Number(inUnits) > 0) || !(Number(outUnits) > 0)) return null;
  // Token -> token: marketPrice is what one given token is worth in the other one (the pool's price).
  const fair = isXrpIn(direction) || isPair(direction) ? (Number(inUnits) * price) : (Number(inUnits) / price);
  const impact = ((fair - Number(outUnits)) / fair) * 10_000;
  return Math.max(0, Math.round(impact));
}

// ---------- transactions ----------

/** A token amount as the ledger keeps it: at most 15 significant digits, cut toward zero. */
export function tokenValue(units) {
  const v = fromUnits(units);
  const digits = v.replace("-", "").replace(".", "").replace(/^0+/, "");
  if (digits.length <= MAX_SIG_DIGITS) return v;
  const [int, frac = ""] = v.split(".");
  const intDigits = int.replace(/^-?0*/, "").length;
  if (intDigits >= MAX_SIG_DIGITS) return int.slice(0, int.length - (intDigits - MAX_SIG_DIGITS)) + "0".repeat(intDigits - MAX_SIG_DIGITS);
  const keep = intDigits ? MAX_SIG_DIGITS - intDigits : MAX_SIG_DIGITS + (frac.length - frac.replace(/^0+/, "").length);
  return `${int}.${frac.slice(0, keep)}`.replace(/\.?0+$/, "") || "0";
}
const amountOf = (isXrp, units, token) => (isXrp ? BigInt(units).toString() : { currency: token.currency, issuer: token.issuer, value: tokenValue(units) });

/**
 * The swap: sell exactly `inUnits`, get at least `minOut`. route: { paths, out_units } of a route swap (token -> token
 * through the paths the ledger found): then a Payment to the user's own account (routeTx) instead of an offer.
 */
export function swapTx({ account, direction, inUnits, minOut, token, pair = null, route = null }) {
  if (route) return routeTx({ account, pair, inUnits, outUnits: route.out_units, minOut, paths: route.paths });
  const s = sidesOf({ direction, token, pair });
  return {
    TransactionType: "OfferCreate",
    Account: account,
    TakerGets: amountOf(!s.give, inUnits, s.give),
    TakerPays: amountOf(!s.get, minOut, s.get),
    Flags: TF_SELL | TF_FILL_OR_KILL,
    Memos: [creditMemo("Swapped")]
  };
}

/**
 * Two steps through XRP (Sprint 13, RS-117), for a token -> token swap that one fill-or-kill offer can't fill with a
 * price limit: sell exactly `inUnits` of the given token for at least `xrpUnits` drops, then sell exactly those
 * `xrpUnits` drops for at least `minOut` of the bought token. Both are fill-or-kill offers and go into ONE Batch with
 * tfAllOrNothing, so the ledger applies both or neither. The second step sells only the XRP the first one surely
 * brings: what the first step gets above that stays in the wallet.
 */
export function stepsTx({ account, pair, inUnits, xrpUnits, minOut }) {
  return [
    swapTx({ account, direction: "TOKEN_XRP", inUnits, minOut: xrpUnits, token: pair.give }),
    swapTx({ account, direction: "XRP_TOKEN", inUnits: xrpUnits, minOut, token: pair.get })
  ];
}

/** The platform fee: a plain XRP payment to the fee wallet. */
export function feeTx({ account, feeAccount, feeTag = null, feeDrops }) {
  const tx = { TransactionType: "Payment", Account: account, Destination: feeAccount, Amount: BigInt(feeDrops).toString(), Memos: [creditMemo("Paid swap fee")] };
  if (feeTag !== null && feeTag !== undefined && feeTag !== "") tx.DestinationTag = Number(feeTag);
  return tx;
}

const SWAP_KEYS = new Set(["TransactionType", "Account", "TakerGets", "TakerPays", "Flags", "Memos",
  "Fee", "Sequence", "LastLedgerSequence", "SigningPubKey", "TxnSignature", "NetworkID", "hash"]);
const FEE_KEYS = new Set(["TransactionType", "Account", "Destination", "DestinationTag", "Amount", "Flags", "Memos",
  "Fee", "Sequence", "LastLedgerSequence", "SigningPubKey", "TxnSignature", "NetworkID", "hash"]);

/**
 * The amount of a Payment read from the ledger. In API version 2 the node gives it as DeliverMax and leaves Amount out;
 * version 1 gives both. Both present but different: null (never counts as a match).
 */
export function ledgerAmount(tx) {
  if (!tx) return null;
  const a = tx.Amount, d = tx.DeliverMax;
  if (a !== undefined && d !== undefined) return JSON.stringify(a) === JSON.stringify(d) ? a : null;
  return a ?? d ?? null;
}

const sameAmount = (a, b) => {
  if (typeof a === "string" || typeof b === "string") return typeof a === "string" && typeof b === "string" && BigInt(a) === BigInt(b);
  return !!a && !!b && a.currency === b.currency && a.issuer === b.issuer && toUnits(a.value) === toUnits(b.value) && toUnits(a.value) !== null;
};
const plainFlags = (v) => (Number(v || 0) & ~TF_FULLY_CANONICAL) >>> 0;
const feeOk = (tx) => tx.Fee === undefined || (/^\d{1,9}$/.test(String(tx.Fee)) && BigInt(tx.Fee) <= MAX_NETWORK_FEE_DROPS);
const fixedOk = (tx, expected) => ["Sequence", "LastLedgerSequence"].every((k) => expected[k] === undefined || Number(tx[k]) === Number(expected[k]));
/** Shared with Liquidity (src/xrpl/liquidity.js): the same network fee cap and fixed fields. */
export { plainFlags, feeOk, fixedOk };

/** The essentials of the approved swap: account, both amounts, flags. Used to read the ledger, like Send does. */
export function sameSwap(tx, expected) {
  if (expected?.TransactionType === "Payment") return sameRoute(tx, expected);
  return !!tx && !!expected && tx.TransactionType === "OfferCreate" && !tx.OfferSequence && tx.Account === expected.Account
    && sameAmount(tx.TakerGets, expected.TakerGets) && sameAmount(tx.TakerPays, expected.TakerPays) && plainFlags(tx.Flags) === plainFlags(expected.Flags);
}

/** Before signing: a prepared or signed transaction is exactly the approved swap, with no other field. */
export function swapInScope(tx, expected) {
  if (expected?.TransactionType === "Payment") return routeInScope(tx, expected);
  if (!tx || !expected || !Object.keys(tx).every((k) => SWAP_KEYS.has(k))) return false;
  return sameSwap(tx, expected) && feeOk(tx) && fixedOk(tx, expected);
}

/** A prepared or signed transaction is still exactly the approved fee payment. */
export function feeInScope(tx, expected) {
  if (!tx || !expected || tx.TransactionType !== "Payment") return false;
  if (!Object.keys(tx).every((k) => FEE_KEYS.has(k))) return false;
  return tx.Account === expected.Account && tx.Destination === expected.Destination && typeof tx.Amount === "string" && sameAmount(tx.Amount, expected.Amount)
    && Number(tx.DestinationTag ?? -1) === Number(expected.DestinationTag ?? -1) && plainFlags(tx.Flags) === 0 && feeOk(tx) && fixedOk(tx, expected);
}

const BATCH_KEYS = new Set(["TransactionType", "Account", "Flags", "RawTransactions", "Fee", "Sequence", "LastLedgerSequence",
  "SigningPubKey", "TxnSignature", "NetworkID", "hash"]);
const asInner = (tx) => ({ ...tx, Flags: ((Number(tx.Flags) || 0) | TF_INNER_BATCH) >>> 0, Fee: "0", SigningPubKey: "" });
const isInner = (t) => !!t && (Number(t.Flags || 0) & TF_INNER_BATCH) !== 0 && String(t.Fee) === "0" && (t.SigningPubKey ?? "") === "" && !t.TxnSignature && !t.Signers;
const withoutInnerFlag = (t) => ({ ...t, Flags: (Number(t.Flags || 0) & ~TF_INNER_BATCH) >>> 0 });

/** A new trust line for the token the swap buys (no rippling, the usual wallet setting). */
export function trustTx({ account, token }) {
  return { TransactionType: "TrustSet", Account: account, LimitAmount: { currency: token.currency, issuer: token.issuer, value: TRUST_LIMIT }, Flags: TF_SET_NO_RIPPLE, Memos: [creditMemo("Set trust line")] };
}

/**
 * Swap with a new trust line and/or the platform fee as ONE transaction: a Batch with tfAllOrNothing, in the order
 * trust line, swap (a swap in two steps: both offers), fee. The ledger applies all or nothing, so the fee is paid and the trust line is set only when
 * the swap goes through (a swap that is not filled is tecKILLED, and then nothing is applied).
 */
export function batchTx({ swap, swap2 = null, fee = null, trust = null }) {
  const raw = [trust, swap, swap2, fee].filter(Boolean).map((t) => ({ RawTransaction: asInner(t) }));
  return { TransactionType: "Batch", Account: swap.Account, Flags: TF_ALL_OR_NOTHING, RawTransactions: raw };
}

/**
 * Trust line (or null), swap, second step (or null) and fee payment (or null) inside a Batch, or null when the Batch is
 * not exactly that.
 */
export function batchParts(tx) {
  if (!tx || tx.TransactionType !== "Batch" || plainFlags(tx.Flags) !== TF_ALL_OR_NOTHING) return null;
  const raw = (Array.isArray(tx.RawTransactions) ? tx.RawTransactions : []).map((r) => r?.RawTransaction);
  if (raw.length < 2 || raw.length > 4 || !raw.every(isInner) || raw.some((r) => r.Account !== tx.Account)) return null;
  const list = [...raw];
  const trust = list[0]?.TransactionType === "TrustSet" ? list.shift() : null;
  const swap = list.shift();
  const swap2 = swap?.TransactionType === "OfferCreate" && list[0]?.TransactionType === "OfferCreate" ? list.shift() : null;
  const fee = list[0]?.TransactionType === "Payment" ? list.shift() : null;
  // The swap: an offer, or a route swap (a Payment to the account itself; the fee payment goes to another account).
  const swapOk = swap?.TransactionType === "OfferCreate" || (swap?.TransactionType === "Payment" && swap.Destination === tx.Account);
  // Two steps: the first sells a token for XRP, the second sells at most the XRP the first one surely brings.
  const stepsOk = !swap2 || (typeof swap.TakerPays === "string" && typeof swap.TakerGets === "object" && typeof swap2.TakerGets === "string"
    && typeof swap2.TakerPays === "object" && /^\d+$/.test(swap.TakerPays) && /^\d+$/.test(swap2.TakerGets) && BigInt(swap2.TakerGets) <= BigInt(swap.TakerPays));
  if (list.length || !swapOk || !stepsOk || (fee && fee.Destination === tx.Account) || (!trust && !fee && !swap2)) return null;
  return { trust, swap, swap2, fee };
}

const TRUST_KEYS = new Set(["TransactionType", "Account", "LimitAmount", "Flags", "Memos", "Fee", "Sequence", "LastLedgerSequence",
  "SigningPubKey", "TxnSignature", "NetworkID", "hash"]);
const sameTrust = (tx, expected) => !!tx && !!expected && tx.TransactionType === "TrustSet" && tx.Account === expected.Account
  && sameAmount(tx.LimitAmount, expected.LimitAmount) && plainFlags(withoutInnerFlag(tx).Flags) === plainFlags(withoutInnerFlag(expected).Flags);
const trustInScope = (tx, expected) => !!tx && Object.keys(tx).every((k) => TRUST_KEYS.has(k)) && sameTrust(tx, expected) && fixedOk(tx, expected);

const sameFee = (tx, expected) => tx.Account === expected.Account && tx.Destination === expected.Destination && typeof ledgerAmount(tx) === "string"
  && sameAmount(ledgerAmount(tx), expected.Amount) && Number(tx.DestinationTag ?? -1) === Number(expected.DestinationTag ?? -1)
  && plainFlags(withoutInnerFlag(tx).Flags) === 0;

const bothOrNone = (a, b, same) => (a ? !!b && same(a, b) : !b);

/** Reading the ledger: the Batch holds the approved trust line, swap and fee payment. */
export function sameBatch(tx, expected) {
  const a = batchParts(tx);
  const b = batchParts(expected);
  return !!a && !!b && tx.Account === expected.Account && sameSwap(a.swap, b.swap) && bothOrNone(a.swap2, b.swap2, sameSwap)
    && bothOrNone(a.fee, b.fee, sameFee) && bothOrNone(a.trust, b.trust, sameTrust);
}

/** Before signing: exactly the approved Batch, with no other field inside or outside. */
export function batchInScope(tx, expected) {
  if (!tx || !expected || !Object.keys(tx).every((k) => BATCH_KEYS.has(k))) return false;
  const a = batchParts(tx);
  const b = batchParts(expected);
  if (!a || !b || tx.Account !== expected.Account) return false;
  return swapInScope(a.swap, b.swap) && bothOrNone(a.swap2, b.swap2, swapInScope) && bothOrNone(a.fee, b.fee, (x, y) => feeInScope(withoutInnerFlag(x), withoutInnerFlag(y)))
    && bothOrNone(a.trust, b.trust, trustInScope) && feeOk(tx) && fixedOk(tx, expected);
}

/** Ids of the inner trust line, swap, second step and fee payment (known before signing: inner transactions carry no signature). */
export function innerHashes(tx) {
  const p = batchParts(tx);
  const id = (t) => (t ? hashes.hashSignedTx(t) : null);
  return p ? { trust: id(p.trust), swap: id(p.swap), swap2: id(p.swap2), fee: id(p.fee) } : null;
}

// ---------- reading results ----------

/** What the account gave and got in a (simulated or validated) swap, without the network fee. */
export function swapChanges(meta, { account, direction, token, pair = null, networkFeeDrops = 0n }) {
  const s = sidesOf({ direction, token, pair });
  const same = (b, t) => (t ? b.currency === t.currency && b.issuer === t.issuer : b.currency === "XRP");
  let give = 0n;
  let get = 0n;
  for (const entry of getBalanceChanges(meta) || []) {
    if (entry.account !== account) continue;
    for (const b of entry.balances || []) {
      if (same(b, s.give)) give += toUnits(b.value) ?? 0n;
      else if (same(b, s.get)) get += toUnits(b.value) ?? 0n;
    }
  }
  // the network fee is not part of the swap
  if (!s.give) give += BigInt(networkFeeDrops);
  if (!s.get) get += BigInt(networkFeeDrops);
  return { in_units: -give, out_units: get };
}

/**
 * Quote from a `simulate` answer of the swap with a tiny minimum. Returns { expected_out_units } or { error, code }.
 */
export function quoteFromSimulation(result, { account, direction, token, pair = null }) {
  const code = String(result?.engine_result || result?.meta?.TransactionResult || "");
  const named = pair ? pair.get : token; // the token named in the messages below: the one the swap buys
  if (KILLED_CODES.has(code)) return { code: "NO_LIQUIDITY", error: "Not enough on the market for this amount right now." };
  if (code === "tecUNFUNDED_OFFER" || code === "tecUNFUNDED_PAYMENT") return { code: "INSUFFICIENT_FUNDS", error: "Your account doesn't hold enough for this swap." };
  if (code === "tecINSUF_RESERVE_OFFER" || code === "tecINSUF_RESERVE_LINE") return { code: "RESERVE", error: `Not enough XRP for the reserve of a new ${tokenName(named)} trust line.` };
  if (code === "tecFROZEN") return { code: "FROZEN", error: pair ? "One of the two tokens is frozen by its issuer." : `Your ${tokenName(named)} is frozen by its issuer.` };
  if (code === "tecNO_LINE" || code === "tecNO_AUTH" || code === "tecNO_LINE_INSUF_RESERVE") return { code: "TRUST_LINE", error: `The issuer of ${tokenName(named)} must approve your trust line first, or the reserve for it is missing.` };
  if (code !== "tesSUCCESS") return { code: code || "SIMULATE_FAILED", error: `The ledger would refuse this swap (${code || "no answer"}).` };
  const fee = BigInt(result?.tx_json?.Fee || 0);
  const ch = swapChanges(result.meta, { account, direction, token, pair, networkFeeDrops: fee });
  if (ch.out_units <= 0n) return { code: "NO_LIQUIDITY", error: "Not enough on the market for this amount right now." };
  return { expected_out_units: ch.out_units, spent_units: ch.in_units };
}

/**
 * Results that mean "the price moved, nothing was swapped": a fill-or-kill offer that could not be filled, or a route
 * swap that would deliver less than its least amount (tecPATH_PARTIAL) or found no route any more (tecPATH_DRY).
 */
export const KILLED_CODES = new Set(["tecKILLED", "tecPATH_PARTIAL", "tecPATH_DRY"]);

/** A validated swap: success (with what really moved), killed (price moved), failed, mismatch or pending. */
export function evaluateSwap(result, expected, { direction, token, pair = null }) {
  if (!result?.validated) return { state: "pending" };
  const tx = result.tx_json || result.tx || result;
  if (!sameSwap(tx, expected)) return { state: "mismatch", code: "TX_MISMATCH" };
  const code = String(result.meta?.TransactionResult || "");
  const ledger_index = result.ledger_index ?? null;
  if (KILLED_CODES.has(code)) return { state: "killed", code, ledger_index };
  if (code !== "tesSUCCESS") return { state: "failed", code, ledger_index };
  const ch = swapChanges(result.meta, { account: expected.Account, direction, token, pair, networkFeeDrops: BigInt(tx.Fee || 0) });
  return { state: "success", ledger_index, in_units: ch.in_units, out_units: ch.out_units };
}

// ---------- checks before signing ----------

const LSF_GLOBAL_FREEZE = 0x00400000; // AccountRoot flag of the issuer
const LSF_REQUIRE_AUTH = 0x00040000; // the issuer approves each trust line

/** The user's RLUSD trust line from account_lines (or null): balance in micro units and frozen state. */
export function tokenLine(lines, token) {
  const l = (lines || []).find((x) => x.account === token.issuer && x.currency === token.currency);
  if (!l) return null;
  return { balance_units: toUnits(l.balance) ?? 0n, frozen: !!(l.freeze_peer || l.deep_freeze_peer), limit: l.limit };
}

/**
 * Everything we know before signing -> { errors, warnings }. Pure, so it can be tested without a node.
 * summary: accountSummary() of the user. line: tokenLine() or null. reserveInc: drops per owned object.
 */
export function evaluateSwapCheck({ direction, amountUnits, summary, line, issuerFlags = 0, reserveInc, impactBps = null, impactConfirmed = false, token = null }) {
  const name = tokenName(token);
  const errors = [];
  const warnings = [];
  if (!summary?.activated) {
    errors.push({ code: "NOT_ACTIVATED", field: "amount", message: "Your wallet is not activated yet: it needs at least the base reserve before it can swap." });
    return { errors, warnings };
  }
  const available = BigInt(summary.available_drops);
  if (isXrpIn(direction)) {
    const newLine = line ? 0n : BigInt(reserveInc);
    if (BigInt(amountUnits) + newLine > available) {
      const can = available - newLine > 0n ? available - newLine : 0n;
      errors.push({ code: "INSUFFICIENT_XRP", field: "amount", message: `Not enough XRP: you can swap up to ${fromUnits(can)} XRP${newLine ? ` (0.2 XRP more stay locked for your new ${name} trust line)` : ""}.` });
    }
  } else {
    const have = line ? line.balance_units : 0n;
    if (BigInt(amountUnits) > have) errors.push({ code: "INSUFFICIENT_RLUSD", field: "amount", message: `Not enough ${name}: you have ${fromUnits(have > 0n ? have : 0n)} ${name}.` });
    if (available <= 0n) errors.push({ code: "NO_XRP_FOR_FEE", field: "amount", message: "You need a little XRP above the reserve for the network fee." });
  }
  if (!line && isXrpIn(direction) && (Number(issuerFlags) & LSF_REQUIRE_AUTH)) errors.push({ code: "TRUST_LINE", field: "amount", message: `The issuer of ${name} approves every trust line itself. Ask the issuer first, then swap.` });
  if (line?.frozen || (Number(issuerFlags) & LSF_GLOBAL_FREEZE)) errors.push({ code: "FROZEN", field: "amount", message: `Your ${name} is frozen by its issuer. Swaps are not possible at the moment.` });
  if (impactBps !== null && impactBps > IMPACT_CONFIRM_BPS && !impactConfirmed) {
    errors.push({ code: "IMPACT_CONFIRM", field: "impact", message: `This swap moves the price by ${(impactBps / 100).toFixed(2)} %. Tick the box to confirm.` });
  } else if (impactBps !== null && impactBps > IMPACT_WARN_BPS) {
    warnings.push({ code: "IMPACT", message: `This swap moves the price by ${(impactBps / 100).toFixed(2)} %.` });
  }
  return { errors, warnings };
}

/**
 * Token -> token (a token/token pool): what we know before signing -> { errors, warnings }. Pure.
 * give/get: { token, line: tokenLine() or null, issuerFlags }. feeDrops: the platform fee, paid in XRP.
 */
export function evaluatePairCheck({ amountUnits, summary, give, get, reserveInc, feeDrops = 0n, impactBps = null, impactConfirmed = false }) {
  const [gName, tName] = [tokenName(give.token), tokenName(get.token)];
  const errors = [];
  const warnings = [];
  if (!summary?.activated) {
    errors.push({ code: "NOT_ACTIVATED", field: "amount", message: "Your wallet is not activated yet: it needs at least the base reserve before it can swap." });
    return { errors, warnings };
  }
  const have = give.line ? give.line.balance_units : 0n;
  if (BigInt(amountUnits) > have) errors.push({ code: "INSUFFICIENT_TOKEN", field: "amount", message: `Not enough ${gName}: you have ${fromUnits(have > 0n ? have : 0n)} ${gName}.` });
  // XRP is still needed: the network fee, the platform fee and the reserve of a new trust line for the token bought.
  const available = BigInt(summary.available_drops);
  const newLine = get.line ? 0n : BigInt(reserveInc);
  const needXrp = BigInt(feeDrops) + newLine;
  if (available <= 0n || needXrp >= available) {
    const parts = [BigInt(feeDrops) > 0n ? `${fromUnits(feeDrops)} XRP platform fee` : null, newLine ? `${fromUnits(newLine)} XRP reserve for your new ${tName} trust line` : null, "the network fee"].filter(Boolean);
    errors.push({ code: "INSUFFICIENT_XRP", field: "amount", message: `Not enough XRP above your reserve: this swap needs ${parts.join(", ")}.` });
  }
  if (!get.line && (Number(get.issuerFlags) & LSF_REQUIRE_AUTH)) errors.push({ code: "TRUST_LINE", field: "amount", message: `The issuer of ${tName} approves every trust line itself. Ask the issuer first, then swap.` });
  for (const [side, name] of [[give, gName], [get, tName]]) {
    if (side.line?.frozen || (Number(side.issuerFlags) & LSF_GLOBAL_FREEZE)) errors.push({ code: "FROZEN", field: "amount", message: `${name} is frozen by its issuer for your account. Swaps are not possible at the moment.` });
  }
  if (impactBps !== null && impactBps > IMPACT_CONFIRM_BPS && !impactConfirmed) {
    errors.push({ code: "IMPACT_CONFIRM", field: "impact", message: `This swap moves the price by ${(impactBps / 100).toFixed(2)} %. Tick the box to confirm.` });
  } else if (impactBps !== null && impactBps > IMPACT_WARN_BPS) {
    warnings.push({ code: "IMPACT", message: `This swap moves the price by ${(impactBps / 100).toFixed(2)} %.` });
  }
  return { errors, warnings };
}

/** Settings for the fee are usable: 0, or a valid address that isn't the user's own. */
export function feeConfig({ feeBps, feeAccount, feeTag }) {
  const bps = Number(feeBps) || 0;
  if (bps <= 0) return { bps: 0, account: null, tag: null };
  if (bps > ABS_MAX_FEE_BPS) return { error: `the platform fee can be at most ${ABS_MAX_FEE_BPS / 100} %` };
  if (!isValidClassicAddress(String(feeAccount || ""))) return { error: "a platform fee needs a valid fee wallet address" };
  const tag = feeTag === "" || feeTag === null || feeTag === undefined ? null : Number(feeTag);
  if (tag !== null && !(Number.isInteger(tag) && tag >= 0 && tag <= 4294967295)) return { error: "the fee wallet's destination tag must be a whole number" };
  return { bps, account: String(feeAccount), tag };
}

// ---------- quote ----------

const NO_SIMULATE = new Set(["unknownCmd", "notSupported", "noPermission", "forbidden"]);

/**
 * Exact quote from the node. `request` sends one command (src/xrpl/client.js request, or a fake in tests).
 * fee: feeConfig() result. Returns a quote object or { error, code }.
 */
export async function quoteSwap({ request, account, direction, amountUnits, limitBps, token, pair = null, fee = { bps: 0 }, marketPrice = null, giveXrpPerToken = null }) {
  const inUnits = swapInputUnits({ direction, amountUnits, feeBps: fee.bps });
  if (inUnits <= 0n) return { code: "TOO_SMALL", error: "The amount is too small for a swap." };
  const probe = swapTx({ account, direction, inUnits, minOut: 1n, token, pair }); // tiny minimum: shows the market result
  let res;
  try {
    // An explicit network fee: without it the node may refuse when the open ledger is busy ("highFee").
    // The fee is taken out of the result again (swapChanges), so it doesn't change the quote.
    const fees = await request({ command: "fee" });
    const open = BigInt(fees?.result?.drops?.open_ledger_fee || fees?.drops?.open_ledger_fee || 12);
    if (open > MAX_NETWORK_FEE_DROPS) return { code: "NETWORK_BUSY", error: "The XRP Ledger is very busy right now. Please try again in a minute." };
    probe.Fee = (open > 12n ? open : 12n).toString();
    res = await request({ command: "simulate", tx_json: probe });
  } catch (err) {
    if (NO_SIMULATE.has(err?.data?.error)) return { code: "SIMULATE_UNSUPPORTED", error: "Swap is not available right now: the XRPL node can't calculate a swap in advance." };
    throw err;
  }
  const sim = quoteFromSimulation(res?.result ?? res, { account, direction, token, pair });
  if (sim.error) return sim;
  const expected = sim.expected_out_units;
  const min = minOutUnits(expected, limitBps);
  const fill = await limitCheck({ request, fee: probe.Fee, expected, limitBps, build: (m) => swapTx({ account, direction, inUnits, minOut: m, token, pair }) });
  if (isPair(direction)) return { ...pairQuote({ amountUnits, expected, limitBps, fee, marketPrice, giveXrpPerToken }), traded: tradedOf(res?.result?.meta ?? res?.meta), ...fill };
  const feeDrops = isXrpIn(direction) ? platformFeeDrops({ direction, amountUnits, feeBps: fee.bps }) : platformFeeDrops({ direction, amountUnits, expectedOutUnits: expected, feeBps: fee.bps });
  const xrpIn = isXrpIn(direction);
  return {
    direction,
    amount_units: BigInt(amountUnits), // what the user gives in total (XRP -> RLUSD: swap + fee)
    in_units: inUnits, // what the swap itself sells
    expected_out_units: expected,
    min_out_units: min,
    // what the user keeps after the platform fee (RLUSD -> XRP pays the fee from the XRP it gets)
    net_expected_units: xrpIn ? expected : expected - feeDrops,
    net_min_units: xrpIn ? min : min - feeDrops,
    fee_bps: fee.bps,
    fee_drops: feeDrops,
    limit_bps: limitBps,
    impact_bps: priceImpactBps({ direction, inUnits: Number(inUnits), outUnits: Number(expected), marketPrice }),
    price: xrpIn ? Number(expected) / Number(inUnits) : Number(inUnits) / Number(expected), // RLUSD per XRP
    traded: tradedOf(res?.result?.meta ?? res?.meta),
    ...fill
  };
}

/**
 * Quote of a token -> token swap in two steps through XRP (RS-117): each step is dry-run on its own with its real
 * limit (the node can't dry-run a whole Batch). The second step sells the first step's least XRP, so the dry run of
 * the second step needs that much spendable XRP in the wallet already; without it: INSUFFICIENT_FUNDS.
 * Returns { expected_out_units, xrp_units, xrp_expected_units, venues } or { error, code }.
 */
export async function quoteSteps({ request, account, amountUnits, limitBps, pair }) {
  const first = await quoteSwap({ request, account, direction: "TOKEN_XRP", amountUnits, limitBps, token: pair.give });
  if (first.error) return first;
  if (first.fills !== true) return { code: "STEP_KILLED", error: `${tokenName(pair.give)} → XRP can't be filled at this slippage.` };
  const xrp = first.min_out_units;
  const second = await quoteSwap({ request, account, direction: "XRP_TOKEN", amountUnits: xrp, limitBps, token: pair.get });
  if (second.error) return second;
  if (second.fills !== true) return { code: "STEP_KILLED", error: `XRP → ${tokenName(pair.get)} can't be filled at this slippage.` };
  const venues = [...new Set([...(first.traded?.venues || []), ...(second.traded?.venues || [])])];
  return { expected_out_units: second.expected_out_units, xrp_units: xrp, xrp_expected_units: first.expected_out_units, venues };
}

/**
 * The quote's own dry run uses a tiny minimum. This one dry-runs the offer that is really sent, with its minimum.
 * A fill-or-kill offer stops where the NEXT unit is worse than its limit price, so with a large price impact (for example
 * through two order books) it can be killed although the average price is well inside the slippage. Seen on 2026-12-26:
 * 10,000 ARMY → FUZZY got 73,430 FUZZY with no minimum and was killed with a minimum of 70,000.
 * Returns { fills: true | false | null (unknown), need_bps: the smallest slippage that fills, null if none up to 10 % }.
 */
export async function limitCheck({ request, fee, build, expected, limitBps }) {
  const run = async (bps) => {
    let r;
    try { r = await request({ command: "simulate", tx_json: { ...build(minOutUnits(expected, bps)), Fee: fee } }); } catch { return null; }
    const code = (r?.result ?? r)?.engine_result;
    return code === "tesSUCCESS" ? true : KILLED_CODES.has(code) ? false : null;
  };
  const fills = await run(limitBps);
  if (fills !== false) return { fills, need_bps: null };
  if (limitBps >= MAX_LIMIT_BPS || (await run(MAX_LIMIT_BPS)) !== true) return { fills: false, need_bps: null };
  let lo = limitBps, hi = MAX_LIMIT_BPS; // lo is killed, hi fills; steps of 0.1 % like the slider
  while (hi - lo > 10) {
    const mid = Math.max(lo + 10, Math.min(hi - 10, Math.round((lo + hi) / 20) * 10));
    if ((await run(mid)) === true) hi = mid; else lo = mid;
  }
  return { fills: false, need_bps: hi };
}

/**
 * The answer when the offer can't be filled at the chosen slippage. steps: [give, get] names of a token -> token swap
 * through XRP, for the hint to swap in two steps.
 */
export function limitError(q, steps = null) {
  if (q.need_bps) return { code: "LIMIT_TOO_TIGHT", field: "limit_bps", need_bps: q.need_bps, message: `At this slippage the XRP Ledger can't fill the whole amount at once: the price moves too much along the way. Set the slippage to at least ${q.need_bps / 100} % or swap a smaller amount.` };
  return { code: "LIMIT_TOO_TIGHT", field: "amount", need_bps: null, message: steps
    ? `The XRP Ledger can't fill this swap at once with a price limit right now, even at 10 % slippage (it would only go through without any protection). Swap in two steps instead: ${steps[0]} → XRP, then XRP → ${steps[1]}.`
    : "The XRP Ledger can't fill this amount at once, even at 10 % slippage. Swap a smaller amount." };
}

/**
 * Token -> token quote from what the swap gets (`expected`): the platform fee is paid in XRP, from the XRP value of what
 * the user gives. Shared by the pool swap, the offer through the ledger's XRP bridge and the route swap.
 */
export function pairQuote({ amountUnits, expected, limitBps, fee = { bps: 0 }, marketPrice = null, giveXrpPerToken = null }) {
  const direction = PAIR_DIRECTION;
  const inUnits = BigInt(amountUnits);
  const min = minOutUnits(expected, limitBps);
  const giveXrpDrops = BigInt(Math.floor(Number(amountUnits) * (Number(giveXrpPerToken) || 0)));
  const feeDrops = platformFeeDrops({ direction, amountUnits, feeBps: fee.bps, giveXrpDrops });
  return {
    direction,
    amount_units: inUnits,
    in_units: inUnits,
    expected_out_units: expected,
    min_out_units: min,
    net_expected_units: expected,
    net_min_units: min,
    give_xrp_drops: giveXrpDrops,
    fee_bps: fee.bps,
    fee_drops: feeDrops,
    limit_bps: limitBps,
    impact_bps: priceImpactBps({ direction, inUnits: Number(inUnits), outUnits: Number(expected), marketPrice }),
    price: Number(expected) / Number(inUnits) // tokens got per token given
  };
}

// ---------- route swaps (Sprint 13) ----------
// Any token for any other token, also without a pool that holds both: a Payment to the user's own account with the
// paths the node's path finding found (through XRP, other currencies, AMM pools and order books). The user pays at most
// SendMax (the amount typed), gets at least DeliverMin (tfPartialPayment: never less, the ledger refuses with
// tecPATH_PARTIAL). Paths come only from our own quote, never from the page.

export const TF_PARTIAL_PAYMENT = 0x00020000;
const MAX_PATHS = 6; // rippled takes at most 6 paths ...
const MAX_PATH_STEPS = 8; // ... of at most 8 steps each
const CURRENCY_RE = /^(?:[A-Za-z0-9?!@#$%^&*<>(){}[\]|]{3}|[0-9A-F]{40})$/;

/** A token from the page: { currency, issuer } with a valid code (not XRP) and issuer, or null. */
export function parseToken(t) {
  const currency = String(t?.currency || "");
  const issuer = String(t?.issuer || "");
  if (!CURRENCY_RE.test(currency) || currency.toUpperCase() === "XRP" || /^0{40}$/.test(currency)) return null;
  if (!isValidClassicAddress(issuer)) return null;
  return { currency: /^[0-9a-f]{40}$/i.test(currency) ? currency.toUpperCase() : currency, issuer };
}

/** Paths as the ledger takes them: only account, currency and issuer per step, limited in size. null when not valid. */
export function cleanPaths(paths) {
  if (!Array.isArray(paths) || paths.length > MAX_PATHS) return null;
  const out = [];
  for (const path of paths) {
    if (!Array.isArray(path) || !path.length || path.length > MAX_PATH_STEPS) return null;
    const steps = [];
    for (const st of path) {
      const step = {};
      if (st?.account !== undefined) { if (!isValidClassicAddress(String(st.account))) return null; step.account = String(st.account); }
      if (st?.currency !== undefined) { const c = String(st.currency); if (c !== "XRP" && !CURRENCY_RE.test(c)) return null; step.currency = c; }
      if (st?.issuer !== undefined) { if (!isValidClassicAddress(String(st.issuer))) return null; step.issuer = String(st.issuer); }
      if (!Object.keys(step).length) return null;
      steps.push(step);
    }
    out.push(steps);
  }
  return out;
}

/** The route swap: a Payment to the account itself, at most `inUnits` of the given token, at least `minOut` of the other. */
export function routeTx({ account, pair, inUnits, outUnits, minOut, paths }) {
  const tx = {
    TransactionType: "Payment",
    Account: account,
    Destination: account,
    Amount: amountOf(false, outUnits, pair.get),
    SendMax: amountOf(false, inUnits, pair.give),
    DeliverMin: amountOf(false, minOut, pair.get),
    Flags: TF_PARTIAL_PAYMENT,
    Memos: [creditMemo("Swapped")]
  };
  if (paths?.length) tx.Paths = paths;
  return tx;
}

const ROUTE_KEYS = new Set(["TransactionType", "Account", "Destination", "Amount", "DeliverMax", "SendMax", "DeliverMin", "Paths", "Flags", "Memos",
  "Fee", "Sequence", "LastLedgerSequence", "SigningPubKey", "TxnSignature", "NetworkID", "hash"]);
const samePaths = (a, b) => JSON.stringify(cleanPaths(a ?? []) ?? "x") === JSON.stringify(cleanPaths(b ?? []) ?? "y");

/** Reading the ledger: the approved route swap (to itself, same amounts, same paths, same flags). */
function sameRoute(tx, expected) {
  return !!tx && !!expected && tx.TransactionType === "Payment" && tx.Account === expected.Account && tx.Destination === expected.Account
    && tx.DestinationTag === undefined && sameAmount(ledgerAmount(tx), expected.Amount) && sameAmount(tx.SendMax, expected.SendMax)
    && sameAmount(tx.DeliverMin, expected.DeliverMin) && samePaths(tx.Paths, expected.Paths)
    && (plainFlags(tx.Flags) & ~TF_INNER_BATCH) === (plainFlags(expected.Flags) & ~TF_INNER_BATCH);
}

/** Before signing: exactly the approved route swap, no other field, and no step in the paths beyond what we found. */
function routeInScope(tx, expected) {
  if (!tx || !expected || !Object.keys(tx).every((k) => ROUTE_KEYS.has(k))) return false;
  if (tx.Paths !== undefined && JSON.stringify(cleanPaths(tx.Paths)) !== JSON.stringify(tx.Paths)) return false;
  return sameRoute(tx, expected) && feeOk(tx) && fixedOk(tx, expected);
}

const codeOf = (c) => tokenName({ currency: c });
/** What a path passes through, by name: ["FUZZY", "XRP", "RLUSD"]. The first path the ledger found. */
export function hopsOf(paths, pair) {
  const mid = [];
  for (const st of paths?.[0] || []) {
    if (st.currency === undefined) continue;
    const name = st.currency === "XRP" ? "XRP" : codeOf(st.currency);
    if (mid[mid.length - 1] !== name) mid.push(name);
  }
  const [g, t] = [tokenName(pair.give), tokenName(pair.get)];
  return [g, ...mid.filter((n, i) => !(i === 0 && n === g) && !(i === mid.length - 1 && n === t)), t];
}

/**
 * Where a (simulated) swap traded, read from the ledger entries it changed: venues "AMM" and/or "order book" (an AMM
 * pool trades through its own account, which carries an AMMID), and xrp: whether XRP moved on the way (an XRP pool's
 * balance or an offer for XRP), i.e. the ledger bridged through XRP.
 */
export function tradedOf(meta) {
  const v = new Set();
  let xrp = false;
  for (const n of meta?.AffectedNodes || []) {
    const e = n.ModifiedNode || n.DeletedNode;
    if (!e) continue;
    const f = e.FinalFields || {};
    if (e.LedgerEntryType === "AMM" || (e.LedgerEntryType === "AccountRoot" && f.AMMID)) {
      v.add("AMM");
      if (e.LedgerEntryType === "AccountRoot" && e.PreviousFields?.Balance !== undefined) xrp = true;
    }
    if (e.LedgerEntryType === "Offer") {
      v.add("order book");
      const x = { ...f, ...(e.PreviousFields || {}) };
      if (typeof x.TakerGets === "string" || typeof x.TakerPays === "string") xrp = true;
    }
  }
  return { venues: [...v], xrp };
}
export const venuesOf = (meta) => tradedOf(meta).venues;

/** The richest alternative of a ripple_path_find answer: { paths, out_units } or null. */
export function bestAlternative(result, pair) {
  let best = null;
  for (const a of result?.alternatives || []) {
    const d = a?.destination_amount;
    if (!d || typeof d !== "object" || d.currency !== pair.get.currency || d.issuer !== pair.get.issuer) continue;
    const out = toUnits(d.value);
    const paths = cleanPaths(a.paths_computed || []);
    if (!out || out <= 0n || !paths) continue;
    if (!best || out > best.out_units) best = { paths, out_units: out };
  }
  return best;
}

/** Network fee for a quote (`simulate` needs one: without it a busy node may refuse). null when the ledger is too busy. */
async function quoteFee(request) {
  const fees = await request({ command: "fee" });
  const open = BigInt(fees?.result?.drops?.open_ledger_fee || fees?.drops?.open_ledger_fee || 12);
  if (open > MAX_NETWORK_FEE_DROPS) return null;
  return (open > 12n ? open : 12n).toString();
}

/**
 * Route quote: the node's path finding for exactly `amountUnits` of the given token (send_max) and as much as possible
 * of the other one (destination_amount -1). receiver: the user, or the bought token's issuer when the user has no trust
 * line for it yet (path finding needs an account that can hold the token; the trust line is set in the same Batch).
 * With the user as receiver the route is simulated as well, for the exact amount. Returns
 * { expected_out_units, paths, hops, venues, simulated } or { error, code }.
 */
export async function quoteRoute({ request, account, receiver = account, amountUnits, pair }) {
  let found;
  try {
    found = (await request({
      command: "ripple_path_find",
      source_account: account,
      destination_account: receiver,
      destination_amount: { currency: pair.get.currency, issuer: pair.get.issuer, value: "-1" },
      send_max: amountOf(false, amountUnits, pair.give)
    }))?.result;
  } catch (err) {
    if (NO_SIMULATE.has(err?.data?.error) || err?.data?.error === "tooBusy") return { code: "ROUTE_UNSUPPORTED", error: "The XRPL node can't search routes right now." };
    throw err;
  }
  const best = bestAlternative(found, pair);
  if (!best) return { code: "NO_ROUTE", error: `The XRP Ledger found no route from ${tokenName(pair.give)} to ${tokenName(pair.get)} for this amount right now.` };
  const route = { paths: best.paths, hops: hopsOf(best.paths, pair), venues: [] };
  if (receiver !== account) return { ...route, expected_out_units: best.out_units, simulated: false };
  const fee = await quoteFee(request);
  if (!fee) return { code: "NETWORK_BUSY", error: "The XRP Ledger is very busy right now. Please try again in a minute." };
  const probe = { ...routeTx({ account, pair, inUnits: amountUnits, outUnits: best.out_units, minOut: 1n, paths: best.paths }), Fee: fee };
  let res;
  try {
    res = await request({ command: "simulate", tx_json: probe });
  } catch (err) {
    if (NO_SIMULATE.has(err?.data?.error)) return { ...route, expected_out_units: best.out_units, simulated: false };
    throw err;
  }
  const sim = quoteFromSimulation(res?.result ?? res, { account, direction: PAIR_DIRECTION, pair });
  if (sim.error) return sim;
  const meta = (res?.result ?? res)?.meta;
  return { ...route, venues: venuesOf(meta), expected_out_units: sim.expected_out_units, simulated: true };
}

/** A quote in the shape the page gets: plain strings, no BigInt. */
export function publicQuote(q) {
  if (isPair(q.direction)) {
    const [g, t] = [q.pair.give, q.pair.get];
    return {
      direction: q.direction,
      give: { amount: fromUnits(q.amount_units), currency: tokenName(g), issuer: g.issuer },
      get: { expected: fromUnits(q.net_expected_units), minimum: fromUnits(q.net_min_units > 0n ? q.net_min_units : 0n), currency: tokenName(t), issuer: t.issuer },
      pool: q.pool,
      route: q.via ? { via: q.via, hops: q.route?.hops || [tokenName(g), tokenName(t)], venues: q.route?.venues || [],
        ...(q.via === "STEPS" ? { xrp: fromUnits(BigInt(q.route.xrp_units)), xrp_kept_up_to: fromUnits(BigInt(q.route.xrp_expected_units) - BigInt(q.route.xrp_units)) } : {}) } : null,
      price_get_per_give: Number(q.price.toPrecision(8)),
      give_xrp: q.give_xrp_drops > 0n ? fromUnits(q.give_xrp_drops) : null,
      limit_bps: q.limit_bps,
      impact_bps: q.impact_bps,
      platform_fee: q.fee_drops > 0n ? { bps: q.fee_bps, xrp: fromUnits(q.fee_drops) } : null
    };
  }
  const xrpIn = isXrpIn(q.direction);
  const name = q.token_name || "RLUSD";
  const [inName, outName] = xrpIn ? ["XRP", name] : [name, "XRP"];
  return {
    direction: q.direction,
    give: { amount: fromUnits(q.amount_units), currency: inName },
    get: { expected: fromUnits(q.net_expected_units), minimum: fromUnits(q.net_min_units > 0n ? q.net_min_units : 0n), currency: outName },
    price_rlusd_per_xrp: Number(q.price.toFixed(6)),
    ...(q.pool ? { pool: q.pool, token: { currency: q.token.currency, issuer: q.token.issuer, name }, price_token_per_xrp: Number(q.price.toPrecision(8)) } : {}),
    limit_bps: q.limit_bps,
    impact_bps: q.impact_bps,
    platform_fee: q.fee_drops > 0n ? { bps: q.fee_bps, xrp: fromUnits(q.fee_drops) } : null
  };
}

// ---------- placed orders (limit orders) ----------
// An order is an OfferCreate WITHOUT fill-or-kill: what matches right away is filled, the rest stays on the ledger's
// exchange at the user's price until it is filled, expires or is canceled (OfferCancel). tfSell: the user gives
// exactly the amount and takes a better price if the market has one. No platform fee: an order fills later, when
// somebody takes it, and the fee could not travel with it.

export const ORDER_EXPIRY = Object.freeze({ none: 0, "1d": 86_400, "7d": 7 * 86_400, "30d": 30 * 86_400 });
const RIPPLE_EPOCH = 946_684_800;
const ORDER_KEYS = new Set([...SWAP_KEYS, "Expiration"]);
const CANCEL_KEYS = new Set(["TransactionType", "Account", "OfferSequence", "Flags", "Memos", "Fee", "Sequence",
  "LastLedgerSequence", "SigningPubKey", "TxnSignature", "NetworkID", "hash"]);

/**
 * The order form: direction, amount you give, price in RLUSD per XRP, how long it stays.
 * Returns { direction, in_units, out_units, price, expiry } or { error, field }.
 */
export function parseOrderRequest(body, { maxXrpDrops = null } = {}) {
  const direction = String(body?.direction || "");
  if (!DIRECTIONS.includes(direction)) return { error: "direction must be XRP_RLUSD or RLUSD_XRP", field: "direction" };
  const amount = String(body?.amount ?? "").trim();
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(amount)) return { error: "amount must be a positive number with up to 6 decimals", field: "amount" };
  const inUnits = toUnits(amount);
  if (!inUnits || inUnits <= 0n) return { error: "amount must be more than 0", field: "amount" };
  const price = String(body?.price ?? "").trim().replace(",", ".");
  if (!/^\d{1,6}(\.\d{1,6})?$/.test(price)) return { error: "price must be a number with up to 6 decimals (RLUSD per XRP)", field: "price" };
  const p = toUnits(price); // micro RLUSD per XRP
  if (!p || p <= 0n) return { error: "price must be more than 0", field: "price" };
  const expiry = String(body?.expiry || "none");
  if (!(expiry in ORDER_EXPIRY)) return { error: "valid for must be one of: until canceled, 1 day, 7 days, 30 days", field: "expiry" };
  // XRP -> RLUSD: drops x (micro RLUSD per XRP) / 1e6 = micro RLUSD. RLUSD -> XRP: micro RLUSD x 1e6 / price = drops.
  const outUnits = isXrpIn(direction) ? (inUnits * p) / 1_000_000n : (inUnits * 1_000_000n) / p;
  if (outUnits <= 0n) return { error: "the amount is too small for this price", field: "amount" };
  const xrpDrops = isXrpIn(direction) ? inUnits : outUnits;
  if (maxXrpDrops !== null && xrpDrops > BigInt(maxXrpDrops)) return { error: `amount is above the limit of ${fromUnits(maxXrpDrops)} XRP per order`, field: "amount" };
  return { direction, in_units: inUnits, out_units: outUnits, price: fromUnits(p), expiry };
}

const PRICE_SCALE = 10n ** 12n; // pool order prices: XRP per token, 12 decimals

/**
 * An order from a pool card: buy or sell `amount` tokens at `price` XRP per token (the way token prices are read).
 * Returns { direction, in_units, out_units, price, expiry, token_units, xrp_drops } or { error, field }.
 * Buy: give exactly the XRP (rounded up to a drop), get at least the tokens. Sell: give exactly the tokens, get at
 * least the XRP (rounded down to a drop).
 */
export function parsePoolOrder(body, { maxXrpDrops = null } = {}) {
  const side = String(body?.side || "");
  if (side !== "buy" && side !== "sell") return { error: "side must be buy or sell", field: "side" };
  const amount = String(body?.amount ?? "").trim().replace(",", ".");
  if (!/^\d{1,15}(\.\d{1,6})?$/.test(amount)) return { error: "amount must be a positive number with up to 6 decimals", field: "amount" };
  const tokenUnits = toUnits(amount);
  if (!tokenUnits || tokenUnits <= 0n) return { error: "amount must be more than 0", field: "amount" };
  const price = String(body?.price ?? "").trim().replace(",", ".");
  if (!/^\d{1,9}(\.\d{1,12})?$/.test(price)) return { error: "price must be a number of XRP per token, with up to 12 decimals", field: "price" };
  const p = toUnits(price, 12);
  if (!p || p <= 0n) return { error: "price must be more than 0", field: "price" };
  const expiry = String(body?.expiry || "none");
  if (!(expiry in ORDER_EXPIRY)) return { error: "valid for must be one of: until canceled, 1 day, 7 days, 30 days", field: "expiry" };
  const exact = tokenUnits * p; // drops x 1e12
  const drops = side === "buy" ? (exact + PRICE_SCALE - 1n) / PRICE_SCALE : exact / PRICE_SCALE;
  // At least 100 drops (0.0001 XRP): rounding to whole drops then moves the price by 1 % at most.
  if (exact < 100n * PRICE_SCALE) return { error: "the order is too small: it must be worth at least 0.0001 XRP", field: "amount" };
  if (maxXrpDrops !== null && drops > BigInt(maxXrpDrops)) return { error: `the order is above the limit of ${fromUnits(maxXrpDrops)} XRP per order`, field: "amount" };
  const buy = side === "buy";
  return { direction: buy ? "XRP_TOKEN" : "TOKEN_XRP", in_units: buy ? drops : tokenUnits, out_units: buy ? tokenUnits : drops, price: fromUnits(p, 12), expiry, token_units: tokenUnits, xrp_drops: drops };
}

/** The order as an OfferCreate (tfSell, no fill-or-kill). `expiration`: XRPL time (seconds since 2000) or null. */
export function orderTx({ account, direction, inUnits, outUnits, token, expiration = null }) {
  const xrpIn = isXrpIn(direction);
  const tx = { TransactionType: "OfferCreate", Account: account, TakerGets: amountOf(xrpIn, inUnits, token), TakerPays: amountOf(!xrpIn, outUnits, token), Flags: TF_SELL, Memos: [creditMemo("Placed order")] };
  if (expiration) tx.Expiration = expiration;
  return tx;
}

/** XRPL time for "valid for" (null = until canceled). */
export const orderExpiration = (expiry, now = Date.now()) => (ORDER_EXPIRY[expiry] ? Math.floor(now / 1000) - RIPPLE_EPOCH + ORDER_EXPIRY[expiry] : null);

const sameOrder = (tx, expected) => !!tx && !!expected && tx.TransactionType === "OfferCreate" && !tx.OfferSequence && tx.Account === expected.Account
  && sameAmount(tx.TakerGets, expected.TakerGets) && sameAmount(tx.TakerPays, expected.TakerPays) && plainFlags(tx.Flags) === plainFlags(expected.Flags)
  && plainFlags(tx.Flags) === TF_SELL && Number(tx.Expiration || 0) === Number(expected.Expiration || 0);

/** Before signing: exactly the approved order, nothing added (no replaced offer, no fill-or-kill change). */
export function orderInScope(tx, expected) {
  if (!tx || !expected || !Object.keys(tx).every((k) => ORDER_KEYS.has(k))) return false;
  return sameOrder(tx, expected) && feeOk(tx) && fixedOk(tx, expected);
}

/** Cancel one of the account's own offers. */
export const cancelTx = ({ account, offerSequence }) => ({ TransactionType: "OfferCancel", Account: account, OfferSequence: Number(offerSequence), Memos: [creditMemo("Canceled order")] });

const sameCancel = (tx, expected) => !!tx && tx.TransactionType === "OfferCancel" && tx.Account === expected.Account && Number(tx.OfferSequence) === Number(expected.OfferSequence) && plainFlags(tx.Flags) === 0;

export function cancelInScope(tx, expected) {
  if (!tx || !expected || !Object.keys(tx).every((k) => CANCEL_KEYS.has(k))) return false;
  return sameCancel(tx, expected) && feeOk(tx) && fixedOk(tx, expected);
}

/** Either kind of order transaction, checked before signing. */
export const orderActionInScope = (tx, expected) => (expected?.TransactionType === "OfferCancel" ? cancelInScope(tx, expected) : orderInScope(tx, expected));

/**
 * The ledger's answer for a placed order or a cancel. For an order: what was filled right away and whether the rest
 * is now open on the ledger (offer_sequence). States: pending | success | failed | mismatch.
 */
export function evaluateOrder(result, expected, { direction, token }) {
  if (!result?.validated) return { state: "pending" };
  const tx = result.tx_json || result.tx || result;
  const cancel = expected.TransactionType === "OfferCancel";
  if (cancel ? !sameCancel(tx, expected) : !sameOrder(tx, expected)) return { state: "mismatch", code: "TX_MISMATCH" };
  const code = String(result.meta?.TransactionResult || "");
  const ledger_index = result.ledger_index ?? null;
  if (code !== "tesSUCCESS") return { state: "failed", code, ledger_index };
  if (cancel) return { state: "success", ledger_index };
  const created = (result.meta?.AffectedNodes || []).find((n) => n.CreatedNode?.LedgerEntryType === "Offer" && n.CreatedNode?.NewFields?.Account === expected.Account);
  const ch = swapChanges(result.meta, { account: expected.Account, direction, token, networkFeeDrops: BigInt(tx.Fee || 0) });
  return { state: "success", ledger_index, open: !!created, offer_sequence: created ? Number(created.CreatedNode.NewFields.Sequence ?? tx.Sequence) : null, filled_in: ch.in_units, filled_out: ch.out_units };
}

/** The account's open orders in the XRP / token pair (from account_offers), newest first. `pool`: names and prices for a pool card. */
export function openOrders(offers, token, { pool = false } = {}) {
  if (pool) return poolOpenOrders(offers, token);
  const isTok = (a) => typeof a === "object" && a?.currency === token.currency && a?.issuer === token.issuer;
  const out = [];
  for (const o of offers || []) {
    const gets = o.taker_gets ?? o.TakerGets;
    const pays = o.taker_pays ?? o.TakerPays;
    const direction = typeof gets === "string" && isTok(pays) ? "XRP_RLUSD" : isTok(gets) && typeof pays === "string" ? "RLUSD_XRP" : null;
    if (!direction) continue;
    const xrp = Number(typeof gets === "string" ? gets : pays) / 1e6;
    const rlusd = Number((isTok(gets) ? gets : pays).value);
    out.push({
      sequence: Number(o.seq ?? o.Sequence),
      direction,
      give: direction === "XRP_RLUSD" ? { amount: String(xrp), currency: "XRP" } : { amount: String(rlusd), currency: "RLUSD" },
      get: direction === "XRP_RLUSD" ? { amount: String(rlusd), currency: "RLUSD" } : { amount: String(xrp), currency: "XRP" },
      price: xrp > 0 ? Number((rlusd / xrp).toFixed(6)) : null,
      expires_at: o.expiration ? new Date((Number(o.expiration) + RIPPLE_EPOCH) * 1000).toISOString() : null
    });
  }
  return out.sort((a, b) => b.sequence - a.sequence);
}

function poolOpenOrders(offers, token) {
  const name = tokenName(token);
  const isTok = (a) => typeof a === "object" && a?.currency === token.currency && a?.issuer === token.issuer;
  const out = [];
  for (const o of offers || []) {
    const gets = o.taker_gets ?? o.TakerGets;
    const pays = o.taker_pays ?? o.TakerPays;
    const buy = typeof gets === "string" && isTok(pays);
    if (!buy && !(isTok(gets) && typeof pays === "string")) continue;
    const xrp = Number(buy ? gets : pays) / 1e6;
    const tok = Number((buy ? pays : gets).value);
    out.push({
      sequence: Number(o.seq ?? o.Sequence),
      side: buy ? "buy" : "sell",
      direction: buy ? "XRP_TOKEN" : "TOKEN_XRP",
      give: buy ? { amount: String(xrp), currency: "XRP" } : { amount: String(tok), currency: name },
      get: buy ? { amount: String(tok), currency: name } : { amount: String(xrp), currency: "XRP" },
      price_xrp_per_token: tok > 0 ? Number((xrp / tok).toPrecision(8)) : null,
      expires_at: o.expiration ? new Date((Number(o.expiration) + RIPPLE_EPOCH) * 1000).toISOString() : null
    });
  }
  return out.sort((a, b) => b.sequence - a.sequence);
}

/** Checks before placing: funds for the order, the reserve of the open offer (and of a new trust line), freeze. */
export function evaluateOrderCheck({ direction, inUnits, summary, line, issuerFlags = 0, reserveInc, token = null }) {
  const errors = [];
  const name = tokenName(token);
  if (!summary?.activated) return { errors: [{ code: "NOT_ACTIVATED", field: "amount", message: "Your wallet is not activated yet: it needs at least the base reserve before it can place an order." }] };
  const available = BigInt(summary.available_drops);
  const inc = BigInt(reserveInc);
  const lineReserve = line ? 0n : inc;
  if (isXrpIn(direction)) {
    const need = BigInt(inUnits) + inc + lineReserve;
    if (need > available) {
      const can = available - inc - lineReserve;
      errors.push({ code: "INSUFFICIENT_XRP", field: "amount", message: `Not enough XRP: you can offer up to ${fromUnits(can > 0n ? can : 0n)} XRP. An open order keeps 0.2 XRP locked${line ? "" : `, and so does your first ${name} trust line`}.` });
    }
  } else {
    const have = line ? line.balance_units : 0n;
    if (BigInt(inUnits) > have) errors.push({ code: "INSUFFICIENT_RLUSD", field: "amount", message: `Not enough ${name}: you have ${fromUnits(have > 0n ? have : 0n)} ${name}.` });
    if (available < inc) errors.push({ code: "NO_XRP_FOR_RESERVE", field: "amount", message: "An open order keeps 0.2 XRP locked: you need that much XRP above your reserve." });
  }
  if (!line && isXrpIn(direction) && (Number(issuerFlags) & LSF_REQUIRE_AUTH)) errors.push({ code: "TRUST_LINE", field: "amount", message: `The issuer of ${name} approves every trust line itself. Ask the issuer first, then place the order.` });
  if (line?.frozen || (Number(issuerFlags) & 0x00400000)) errors.push({ code: "FROZEN", field: "amount", message: `${name} is frozen for your account right now. Orders are not possible.` });
  return { errors };
}

const unitsOf = (a) => (typeof a === "string" ? BigInt(a) : toUnits(a?.value) ?? 0n);
const pairDirection = (gets, pays, token) => {
  const isTok = (a) => typeof a === "object" && a?.currency === token.currency && a?.issuer === token.issuer;
  return typeof gets === "string" && isTok(pays) ? "XRP_RLUSD" : isTok(gets) && typeof pays === "string" ? "RLUSD_XRP" : null;
};
const RIPPLE_EPOCH_MS = (seconds) => new Date((Number(seconds) + RIPPLE_EPOCH) * 1000).toISOString();

function fillEntry({ direction, inUnits, outUnits, hash, date, sequence, when }) {
  const [inName, outName] = isXrpIn(direction) ? ["XRP", "RLUSD"] : ["RLUSD", "XRP"];
  const xrp = isXrpIn(direction) ? inUnits : outUnits;
  const rlusd = isXrpIn(direction) ? outUnits : inUnits;
  return {
    hash, date, sequence, when, direction,
    gave: { amount: fromUnits(inUnits), currency: inName },
    got: { amount: fromUnits(outUnits), currency: outName },
    price: xrp > 0n ? Number((Number(rlusd) / Number(xrp)).toFixed(6)) : null
  };
}

/**
 * The account's filled orders in the XRP / RLUSD pair, from account_tx (newest first): its offers taken by others
 * (the Offer entry shrank or was used up) and the part of a placed order that filled at once. Swaps (fill-or-kill)
 * are not orders and are left out.
 */
export function orderFills(items, account, token, max = 50) {
  const out = [];
  for (const item of items || []) {
    const tx = item.tx_json || item.tx || {};
    const meta = item.meta || {};
    if (!item.validated || meta.TransactionResult !== "tesSUCCESS") continue;
    const hash = item.hash || tx.hash || null;
    const date = tx.date !== undefined ? RIPPLE_EPOCH_MS(tx.date) : item.close_time_iso || null;
    if (tx.Account === account && tx.TransactionType === "OfferCreate" && !(plainFlags(tx.Flags) & TF_FILL_OR_KILL)) {
      const direction = pairDirection(tx.TakerGets, tx.TakerPays, token);
      if (direction) {
        const ch = swapChanges(meta, { account, direction, token, networkFeeDrops: BigInt(tx.Fee || 0) });
        if (ch.in_units > 0n && ch.out_units > 0n) out.push(fillEntry({ direction, inUnits: ch.in_units, outUnits: ch.out_units, hash, date, sequence: tx.Sequence ?? null, when: "placed" }));
      }
    }
    if (tx.Account === account) continue; // an own transaction does not take the account's own offers
    for (const n of meta.AffectedNodes || []) {
      const node = n.ModifiedNode || n.DeletedNode;
      if (node?.LedgerEntryType !== "Offer" || node.FinalFields?.Account !== account || !node.PreviousFields?.TakerGets) continue;
      const f = node.FinalFields;
      const p = node.PreviousFields;
      const direction = pairDirection(f.TakerGets, f.TakerPays, token);
      if (!direction) continue;
      const inUnits = unitsOf(p.TakerGets) - unitsOf(f.TakerGets);
      const outUnits = unitsOf(p.TakerPays) - unitsOf(f.TakerPays);
      if (inUnits > 0n && outUnits > 0n) out.push(fillEntry({ direction, inUnits, outUnits, hash, date, sequence: f.Sequence ?? null, when: "taken" }));
    }
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}
