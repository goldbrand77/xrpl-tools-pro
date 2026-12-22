// Liquidity in an XRP AMM pool (AMM universe card, tab Liquidity): add XRP and the token, or one of them, and take
// them out again. Same safeguards as Swap and Order:
//  - the server builds the transaction from the checked form and the pool as the node shows it, never from a page's tx;
//  - before signing it is checked to be exactly that transaction (liquidityInScope);
//  - "success" only after the validated ledger shows exactly it, with what really changed in the account.
// Also the pool's fee vote (AMMVote) and its auction slot (AMMBid), for liquidity providers. No platform fee on liquidity. Maths and transactions: src/xrpl/liquidity.js.
import { Router } from "express";
import { getEnv } from "../config/env.js";
import { getSetting } from "../services/settings.js";
import { randomHex } from "../lib/crypto.js";
import { getJson, setJson } from "../db/redis.js";
import { rateLimit, requireSession, sendRateLimited } from "../middleware/security.js";
import * as swaps from "../services/swaps.js";
import * as liq from "../services/liquidity.js";
import * as lq from "../xrpl/liquidity.js";
import * as sw from "../xrpl/swap.js";
import { request, autofill } from "../xrpl/client.js";
import * as pay from "../xrpl/payment.js";
import * as xaman from "../providers/xaman.js";
import { REQUEST_TTL_SEC, LEDGER_WINDOW, XAMAN_LATE, advanceRequest, askWalletConnect, explorerTxUrl, isFinal, signMethod } from "../services/wallet_requests.js";
import { finishIntent, passkeySigner, prepareFailed, startIntent } from "../webauthn/signing.js";
import { logger } from "../lib/logger.js";

const liqKey = (uid) => `liquidity:${uid}`;
const intentKey = (intentUid) => `liquidity:intent:${intentUid}`;
const saveRow = (r) => setJson(liqKey(r.uid), r, REQUEST_TTL_SEC);

function xrplDown(res, err, what) {
  if (err?.code === "POOL_NOT_FOUND" || err?.code === "POOL_NOT_XRP") return res.status(404).json({ ok: false, error: err.message, code: err.code });
  if (err?.code === "POOL_NETWORK") return res.status(409).json({ ok: false, error: err.message, code: err.code });
  logger.error({ err: err?.message }, `[LIQUIDITY] ${what} failed`);
  return res.status(502).json({ ok: false, error: "the XRPL node did not answer, please retry", code: "XRPL_UNAVAILABLE" });
}

const blockedAnswer = (res, blocked) => (blocked.code === "RATE_LIMITED"
  ? sendRateLimited(res, { retryAfterSec: blocked.retry_after_sec }, blocked.error)
  : res.status(blocked.status).json({ ok: false, error: blocked.error, code: blocked.code }));

const pct = (share) => `${lq.show(share * 100, 4)} %`;

/** Checked request -> { action } or { status, body }. The pool, the account and the LP line are read fresh. */
async function buildAction(account, body, settings) {
  if (!body?.pool) return { status: 400, body: { ok: false, error: "pool required", code: "INVALID_LIQUIDITY", field: "pool" } };
  swaps.poolNetworkCheck(settings.network);
  const req = lq.parseLiquidityRequest(body, { maxXrpDrops: settings.max_xrp_drops });
  if (req.error) return { status: 400, body: { ok: false, error: req.error, code: "INVALID_LIQUIDITY", field: req.field } };
  const { pool, acct, lp } = await liq.readLiquidity(account, String(body.pool));
  const tokenBalance = acct.line ? Number(acct.line.balance_units) / 1e6 : 0;
  const built = lq.buildLiquidity({ account, req, pool, token: pool.issue, lpBalance: lp?.balance || 0, tokenBalance });
  if (built.error) return { status: 409, body: { ok: false, error: built.error, code: built.code, field: built.field } };
  const need = req.action === "deposit" ? { xrp: req.mode === "token" ? 0 : req.amount, token: req.mode === "xrp" ? 0 : built.preview.token } : { xrp: 0, token: 0 };
  const check = lq.evaluateLiquidityCheck({ req, need, summary: acct.summary, line: acct.line, lpLine: lp, issuerFlags: acct.issuerFlags, reserveInc: acct.reserveInc, poolFrozen: pool.frozen, token: pool.issue });
  if (check.errors.length) return { status: 409, body: { ok: false, error: check.errors[0].message, code: check.errors[0].code, field: check.errors[0].field, errors: check.errors } };
  return { action: { req, pool, tx: built.tx, preview: built.preview, limits: built.limits, vote: built.vote || null, slot: built.slot || null, new_lp_line: !lp && req.action === "deposit", new_token_line: req.action === "withdraw" && req.mode !== "xrp" && !acct.line, lp_balance: lp?.balance || 0 } };
}

const impactText = (bps) => `Adding or taking out one side swaps part of it inside the pool: about ${lq.show(bps / 100, 3)} % of the value goes to that swap and its fee. Adding or taking both sides avoids it.`;

/** Lines that describe the action, for Xaman's instruction, the review and the phone. */
/** XRP worth of LP tokens of this pool (both sides are worth the same: 2 × XRP side per LP token). */
const lpXrp = (pool, lp) => (pool.lp_supply > 0 ? (lp * 2 * pool.xrp) / pool.lp_supply : 0);
const feePct = (units) => `${lq.show(units / 1000, 4)} %`;
/** Review lines: thousands separators, at most `d` decimals (the transaction itself keeps exact strings). */
const nice = (n, d = 2) => Number(n).toLocaleString("en-US", { maximumFractionDigits: d });
/** The slot for the page: price in LP tokens and XRP, and from what volume of own trades it pays off. */
function slotView(pool, account) {
  const a = lq.auctionSlot(pool);
  const saved = (pool.fee_units - a.discounted_fee_units) / 100_000; // share of each trade saved with the slot
  const xrp = lpXrp(pool, a.price);
  return { free: a.free, yours: a.holder === account, holder: a.holder, expires: a.expires ? new Date(a.expires).toISOString() : null, price_lp: a.price, price_xrp: xrp, discounted_fee_pct: a.discounted_fee_units / 1000, pays_off_from_xrp: saved > 0 ? xrp / saved : null };
}

function describe(a) {
  const name = sw.tokenName(a.pool.issue);
  if (a.req.action === "vote") {
    const v = a.vote;
    const lines = [["Pool fee now", feePct(a.pool.fee_units)], ["Your vote", feePct(a.req.fee_units)], ["Your weight", `${lq.show(v.weight / 1000, 4)} % of the pool's LP tokens`],
      ["Pool fee after", v.counts ? `about ${feePct(v.fee_units_after)}` : "unchanged: all 8 vote slots belong to bigger liquidity providers"]];
    if (v.mine) lines.push(["Replaces", `your vote of ${feePct(v.mine.fee_units)}`]);
    lines.push(["Memo", "Voted on the pool fee with XRPL TOOLS by xrpl.army"]);
    return { title: `Fee vote: XRP / ${name}`, text: `Vote for a trading fee of ${feePct(a.req.fee_units)} in the XRP / ${name} pool`, lines };
  }
  if (a.req.action === "bid") {
    const sv = slotView(a.pool, a.tx.Account);
    const lines = [["Slot price now", `about ${nice(a.slot.price)} LP tokens (≈ ${nice(lpXrp(a.pool, a.slot.price))} XRP)`], ["At most", `${nice(a.limits.bid_max, 6)} LP tokens`],
      ["Your fee then", `${feePct(a.slot.discounted_fee_units)} instead of ${feePct(a.pool.fee_units)}, for 24 hours`],
      ["Pays off from", sv.pays_off_from_xrp ? `about ${nice(sv.pays_off_from_xrp, 0)} XRP of your own trades in this pool` : "–"],
      ["Current holder", a.slot.free ? "none (the slot is free)" : `${a.slot.holder.slice(0, 6)}…${a.slot.holder.slice(-4)}, who gets part of the price back`],
      ["Memo", "Bid for the auction slot with XRPL TOOLS by xrpl.army"]];
    return { title: `Auction slot: XRP / ${name}`, text: `Bid for the auction slot of the XRP / ${name} pool: at most ${nice(a.limits.bid_max, 6)} LP tokens`, lines };
  }
  const p = a.preview;
  const lines = [];
  let title;
  let text;
  if (a.req.action === "deposit") {
    title = `Add liquidity: XRP / ${name}`;
    if (a.req.mode === "both") {
      lines.push(["You add", `${lq.show(p.xrp)} XRP + ${lq.show(p.token)} ${name}`], ["At most", `${lq.show(p.xrp)} XRP and ${lq.show(a.limits.token_max)} ${name} (the pool takes both in its own ratio)`], ["You get about", `${lq.show(p.lp)} LP tokens`]);
      text = `Add liquidity: ${lq.show(p.xrp)} XRP and up to ${lq.show(a.limits.token_max)} ${name} to the XRP / ${name} pool`;
    } else {
      const given = a.req.mode === "xrp" ? `${lq.show(p.xrp)} XRP` : `${lq.show(p.token)} ${name}`;
      lines.push(["You add at most", given], ["You get exactly", `${lq.show(a.limits.lp_out)} LP tokens`], ["Swap inside the pool", `about ${lq.show(p.impact_bps / 100, 3)} %`]);
      text = `Add liquidity: up to ${given} to the XRP / ${name} pool for ${lq.show(a.limits.lp_out)} LP tokens`;
    }
    lines.push(["Your pool share after", pct((a.lp_balance + p.lp) / (a.pool.lp_supply + p.lp))], ["You earn", `${lq.show(a.pool.fee * 100, 3)} % of every trade in this pool, shared by all liquidity providers`]);
    if (a.new_lp_line) lines.push(["LP token line", "New: it keeps 0.2 XRP locked while you hold LP tokens"]);
    lines.push(["Memo", "Added liquidity with XRPL TOOLS by xrpl.army"]);
    return { title, text, lines };
  }
  const share = a.req.all ? "all your LP tokens" : `${lq.show(p.lp)} LP tokens (${lq.show(a.req.percent, 4)} %)`;
  title = `Take out liquidity: XRP / ${name}`;
  lines.push(["You return", share]);
  if (a.req.mode === "both") {
    lines.push(["You get about", `${lq.show(p.xrp)} XRP + ${lq.show(p.token)} ${name}`]);
    text = `Take out liquidity: return ${share} of the XRP / ${name} pool for XRP and ${name}`;
  } else {
    const unit = a.req.mode === "xrp" ? "XRP" : name;
    lines.push(["You get about", `${lq.show(a.req.mode === "xrp" ? p.xrp : p.token)} ${unit}`], ["At least", `${lq.show(a.limits.least)} ${unit}`], ["Swap inside the pool", `about ${lq.show(p.impact_bps / 100, 3)} %`]);
    text = `Take out liquidity: return ${share} of the XRP / ${name} pool for at least ${lq.show(a.limits.least)} ${unit}`;
  }
  if (a.new_token_line) lines.push(["Trust line", `New ${name} trust line, set by the ledger (0.2 XRP reserve)`]);
  lines.push(["Memo", "Removed liquidity with XRPL TOOLS by xrpl.army"]);
  return { title, text, lines };
}

async function txOrNull(hash) {
  try {
    return (await request({ command: "tx", transaction: String(hash).toUpperCase() })).result;
  } catch (err) {
    if (err?.data?.error === "txnNotFound") return null;
    throw err;
  }
}

const sides = (row) => ({ token: row.token, lp: row.lp });

async function verifyLiquidity(hash, expected, row) {
  if (!/^[0-9A-F]{64}$/i.test(String(hash || ""))) return { state: "pending" };
  const res = await txOrNull(hash);
  return res ? lq.evaluateLiquidity(res, expected, sides(row)) : { state: "pending" };
}

async function findLiquidity(expected, startLedger, row) {
  const res = await request({ command: "account_tx", account: expected.Account, ledger_index_min: startLedger ? Number(startLedger) : -1, ledger_index_max: -1, limit: 30, forward: false });
  for (const item of res.result?.transactions || []) {
    const tx = item.tx_json || item.tx;
    if (!tx || tx.TransactionType !== expected.TransactionType) continue;
    const v = lq.evaluateLiquidity({ ...item, tx_json: tx }, expected, sides(row));
    if (v.state === "success" || v.state === "failed") return { ...v, hash: item.hash || tx.hash };
  }
  return { state: "pending" };
}

async function finish(row, status, extra = {}) {
  let next = { ...row, status, ...extra, finished_at: Date.now() };
  if (status === "success") {
    try {
      const v = await verifyLiquidity(next.tx_hash, next.expected, next);
      if (v.state === "success") next = { ...next, changes: v.changes };
    } catch (err) {
      logger.warn({ err: err?.message, liquidity_id: row.uid }, "[LIQUIDITY] changes not read");
    }
  }
  await saveRow(next);
  logger.info({ liquidity_id: row.uid, action: row.action, status, code: next.code || null, tx_hash: next.tx_hash || null }, "[LIQUIDITY] finished");
  return next;
}

const advance = (row) => advanceRequest(row, {
  save: saveRow,
  finish,
  verify: (hash, expected) => verifyLiquidity(hash, expected, row),
  find: (expected, startLedger) => findLiquidity(expected, startLedger, row),
  mismatch: "The signed transaction is not the one you approved."
});

function successMessage(row) {
  const c = row.changes;
  const name = row.token_name;
  if (row.action === "vote") return "Your vote is on the ledger. The pool's fee now follows the new mix of votes.";
  if (row.action === "bid") return `You hold the auction slot: your trades in this pool pay the lower fee for up to 24 hours${c && c.lp < 0 ? ` (paid ${lq.show(-c.lp)} LP tokens)` : ""}.`;
  if (!c) return row.action === "deposit" ? "Liquidity added." : "Liquidity taken out.";
  const parts = (sign) => [c.xrp * sign > 0 ? `${lq.show(Math.abs(c.xrp))} XRP` : null, c.token * sign > 0 ? `${lq.show(Math.abs(c.token))} ${name}` : null].filter(Boolean).join(" and ");
  if (row.action === "deposit") return `Liquidity added: ${parts(-1) || "–"}. You got ${lq.show(c.lp)} LP tokens.`;
  return `Liquidity taken out: you got ${parts(1) || "–"} for ${lq.show(Math.abs(c.lp))} LP tokens.`;
}

function statusBody(row, network) {
  const messages = {
    pending: row.late ? XAMAN_LATE : row.provider === "XAMAN" ? (row.opened ? "Opened in Xaman, waiting for your signature…" : "Scan the QR code with Xaman or open the request on your phone.") : "Confirm in your wallet app…",
    submitted: "Signed. Waiting for the ledger to validate it…",
    success: successMessage(row),
    failed: row.message || lq.failText(row.code, row.token_name) || `It failed on the ledger (${row.code || "unknown"}). Nothing changed.`,
    rejected: row.message || "You declined the request in your wallet. Nothing changed.",
    expired: row.message || "The request expired before it was signed. Nothing changed."
  };
  return {
    ok: true, liquidity_id: row.uid, action: row.action, provider: row.provider, status: row.status, final: isFinal(row.status), late: !!row.late,
    message: messages[row.status] || "", tx_hash: row.tx_hash || null, ledger_index: row.ledger_index ?? null,
    explorer_url: explorerTxUrl(network, row.tx_hash), code: row.code || null
  };
}

const rowFor = (owner, provider, action, tx, startLedger) => ({
  uid: randomHex(16), user_id: owner.user_account_id, wallet: owner.wallet_address, provider, status: "pending",
  action: action.req.action, mode: action.req.mode, pool: action.pool.account, token: action.pool.issue, token_name: sw.tokenName(action.pool.issue), lp: action.pool.lp,
  expected: tx, start_ledger: startLedger, created_at: Date.now()
});

/** Settings, gate and the built action. Answers the request itself and returns null when it can't go on. */
async function prepare(req, res, account, body) {
  const settings = await swaps.swapSettings();
  const blocked = await swaps.swapGate(req.owner, settings);
  if (blocked) { blockedAnswer(res, blocked); return null; }
  const built = await buildAction(account, body, settings);
  if (built.status) { res.status(built.status).json(built.body); return null; }
  if (built.action.preview.impact_bps > lq.IMPACT_CONFIRM_BPS && body?.impact_confirmed !== true) {
    res.status(409).json({ ok: false, error: impactText(built.action.preview.impact_bps), code: "IMPACT_CONFIRM", field: "amount" });
    return null;
  }
  return { settings, action: built.action };
}

async function liquidityIntent(req, res, signer, body) {
  let ready;
  let prepared;
  try {
    ready = await prepare(req, res, signer.wallet, body);
    if (!ready) return undefined;
    const startLedger = await pay.validatedLedgerIndex();
    prepared = await autofill({ ...ready.action.tx, LastLedgerSequence: startLedger + LEDGER_WINDOW });
  } catch (err) {
    if (err?.code?.startsWith?.("POOL_")) return xrplDown(res, err, "passkey start");
    return prepareFailed(res, err);
  }
  const expected = { ...ready.action.tx, Sequence: prepared.Sequence, LastLedgerSequence: prepared.LastLedgerSequence };
  if (!lq.liquidityInScope(prepared, expected) || !prepared.LastLedgerSequence) return res.status(400).json({ ok: false, error: "unsupported webauthn signing scope", code: "TX_SCOPE_BLOCKED" });
  const intent = await startIntent(signer, { prepared, scope: "LIQUIDITY", preferred: body?.credential_id, details: { action: ready.action.req.action, mode: ready.action.req.mode } });
  const row = rowFor(req.owner, "WEBAUTHN", ready.action, prepared, null);
  await saveRow(row);
  await setJson(intentKey(intent.intent_uid), row.uid, REQUEST_TTL_SEC);
  return res.json({ ...intent, liquidity_id: row.uid, finish_path: "/liquidity/passkey/finish" });
}

/** The part of a request body that describes the change. */
const fields = (b) => ({ pool: b?.pool, action: b?.action, mode: b?.mode, amount: b?.amount, percent: b?.percent, fee: b?.fee, limit_bps: b?.limit_bps, impact_confirmed: b?.impact_confirmed === true });

export function liquidityRouter() {
  const r = Router();

  // The pool and the user's share of it, for the Liquidity tab.
  r.get("/liquidity/info", requireSession, rateLimit("liquidity:info", 60, 60), async (req, res) => {
    const owner = req.owner;
    const settings = await swaps.swapSettings();
    const maintenance = !owner.access?.isAdmin && (await getSetting("app.maintenance_mode"));
    const m = await signMethod(owner);
    try {
      swaps.poolNetworkCheck(settings.network);
      const { pool, acct, lp } = await liq.readLiquidity(owner.wallet_address, String(req.query.pool || ""));
      const xrpMax = BigInt(acct.summary.available_drops || 0) - (lp ? 0n : acct.reserveInc);
      return res.json({
        ok: true,
        enabled: !settings.problem && !maintenance && !!m.method,
        method: m.method,
        reason: settings.problem?.error || (maintenance ? "Maintenance in progress: trading is paused." : m.reason || null),
        pool: pool.account,
        token: { currency: pool.issue.currency, issuer: pool.issue.issuer, name: sw.tokenName(pool.issue) },
        reserves: { xrp: pool.xrp, token: pool.token },
        lp_supply: pool.lp_supply,
        trading_fee_pct: pool.fee * 100,
        price_token_per_xrp: pool.xrp > 0 ? pool.token / pool.xrp : null,
        activated: acct.summary.activated,
        xrp_available: sw.fromUnits(xrpMax > 0n ? xrpMax : 0n),
        token_balance: sw.fromUnits(acct.line && acct.line.balance_units > 0n ? acct.line.balance_units : 0n),
        token_trustline: !!acct.line,
        token_frozen: !!acct.line?.frozen || (acct.issuerFlags & 0x00400000) !== 0 || pool.frozen,
        position: liq.position(pool, lp),
        // Fee vote and auction slot (liquidity providers): the votes as the ledger keeps them, the slot priced now.
        votes: { count: pool.votes.length, slots: lq.VOTE_SLOTS, mine: pool.votes.find((v) => v.account === owner.wallet_address) ? pool.votes.find((v) => v.account === owner.wallet_address).fee_units / 1000 : null,
          weight_pct: pool.lp_supply > 0 && lp ? (lp.balance / pool.lp_supply) * 100 : 0, counts: lq.voteEffect(pool, owner.wallet_address, lp?.balance || 0, pool.fee_units).counts && !!lp },
        slot: slotView(pool, owner.wallet_address),
        slippage_bps: { min: 0, max: lq.MAX_SLIP_BPS, default: lq.DEFAULT_SLIP_BPS }
      });
    } catch (err) {
      return xrplDown(res, err, "info");
    }
  });

  // Check before the review: same checks as on start, nothing is created.
  r.post("/liquidity/check", requireSession, rateLimit("liquidity:check", 60, 60), async (req, res) => {
    const settings = await swaps.swapSettings();
    if (settings.problem) return res.status(403).json({ ok: false, error: settings.problem.error, code: settings.problem.code });
    try {
      const built = await buildAction(req.owner.wallet_address, fields(req.body), settings);
      if (built.status) return res.status(built.status).json(built.body);
      const d = describe(built.action);
      const p = built.action.preview;
      return res.json({
        ok: true, title: d.title, lines: d.lines,
        preview: { xrp: p.xrp, token: p.token, lp: p.lp, share_after: p.share_after === undefined ? null : (built.action.lp_balance + p.lp) / (built.action.pool.lp_supply + p.lp), impact_bps: p.impact_bps },
        impact_warning: p.impact_bps > lq.IMPACT_CONFIRM_BPS ? impactText(p.impact_bps) : null
      });
    } catch (err) {
      return xrplDown(res, err, "check");
    }
  });

  r.post("/liquidity/start", requireSession, async (req, res) => {
    const owner = req.owner;
    const m = await signMethod(owner);
    if (m.method === "WEBAUTHN") return res.status(409).json({ ok: false, error: "passkey wallets sign in this browser", code: "USE_PASSKEY_SIGNER" });
    if (!m.method) return res.status(409).json({ ok: false, error: m.reason, code: m.code || "LIQUIDITY_UNAVAILABLE" });
    let ready;
    let startLedger;
    try {
      ready = await prepare(req, res, owner.wallet_address, fields(req.body));
      if (!ready) return undefined;
      startLedger = await pay.validatedLedgerIndex();
    } catch (err) {
      return xrplDown(res, err, "start");
    }
    if (!startLedger) return xrplDown(res, new Error("no validated ledger"), "start");
    const tx = { ...ready.action.tx, LastLedgerSequence: startLedger + LEDGER_WINDOW };
    const row = rowFor(owner, m.method, ready.action, tx, startLedger);
    const d = describe(ready.action);
    if (m.method === "XAMAN") {
      let out;
      try {
        out = await xaman.createTransaction(tx, { instruction: `${d.text} on ${await getSetting("app.name")}`, returnUrl: `${getEnv().publicUrl}/wallet` });
      } catch (err) {
        logger.error({ err: err.message }, "[LIQUIDITY] xaman payload create failed");
        return res.status(502).json({ ok: false, error: "Xaman request could not be created", code: "XAMAN_START_FAILED" });
      }
      if (!out) return res.status(503).json({ ok: false, error: "Xaman unavailable", code: "XAMAN_UNAVAILABLE" });
      await saveRow({ ...row, xaman_uuid: out.uuid });
      return res.json({ ok: true, liquidity_id: row.uid, provider: "XAMAN", qr: out.qr, open_url: out.open_url });
    }
    await askWalletConnect({ owner, tx, row, load: () => getJson(liqKey(row.uid)), save: saveRow });
    return res.json({ ok: true, liquidity_id: row.uid, provider: "WALLETCONNECT" });
  });

  r.get("/liquidity/status/:uid", requireSession, rateLimit("liquidity:poll", 240, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    if (!/^[0-9a-f]{32}$/.test(uid)) return res.status(400).json({ ok: false, error: "request id required", code: "INVALID_PAYLOAD" });
    let row = await getJson(liqKey(uid));
    if (!row || row.wallet !== req.owner.wallet_address || Number(row.user_id) !== Number(req.owner.user_account_id)) {
      return res.status(404).json({ ok: false, error: "request not found", code: "LIQUIDITY_NOT_FOUND" });
    }
    try {
      row = await advance(row);
    } catch (err) {
      logger.warn({ err: err?.message, liquidity_id: uid }, "[LIQUIDITY] status check failed, will retry");
    }
    return res.json(statusBody(row, await getSetting("xrpl.network")));
  });

  // Withdraw a request that still waits in Xaman (the request, not liquidity: that is action "withdraw" on start).
  r.post("/liquidity/withdraw/:uid", requireSession, rateLimit("liquidity:cancel", 20, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    const row = /^[0-9a-f]{32}$/.test(uid) ? await getJson(liqKey(uid)) : null;
    if (!row || row.wallet !== req.owner.wallet_address || Number(row.user_id) !== Number(req.owner.user_account_id)) return res.status(404).json({ ok: false, error: "request not found", code: "LIQUIDITY_NOT_FOUND" });
    if (row.status !== "pending") return res.status(409).json({ ok: false, error: "already signed, it can no longer be withdrawn", code: "LIQUIDITY_NOT_PENDING" });
    const canceled = row.provider === "XAMAN" ? await xaman.cancelPayload(row.xaman_uuid) : false;
    if (canceled) await finish(row, "rejected", { code: "CANCELED", message: "Withdrawn. Nothing changed." });
    return res.json({ ok: true, canceled });
  });

  r.post("/liquidity/passkey/start", requireSession, async (req, res) => {
    const signer = await passkeySigner(req, res);
    if (!signer) return undefined;
    return liquidityIntent(req, res, signer, { ...fields(req.body), credential_id: req.body?.credential_id });
  });

  r.post("/liquidity/passkey/finish", requireSession, (req, res) =>
    finishIntent(req, res, {
      accepts: (intent) => ["AMMDeposit", "AMMWithdraw", "AMMVote", "AMMBid"].includes(intent.tx_type),
      scopes: ["LIQUIDITY"],
      onResult: async (intentUid, result) => {
        const uid = await getJson(intentKey(intentUid));
        const row = uid ? await getJson(liqKey(uid)) : null;
        if (!row) return logger.warn({ intent_uid: intentUid }, "[LIQUIDITY] passkey result without its row");
        if (result.status === "SUBMITTED") return saveRow({ ...row, status: "submitted", tx_hash: result.txHash });
        const status = result.status === "VALIDATED" ? "success" : result.status === "EXPIRED" ? "expired" : "failed";
        await finish({ ...row, tx_hash: result.txHash || row.tx_hash }, status, { tx_hash: result.txHash || undefined, ledger_index: result.ledgerIndex, code: result.errorCode });
        return undefined;
      }
    }));

  return r;
}
