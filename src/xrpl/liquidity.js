// Liquidity in an XRP AMM pool (AMM universe, phase 3c): add XRP and the pool's token (or one of them) and get the
// pool's LP tokens; return LP tokens and get XRP and the token (or one of them) back.
// Same rules as Swap and Order: the server builds the transaction from the checked form, it is checked to be exactly
// that before signing (liquidityInScope), and "success" only comes from the validated ledger (evaluateLiquidity).
//
// Which ledger modes are used, and why:
//  - add both:        AMMDeposit tfTwoAsset: Amount (XRP) and Amount2 (token) are maximums, the ledger takes both in
//                     the pool's ratio, so the user never gives more than shown.
//  - add one asset:   AMMDeposit tfOneAssetLPToken: exactly LPTokenOut for at most Amount. LPTokenOut is the expected
//                     LP tokens minus the slippage, so a pool that moved against the user fails instead of overcharging.
//                     (tfLimitLPToken needs an XRP price per LP token in whole drops, too coarse for cheap tokens.)
//  - take both:       AMMWithdraw tfLPToken (part) or tfWithdrawAll (all): the pool's ratio, nothing to limit.
//  - take one asset:  AMMWithdraw tfOneAssetLPToken (part) or tfOneAssetWithdrawAll (all), Amount = the least the user
//                     accepts.
// The previews use the ledger's own formulas (XLS-30, weight 0.5, the fee on the part that is swapped inside).
//  - vote (AMMVote):  TradingFee 0–1000 (0–1 %); the pool's fee is the LP-weighted mean of up to 8 votes.
//  - bid (AMMBid):    the auction slot for 24 hours (a tenth of the fee on the holder's trades), paid in LP tokens;
//                     BidMax = the slot's price now + the slippage, the ledger takes only the price.
// Previews are floats (they are estimates with a slippage margin); amounts in transactions are strings: drops as
// whole numbers, token and LP token values with at most 15 significant digits.
import { getBalanceChanges } from "xrpl";
import { creditMemo } from "./memo.js";
import { tokenName, plainFlags, feeOk, fixedOk } from "./swap.js";

export const DEPOSIT = Object.freeze({ TWO_ASSET: 0x00100000, ONE_ASSET_LP_TOKEN: 0x00200000 });
export const WITHDRAW = Object.freeze({ LP_TOKEN: 0x00010000, ALL: 0x00020000, ONE_ASSET_ALL: 0x00040000, ONE_ASSET_LP_TOKEN: 0x00200000 });
export const ACTIONS = Object.freeze(["deposit", "withdraw", "vote", "bid"]);
export const VOTE_SLOTS = 8;
const SLOT_MS = 24 * 3600_000;
export const MODES = Object.freeze(["both", "xrp", "token"]);
export const DEFAULT_SLIP_BPS = 100;
export const MAX_SLIP_BPS = 1000;
export const IMPACT_CONFIRM_BPS = 500; // one-sided: more than 5 % lost to the swap inside needs a tick
const FEE_UNITS = 100_000; // amm_info trading_fee: 1 = 0.001 %

// ---------- numbers ----------

/** A positive number as a plain decimal string with at most `digits` significant digits, cut toward zero. */
export function sigDown(n, digits = 15) {
  const x = Number(n);
  if (!Number.isFinite(x) || x <= 0) return null;
  const [m, e] = x.toExponential(digits + 1).split("e");
  const ds = m.replace(".", "").slice(0, digits);
  const before = Number(e) + 1; // digits in front of the point
  let s;
  if (before <= 0) s = `0.${"0".repeat(-before)}${ds}`;
  else if (before >= ds.length) s = ds + "0".repeat(before - ds.length);
  else s = `${ds.slice(0, before)}.${ds.slice(before)}`;
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return /^0(\.0*)?$/.test(s) ? null : s;
}

/** For texts: a readable number without exponent. */
export function show(n, digits = 8) {
  const x = Number(n);
  if (!Number.isFinite(x)) return "–";
  if (x === 0) return "0";
  return sigDown(Math.abs(x), digits)?.replace(/^/, x < 0 ? "-" : "") ?? "0";
}

const dropsDown = (xrp) => BigInt(Math.floor(Number(xrp) * 1e6 + 1e-9));

// ---------- the pool ----------

/**
 * The pool from amm_info (XRP on one side). Returns { xrp, token, lp_supply, fee, fee_units, lp, frozen } or null.
 * xrp and token in whole units (XRP, token), lp: the LP token's { currency, issuer }.
 */
export function poolFromAmm(amm, token) {
  if (!amm) return null;
  const xrpSide = typeof amm.amount === "string" ? amm.amount : typeof amm.amount2 === "string" ? amm.amount2 : null;
  const tokSide = typeof amm.amount === "object" ? amm.amount : typeof amm.amount2 === "object" ? amm.amount2 : null;
  if (!xrpSide || !tokSide || tokSide.currency !== token.currency || tokSide.issuer !== token.issuer) return null;
  const feeUnits = Number(amm.trading_fee || 0);
  return {
    xrp: Number(xrpSide) / 1e6,
    token: Number(tokSide.value),
    lp_supply: Number(amm.lp_token?.value || 0),
    lp: { currency: String(amm.lp_token?.currency || ""), issuer: String(amm.lp_token?.issuer || amm.account || "") },
    fee: feeUnits / FEE_UNITS,
    fee_units: feeUnits,
    frozen: !!(amm.asset_frozen || amm.asset2_frozen),
    votes: (amm.vote_slots || []).map((v) => ({ account: String(v.account), fee_units: Number(v.trading_fee || 0), weight: Number(v.vote_weight || 0) })),
    slot: amm.auction_slot?.account ? {
      account: String(amm.auction_slot.account),
      price: Number(amm.auction_slot.price?.value || 0),
      expires: Date.parse(amm.auction_slot.expiration) || 0,
      discounted_fee_units: Number(amm.auction_slot.discounted_fee || 0)
    } : null
  };
}

const side = (pool, mode) => (mode === "xrp" ? pool.xrp : pool.token);
/** Pool value in XRP: twice the XRP side (both sides are worth the same at the pool's price). */
const poolValueXrp = (pool) => 2 * pool.xrp;
const xrpValue = (pool, xrp, tok) => xrp + (pool.token > 0 ? (tok * pool.xrp) / pool.token : 0);

/** LP tokens for one asset added (the ledger's lpTokensOut). */
export function lpForOneAsset(pool, mode, amount) {
  const f = pool.fee;
  const f1 = 1 - f;
  const f2 = (1 - f / 2) / f1;
  const r = amount / side(pool, mode);
  const c = Math.sqrt(f2 * f2 + r / f1) - f2;
  return (pool.lp_supply * (r - c)) / (1 + c);
}

/** One asset out for LP tokens returned (the ledger's ammAssetOut). */
export function outForOneAsset(pool, mode, lp) {
  const f = pool.fee;
  const t = lp / pool.lp_supply;
  if (t >= 1) return side(pool, mode);
  return (side(pool, mode) * (t * t - t * (2 - f))) / (t * f - 1);
}

/** What is lost to the swap inside a one-sided change, in basis points (0 for both sides). */
const impactBps = (given, got) => (given > 0 ? Math.max(0, Math.round(((given - got) / given) * 10_000)) : 0);

/** Adding: { xrp, token, lp, share_after, impact_bps } for `amount` (XRP for both and xrp, token for token). */
export function depositPreview(pool, mode, amount) {
  if (mode === "both") {
    const frac = amount / pool.xrp;
    const lp = pool.lp_supply * frac;
    return { xrp: amount, token: pool.token * frac, lp, share_after: lp / (pool.lp_supply + lp), impact_bps: 0 };
  }
  const lp = lpForOneAsset(pool, mode, amount);
  const xrp = mode === "xrp" ? amount : 0;
  const tok = mode === "token" ? amount : 0;
  const lpWorth = (lp / (pool.lp_supply + lp)) * (poolValueXrp(pool) + xrpValue(pool, xrp, tok));
  return { xrp, token: tok, lp, share_after: lp / (pool.lp_supply + lp), impact_bps: impactBps(xrpValue(pool, xrp, tok), lpWorth) };
}

/** Taking out: { xrp, token, lp, impact_bps } for `lp` LP tokens returned. */
export function withdrawPreview(pool, mode, lp) {
  const t = lp / pool.lp_supply;
  if (mode === "both") return { xrp: pool.xrp * t, token: pool.token * t, lp, impact_bps: 0 };
  const out = outForOneAsset(pool, mode, lp);
  const worth = t * poolValueXrp(pool);
  const got = mode === "xrp" ? out : xrpValue(pool, 0, out);
  return { xrp: mode === "xrp" ? out : 0, token: mode === "token" ? out : 0, lp, impact_bps: impactBps(worth, got) };
}

// ---------- fee vote and auction slot ----------

/** What the pool's fee becomes with this account's vote (the ledger's rule: 8 slots, the smallest holder makes room). */
export function voteEffect(pool, account, lpBalance, feeUnits) {
  const weight = pool.lp_supply > 0 ? Math.floor((lpBalance / pool.lp_supply) * FEE_UNITS) : 0;
  const others = pool.votes.filter((v) => v.account !== account);
  let counts = others.length < VOTE_SLOTS;
  if (!counts) {
    const min = Math.min(...others.map((v) => v.weight));
    if (lpBalance > 0 && weight > min) { others.splice(others.findIndex((v) => v.weight === min), 1); counts = true; }
  }
  const all = counts ? [...others, { account, fee_units: feeUnits, weight }] : others;
  const total = all.reduce((t, v) => t + v.weight, 0);
  const fee = total > 0 ? Math.round(all.reduce((t, v) => t + v.fee_units * v.weight, 0) / total) : feeUnits;
  return { counts, weight, fee_units_after: fee, mine: pool.votes.find((v) => v.account === account) || null };
}

/** The auction slot now: { free, holder, expires, price (LP tokens), discounted_fee_units }. XLS-30: 24 h in 20 intervals. */
export function auctionSlot(pool, now = Date.now()) {
  const min = (pool.lp_supply * pool.fee) / 25;
  const s = pool.slot;
  const discounted = Math.floor(pool.fee_units / 10);
  if (!s || !(s.expires > now)) return { free: true, holder: null, expires: null, price: min, discounted_fee_units: discounted };
  const t = Math.max(0, Math.min(1, (now - (s.expires - SLOT_MS)) / SLOT_MS));
  const price = t < 0.05 ? s.price * 1.05 + min : s.price * 1.05 * (1 - t ** 60) + min;
  return { free: false, holder: s.account, expires: s.expires, price, discounted_fee_units: s.discounted_fee_units || discounted };
}

// ---------- input ----------

const XRP_AMOUNT = /^\d{1,12}(\.\d{1,6})?$/;
const TOKEN_AMOUNT = /^\d{1,16}(\.\d{1,15})?$/;

/**
 * The form: { action, mode, amount (adding), percent (taking out), limit_bps }. Returns the checked request or
 * { error, field }. amount is in XRP for both and xrp, in the token for token.
 */
export function parseLiquidityRequest(body, { maxXrpDrops = null } = {}) {
  const action = String(body?.action || "");
  if (!ACTIONS.includes(action)) return { error: "action must be deposit, withdraw, vote or bid", field: "action" };
  const mode = action === "vote" || action === "bid" ? "both" : String(body?.mode || "");
  if (!MODES.includes(mode)) return { error: "mode must be both, xrp or token", field: "mode" };
  const raw = body?.limit_bps === undefined || body?.limit_bps === "" ? DEFAULT_SLIP_BPS : Number(body.limit_bps);
  if (!Number.isInteger(raw) || raw < 0 || raw > MAX_SLIP_BPS) return { error: `slippage must be between 0 % and ${MAX_SLIP_BPS / 100} %`, field: "limit_bps" };
  if (action === "vote") {
    const f = String(body?.fee ?? "").trim();
    if (!/^(0|1)(\.\d{1,3})?$/.test(f) || Number(f) > 1) return { error: "the fee must be between 0 % and 1 %, in steps of 0.001 %", field: "fee" };
    return { action, mode: "both", fee_units: Math.round(Number(f) * 1000), limit_bps: 0 };
  }
  if (action === "bid") return { action, mode: "both", limit_bps: raw };
  if (action === "withdraw") {
    const p = String(body?.percent ?? "").trim();
    if (!/^\d{1,3}(\.\d)?$/.test(p) || !(Number(p) > 0) || Number(p) > 100) return { error: "choose how much to take out: more than 0 % and up to 100 %", field: "percent" };
    return { action, mode, percent: Number(p), all: Number(p) === 100, limit_bps: raw };
  }
  const a = String(body?.amount ?? "").trim();
  if (!(mode === "token" ? TOKEN_AMOUNT : XRP_AMOUNT).test(a) || !(Number(a) > 0)) {
    return { error: mode === "token" ? "amount must be a positive number" : "amount must be a positive number with up to 6 decimals", field: "amount" };
  }
  if (mode !== "token") {
    const drops = BigInt(a.split(".")[0]) * 1_000_000n + BigInt((a.split(".")[1] || "").padEnd(6, "0"));
    if (maxXrpDrops !== null && maxXrpDrops > 0n && drops > BigInt(maxXrpDrops)) return { error: `amount is above the limit of ${Number(maxXrpDrops) / 1e6} XRP per trade on this site`, field: "amount" };
    return { action, mode, amount: Number(a), xrp_drops: drops, limit_bps: raw };
  }
  return { action, mode, amount: Number(a), amount_text: a, limit_bps: raw };
}

// ---------- transactions ----------

const assets = (token) => ({ Asset: { currency: "XRP" }, Asset2: { currency: token.currency, issuer: token.issuer } });
const tok = (token, value) => ({ currency: token.currency, issuer: token.issuer, value });
const lpAmount = (lp, value) => ({ currency: lp.currency, issuer: lp.issuer, value });

/**
 * Build the transaction and what it means, from a checked request (parseLiquidityRequest), the pool (poolFromAmm),
 * the token and the user's LP balance (number). Returns { tx, preview, limits } or { error, code, field }.
 * tokenBalance caps the token maximum of a two-sided deposit, so the ledger never needs more than the user holds.
 */
export function buildLiquidity({ account, req, pool, token, lpBalance = 0, tokenBalance = null }) {
  if (!(pool?.lp_supply > 0) || !(pool.xrp > 0) || !(pool.token > 0)) return { error: "This pool is empty: it needs a first deposit of both sides, which is not offered here.", code: "POOL_EMPTY", field: "amount" };
  const slip = req.limit_bps / 10_000;
  if (req.action === "vote") {
    if (!(lpBalance > 0)) return { error: "Only liquidity providers of this pool can vote on its fee. Add liquidity first.", code: "NO_LP", field: "fee" };
    const effect = voteEffect(pool, account, lpBalance, req.fee_units);
    return { tx: { TransactionType: "AMMVote", Account: account, ...assets(token), TradingFee: req.fee_units, Memos: [creditMemo("Voted on the pool fee")] }, preview: { xrp: 0, token: 0, lp: 0, impact_bps: 0 }, limits: {}, vote: effect };
  }
  if (req.action === "bid") {
    const a = auctionSlot(pool);
    if (a.holder === account) return { error: "You hold this pool's auction slot already.", code: "SLOT_HELD", field: "bid" };
    const max = sigDown(a.price * (1 + Math.max(slip, 0.01)));
    if (!max) return { error: "The slot price can't be worked out for this pool right now.", code: "TOO_SMALL", field: "bid" };
    if (!(lpBalance >= Number(max))) return { error: `The slot costs about ${show(a.price)} LP tokens of this pool; you hold ${show(lpBalance)}. Add liquidity first.`, code: "INSUFFICIENT_LP", field: "bid" };
    return { tx: { TransactionType: "AMMBid", Account: account, ...assets(token), BidMax: lpAmount(pool.lp, max), Memos: [creditMemo("Bid for the auction slot")] }, preview: { xrp: 0, token: 0, lp: a.price, impact_bps: 0 }, limits: { bid_max: Number(max) }, slot: a };
  }
  const base = { TransactionType: req.action === "deposit" ? "AMMDeposit" : "AMMWithdraw", Account: account, ...assets(token) };
  if (req.action === "deposit") {
    const preview = depositPreview(pool, req.mode, req.amount);
    if (req.mode === "both") {
      let max = preview.token * (1 + slip);
      if (tokenBalance !== null && max > tokenBalance && tokenBalance >= preview.token) max = tokenBalance;
      const amount2 = sigDown(max);
      if (!amount2) return { error: "The amount is too small for this pool.", code: "TOO_SMALL", field: "amount" };
      return { tx: { ...base, Amount: req.xrp_drops.toString(), Amount2: tok(token, amount2), Flags: DEPOSIT.TWO_ASSET, Memos: [creditMemo("Added liquidity")] }, preview, limits: { token_max: Number(amount2) } };
    }
    const lpOut = sigDown(preview.lp * (1 - slip));
    if (!lpOut) return { error: "The amount is too small for this pool.", code: "TOO_SMALL", field: "amount" };
    const amount = req.mode === "xrp" ? req.xrp_drops.toString() : tok(token, sigDown(req.amount));
    return { tx: { ...base, Amount: amount, LPTokenOut: lpAmount(pool.lp, lpOut), Flags: DEPOSIT.ONE_ASSET_LP_TOKEN, Memos: [creditMemo("Added liquidity")] }, preview, limits: { lp_out: Number(lpOut) } };
  }
  if (!(lpBalance > 0)) return { error: "You have no LP tokens of this pool.", code: "NO_LP", field: "percent" };
  const lp = req.all ? lpBalance : (lpBalance * req.percent) / 100;
  const lpIn = sigDown(lp);
  if (!lpIn) return { error: "The share is too small to take out.", code: "TOO_SMALL", field: "percent" };
  const preview = withdrawPreview(pool, req.mode, req.all ? lpBalance : Number(lpIn));
  const memo = [creditMemo("Removed liquidity")];
  if (req.mode === "both") {
    return { tx: req.all ? { ...base, Flags: WITHDRAW.ALL, Memos: memo } : { ...base, LPTokenIn: lpAmount(pool.lp, lpIn), Flags: WITHDRAW.LP_TOKEN, Memos: memo }, preview, limits: {} };
  }
  const least = req.mode === "xrp" ? preview.xrp * (1 - slip) : preview.token * (1 - slip);
  const amount = req.mode === "xrp" ? dropsDown(least) : sigDown(least);
  if (!amount || (typeof amount === "bigint" && amount <= 0n)) return { error: "The share is too small to take out.", code: "TOO_SMALL", field: "percent" };
  const out = req.mode === "xrp" ? amount.toString() : tok(token, amount);
  const tx = req.all ? { ...base, Amount: out, Flags: WITHDRAW.ONE_ASSET_ALL, Memos: memo } : { ...base, Amount: out, LPTokenIn: lpAmount(pool.lp, lpIn), Flags: WITHDRAW.ONE_ASSET_LP_TOKEN, Memos: memo };
  return { tx, preview, limits: { least: req.mode === "xrp" ? Number(amount) / 1e6 : Number(amount) } };
}

// ---------- checks before signing ----------

const LSF_GLOBAL_FREEZE = 0x00400000;
const LSF_REQUIRE_AUTH = 0x00040000;

/**
 * Everything known before signing -> { errors }. Pure. summary: accountSummary(); line: tokenLine() (balance in micro
 * units) or null; lpLine: { balance } or null; reserveInc in drops; need: { xrp, token } what the ledger may take.
 */
export function evaluateLiquidityCheck({ req, need, summary, line, lpLine, issuerFlags = 0, reserveInc, poolFrozen = false, token }) {
  const name = tokenName(token);
  if (!summary?.activated) return { errors: [{ code: "NOT_ACTIVATED", field: "amount", message: "Your wallet is not activated yet: it needs at least the base reserve first." }] };
  const errors = [];
  const available = BigInt(summary.available_drops);
  const inc = BigInt(reserveInc);
  const frozen = !!line?.frozen || (Number(issuerFlags) & LSF_GLOBAL_FREEZE) !== 0 || poolFrozen;
  const tokenBalance = line ? Number(line.balance_units) / 1e6 : 0;
  if (req.action === "deposit") {
    if (frozen) errors.push({ code: "FROZEN", field: "amount", message: `${name} is frozen right now, so this pool takes no deposits from your account.` });
    const lineReserve = lpLine ? 0n : inc;
    const xrpNeed = dropsDown(need.xrp);
    if (xrpNeed + lineReserve > available) {
      const can = available - lineReserve;
      errors.push({ code: "INSUFFICIENT_XRP", field: "amount", message: `Not enough XRP: you can add up to ${show(Number(can > 0n ? can : 0n) / 1e6, 10)} XRP${lpLine ? "" : ". Your first LP token line keeps 0.2 XRP locked"}.` });
    }
    if (need.token > 0) {
      if (!line) errors.push({ code: "TRUST_LINE", field: "amount", message: `You hold no ${name}. Buy some first, or add XRP only.` });
      else if (need.token > tokenBalance * (1 + 1e-12)) errors.push({ code: "INSUFFICIENT_TOKEN", field: "amount", message: `Not enough ${name}: you have ${show(tokenBalance, 10)} ${name}.` });
    }
    return { errors };
  }
  if (req.action === "vote" || req.action === "bid") return { errors }; // checked in buildLiquidity (LP tokens only, no XRP moves)
  if (!lpLine || !(lpLine.balance > 0)) return { errors: [{ code: "NO_LP", field: "percent", message: "You have no LP tokens of this pool." }] };
  if (req.mode !== "xrp") {
    if (frozen) errors.push({ code: "FROZEN", field: "mode", message: `${name} is frozen right now. Take out XRP only, or wait until the issuer lifts the freeze.` });
    if (!line) {
      if (Number(issuerFlags) & LSF_REQUIRE_AUTH) errors.push({ code: "TRUST_LINE", field: "mode", message: `The issuer of ${name} approves every trust line itself. Take out XRP only, or ask the issuer first.` });
      else if (available < inc) errors.push({ code: "NO_XRP_FOR_RESERVE", field: "mode", message: `Getting ${name} back opens a ${name} trust line, which keeps 0.2 XRP locked. You need that much XRP above your reserve, or take out XRP only.` });
    }
  }
  return { errors };
}

// ---------- scope and the ledger's answer ----------

const LIQ_KEYS = new Set(["TransactionType", "Account", "Asset", "Asset2", "Amount", "Amount2", "LPTokenOut", "LPTokenIn", "TradingFee", "BidMax", "Flags", "Memos",
  "Fee", "Sequence", "LastLedgerSequence", "SigningPubKey", "TxnSignature", "NetworkID", "hash"]);
const sameIssue = (a, b) => !!a && !!b && a.currency === b.currency && (a.currency === "XRP" ? !a.issuer && !b.issuer : a.issuer === b.issuer);
const sameAmt = (a, b) => {
  if (a === undefined || b === undefined) return a === b;
  if (typeof a === "string" || typeof b === "string") return typeof a === "string" && typeof b === "string" && /^\d+$/.test(a) && BigInt(a) === BigInt(b);
  return a.currency === b.currency && a.issuer === b.issuer && Number(a.value) > 0 && Number(a.value) === Number(b.value);
};

/** The essentials of the approved deposit or withdrawal: type, account, pool, amounts, flags. */
export function sameLiquidity(tx, e) {
  return !!tx && !!e && ["AMMDeposit", "AMMWithdraw", "AMMVote", "AMMBid"].includes(e.TransactionType) && tx.TransactionType === e.TransactionType
    && tx.Account === e.Account && sameIssue(tx.Asset, e.Asset) && sameIssue(tx.Asset2, e.Asset2)
    && ["Amount", "Amount2", "LPTokenOut", "LPTokenIn", "BidMax"].every((k) => sameAmt(tx[k], e[k])) && plainFlags(tx.Flags) === plainFlags(e.Flags)
    && (tx.TradingFee === undefined ? e.TradingFee === undefined : Number(tx.TradingFee) === Number(e.TradingFee))
    && tx.BidMin === undefined && tx.AuthAccounts === undefined;
}

/** Before signing: exactly the approved transaction, with no other field. */
export function liquidityInScope(tx, expected) {
  if (!tx || !expected || !Object.keys(tx).every((k) => LIQ_KEYS.has(k))) return false;
  return sameLiquidity(tx, expected) && feeOk(tx) && fixedOk(tx, expected);
}

/** What the account's XRP, token and LP tokens changed by (signed numbers, without the network fee). */
export function liquidityChanges(meta, { account, token, lp, networkFeeDrops = 0 }) {
  let xrp = 0;
  let t = 0;
  let l = 0;
  for (const entry of getBalanceChanges(meta) || []) {
    if (entry.account !== account) continue;
    for (const b of entry.balances || []) {
      if (b.currency === "XRP") xrp += Number(b.value);
      else if (b.currency === token.currency && b.issuer === token.issuer) t += Number(b.value);
      else if (b.currency === lp.currency && b.issuer === lp.issuer) l += Number(b.value);
    }
  }
  return { xrp: xrp + Number(networkFeeDrops) / 1e6, token: t, lp: l };
}

/** The ledger's answer: pending | success (with the changes) | failed | mismatch. */
export function evaluateLiquidity(result, expected, { token, lp }) {
  if (!result?.validated) return { state: "pending" };
  const tx = result.tx_json || result.tx || result;
  if (!sameLiquidity(tx, expected)) return { state: "mismatch", code: "TX_MISMATCH" };
  const code = String(result.meta?.TransactionResult || "");
  const ledger_index = result.ledger_index ?? null;
  if (code !== "tesSUCCESS") return { state: "failed", code, ledger_index };
  return { state: "success", ledger_index, changes: liquidityChanges(result.meta, { account: expected.Account, token, lp, networkFeeDrops: Number(tx.Fee || 0) }) };
}

/** Plain words for the ledger codes a deposit or withdrawal can end with. */
export function failText(code, name) {
  const t = {
    tecAMM_FAILED: "The pool moved more than your slippage allows. Nothing changed: check the new amounts and try again.",
    tecAMM_INVALID_TOKENS: "The amount is too small for this pool. Nothing changed.",
    tecAMM_BALANCE: "The pool can't give this much right now. Nothing changed.",
    tecUNFUNDED_AMM: "Your account doesn't hold enough for this. Nothing changed.",
    tecFROZEN: `${name} is frozen right now. Nothing changed.`,
    tecINSUF_RESERVE_LINE: "Not enough XRP for the reserve of a new line. Nothing changed.",
    tecNO_AUTH: `The issuer of ${name} must approve your trust line first. Nothing changed.`,
    tecAMM_EMPTY: "This pool is empty. Nothing changed."
  };
  return t[code] || null;
}
