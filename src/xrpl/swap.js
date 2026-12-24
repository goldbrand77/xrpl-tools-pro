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

const isXrpIn = (direction) => direction === "XRP_RLUSD";

// ---------- input ----------

/**
 * Check the form input. Returns { direction, amount_units, limit_bps } or { error, field }.
 * amount_units: what the user gives, in drops (XRP) or micro RLUSD.
 */
export function parseSwapRequest(body, { maxXrpDrops = null } = {}) {
  const direction = String(body?.direction || "");
  if (!DIRECTIONS.includes(direction)) return { error: "direction must be XRP_RLUSD or RLUSD_XRP", field: "direction" };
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
export function platformFeeDrops({ direction, amountUnits, expectedOutUnits = 0n, feeBps = 0 }) {
  const bps = BigInt(Math.max(0, Math.min(Number(feeBps) || 0, ABS_MAX_FEE_BPS)));
  if (bps === 0n) return 0n;
  const base = isXrpIn(direction) ? BigInt(amountUnits) : BigInt(expectedOutUnits);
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
  const fair = isXrpIn(direction) ? (Number(inUnits) * price) : (Number(inUnits) / price);
  const impact = ((fair - Number(outUnits)) / fair) * 10_000;
  return Math.max(0, Math.round(impact));
}

// ---------- transactions ----------

const amountOf = (isXrp, units, token) => (isXrp ? BigInt(units).toString() : { currency: token.currency, issuer: token.issuer, value: fromUnits(units) });

/** The swap: sell exactly `inUnits`, get at least `minOut`. */
export function swapTx({ account, direction, inUnits, minOut, token }) {
  const xrpIn = isXrpIn(direction);
  return {
    TransactionType: "OfferCreate",
    Account: account,
    TakerGets: amountOf(xrpIn, inUnits, token),
    TakerPays: amountOf(!xrpIn, minOut, token),
    Flags: TF_SELL | TF_FILL_OR_KILL,
    Memos: [creditMemo("Swapped")]
  };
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

/** The essentials of the approved swap: account, both amounts, flags. Used to read the ledger, like Send does. */
export function sameSwap(tx, expected) {
  return !!tx && !!expected && tx.TransactionType === "OfferCreate" && !tx.OfferSequence && tx.Account === expected.Account
    && sameAmount(tx.TakerGets, expected.TakerGets) && sameAmount(tx.TakerPays, expected.TakerPays) && plainFlags(tx.Flags) === plainFlags(expected.Flags);
}

/** Before signing: a prepared or signed transaction is exactly the approved swap, with no other field. */
export function swapInScope(tx, expected) {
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

/**
 * Swap and platform fee as ONE transaction: a Batch with tfAllOrNothing. The ledger applies both or neither, so the fee
 * is paid only when the swap goes through (a swap that is not filled is tecKILLED, and then nothing is applied).
 */
export function batchTx({ swap, fee }) {
  return { TransactionType: "Batch", Account: swap.Account, Flags: TF_ALL_OR_NOTHING, RawTransactions: [{ RawTransaction: asInner(swap) }, { RawTransaction: asInner(fee) }] };
}

/** The swap and the fee payment inside a Batch, or null when the Batch is not exactly that. */
export function batchParts(tx) {
  if (!tx || tx.TransactionType !== "Batch" || plainFlags(tx.Flags) !== TF_ALL_OR_NOTHING) return null;
  const raw = (Array.isArray(tx.RawTransactions) ? tx.RawTransactions : []).map((r) => r?.RawTransaction);
  if (raw.length !== 2 || !raw.every(isInner) || raw.some((r) => r.Account !== tx.Account)) return null;
  if (raw[0].TransactionType !== "OfferCreate" || raw[1].TransactionType !== "Payment") return null;
  return { swap: raw[0], fee: raw[1] };
}

const sameFee = (tx, expected) => tx.Account === expected.Account && tx.Destination === expected.Destination && typeof ledgerAmount(tx) === "string"
  && sameAmount(ledgerAmount(tx), expected.Amount) && Number(tx.DestinationTag ?? -1) === Number(expected.DestinationTag ?? -1)
  && plainFlags(withoutInnerFlag(tx).Flags) === 0;

/** Reading the ledger: the Batch holds the approved swap and fee payment. */
export function sameBatch(tx, expected) {
  const a = batchParts(tx);
  const b = batchParts(expected);
  return !!a && !!b && tx.Account === expected.Account && sameSwap(a.swap, b.swap) && sameFee(a.fee, b.fee);
}

/** Before signing: exactly the approved Batch, with no other field inside or outside. */
export function batchInScope(tx, expected) {
  if (!tx || !expected || !Object.keys(tx).every((k) => BATCH_KEYS.has(k))) return false;
  const a = batchParts(tx);
  const b = batchParts(expected);
  if (!a || !b || tx.Account !== expected.Account) return false;
  return swapInScope(a.swap, b.swap) && feeInScope(withoutInnerFlag(a.fee), withoutInnerFlag(b.fee)) && feeOk(tx) && fixedOk(tx, expected);
}

/** Ids of the inner swap and fee payment (known before signing: inner transactions carry no signature). */
export function innerHashes(tx) {
  const p = batchParts(tx);
  return p ? { swap: hashes.hashSignedTx(p.swap), fee: hashes.hashSignedTx(p.fee) } : null;
}

// ---------- reading results ----------

/** What the account gave and got in a (simulated or validated) swap, without the network fee. */
export function swapChanges(meta, { account, direction, token, networkFeeDrops = 0n }) {
  let xrp = 0n;
  let tok = 0n;
  for (const entry of getBalanceChanges(meta) || []) {
    if (entry.account !== account) continue;
    for (const b of entry.balances || []) {
      if (b.currency === "XRP") xrp += toUnits(b.value) ?? 0n;
      else if (b.currency === token.currency && b.issuer === token.issuer) tok += toUnits(b.value) ?? 0n;
    }
  }
  xrp += BigInt(networkFeeDrops); // the fee is not part of the swap
  return isXrpIn(direction) ? { in_units: -xrp, out_units: tok } : { in_units: -tok, out_units: xrp };
}

/**
 * Quote from a `simulate` answer of the swap with a tiny minimum. Returns { expected_out_units } or { error, code }.
 */
export function quoteFromSimulation(result, { account, direction, token }) {
  const code = String(result?.engine_result || result?.meta?.TransactionResult || "");
  if (code === "tecKILLED") return { code: "NO_LIQUIDITY", error: "Not enough on the market for this amount right now." };
  if (code === "tecUNFUNDED_OFFER") return { code: "INSUFFICIENT_FUNDS", error: "Your account doesn't hold enough for this swap." };
  if (code === "tecINSUF_RESERVE_OFFER" || code === "tecINSUF_RESERVE_LINE") return { code: "RESERVE", error: "Not enough XRP for the reserve of a new RLUSD trust line." };
  if (code === "tecFROZEN") return { code: "FROZEN", error: "Your RLUSD is frozen by its issuer." };
  if (code !== "tesSUCCESS") return { code: code || "SIMULATE_FAILED", error: `The ledger would refuse this swap (${code || "no answer"}).` };
  const fee = BigInt(result?.tx_json?.Fee || 0);
  const ch = swapChanges(result.meta, { account, direction, token, networkFeeDrops: fee });
  if (ch.out_units <= 0n) return { code: "NO_LIQUIDITY", error: "Not enough on the market for this amount right now." };
  return { expected_out_units: ch.out_units, spent_units: ch.in_units };
}

/** A validated swap: success (with what really moved), killed (price moved), failed, mismatch or pending. */
export function evaluateSwap(result, expected, { direction, token }) {
  if (!result?.validated) return { state: "pending" };
  const tx = result.tx_json || result.tx || result;
  if (!sameSwap(tx, expected)) return { state: "mismatch", code: "TX_MISMATCH" };
  const code = String(result.meta?.TransactionResult || "");
  const ledger_index = result.ledger_index ?? null;
  if (code === "tecKILLED") return { state: "killed", code, ledger_index };
  if (code !== "tesSUCCESS") return { state: "failed", code, ledger_index };
  const ch = swapChanges(result.meta, { account: expected.Account, direction, token, networkFeeDrops: BigInt(tx.Fee || 0) });
  return { state: "success", ledger_index, in_units: ch.in_units, out_units: ch.out_units };
}

// ---------- checks before signing ----------

const LSF_GLOBAL_FREEZE = 0x00400000; // AccountRoot flag of the issuer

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
export function evaluateSwapCheck({ direction, amountUnits, summary, line, issuerFlags = 0, reserveInc, impactBps = null, impactConfirmed = false }) {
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
      errors.push({ code: "INSUFFICIENT_XRP", field: "amount", message: `Not enough XRP: you can swap up to ${fromUnits(can)} XRP${newLine ? ` (0.2 XRP more stay locked for your new RLUSD trust line)` : ""}.` });
    }
  } else {
    const have = line ? line.balance_units : 0n;
    if (BigInt(amountUnits) > have) errors.push({ code: "INSUFFICIENT_RLUSD", field: "amount", message: `Not enough RLUSD: you have ${fromUnits(have > 0n ? have : 0n)} RLUSD.` });
    if (available <= 0n) errors.push({ code: "NO_XRP_FOR_FEE", field: "amount", message: "You need a little XRP above the reserve for the network fee." });
  }
  if (line?.frozen || (Number(issuerFlags) & LSF_GLOBAL_FREEZE)) errors.push({ code: "FROZEN", field: "amount", message: "Your RLUSD is frozen by its issuer. Swaps are not possible at the moment." });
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
export async function quoteSwap({ request, account, direction, amountUnits, limitBps, token, fee = { bps: 0 }, marketPrice = null }) {
  const inUnits = swapInputUnits({ direction, amountUnits, feeBps: fee.bps });
  if (inUnits <= 0n) return { code: "TOO_SMALL", error: "The amount is too small for a swap." };
  const probe = swapTx({ account, direction, inUnits, minOut: 1n, token }); // tiny minimum: shows the market result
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
  const sim = quoteFromSimulation(res?.result ?? res, { account, direction, token });
  if (sim.error) return sim;
  const expected = sim.expected_out_units;
  const min = minOutUnits(expected, limitBps);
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
    price: xrpIn ? Number(expected) / Number(inUnits) : Number(inUnits) / Number(expected) // RLUSD per XRP
  };
}

/** A quote in the shape the page gets: plain strings, no BigInt. */
export function publicQuote(q) {
  const xrpIn = isXrpIn(q.direction);
  const [inName, outName] = xrpIn ? ["XRP", "RLUSD"] : ["RLUSD", "XRP"];
  return {
    direction: q.direction,
    give: { amount: fromUnits(q.amount_units), currency: inName },
    get: { expected: fromUnits(q.net_expected_units), minimum: fromUnits(q.net_min_units > 0n ? q.net_min_units : 0n), currency: outName },
    price_rlusd_per_xrp: Number(q.price.toFixed(6)),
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

/** The account's open orders in the XRP / RLUSD pair (from account_offers), newest first. */
export function openOrders(offers, token) {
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

/** Checks before placing: funds for the order, the reserve of the open offer (and of a new trust line), freeze. */
export function evaluateOrderCheck({ direction, inUnits, summary, line, issuerFlags = 0, reserveInc }) {
  const errors = [];
  if (!summary?.activated) return { errors: [{ code: "NOT_ACTIVATED", field: "amount", message: "Your wallet is not activated yet: it needs at least the base reserve before it can place an order." }] };
  const available = BigInt(summary.available_drops);
  const inc = BigInt(reserveInc);
  const lineReserve = line ? 0n : inc;
  if (isXrpIn(direction)) {
    const need = BigInt(inUnits) + inc + lineReserve;
    if (need > available) {
      const can = available - inc - lineReserve;
      errors.push({ code: "INSUFFICIENT_XRP", field: "amount", message: `Not enough XRP: you can offer up to ${fromUnits(can > 0n ? can : 0n)} XRP. An open order keeps 0.2 XRP locked${line ? "" : ", and so does your first RLUSD trust line"}.` });
    }
  } else {
    const have = line ? line.balance_units : 0n;
    if (BigInt(inUnits) > have) errors.push({ code: "INSUFFICIENT_RLUSD", field: "amount", message: `Not enough RLUSD: you have ${fromUnits(have > 0n ? have : 0n)} RLUSD.` });
    if (available < inc) errors.push({ code: "NO_XRP_FOR_RESERVE", field: "amount", message: "An open order keeps 0.2 XRP locked: you need that much XRP above your reserve." });
  }
  if (line?.frozen || (Number(issuerFlags) & 0x00400000)) errors.push({ code: "FROZEN", field: "amount", message: "RLUSD is frozen for your account right now. Orders are not possible." });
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
