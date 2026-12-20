// Send and receive.
// Every payment is signed in the user's own wallet: Xaman (payload), WalletConnect (xrpl_signTransaction)
// or the passkey wallet in this browser (routes/webauthn.js /webauthn/sign/payment/*).
// Safeguards:
//  - destination checks before signing (not activated, destination tag required, deposit auth, disallow XRP);
//  - pending requests live in Redis bound to the wallet that started them;
//  - "success" only after the validated ledger shows the exact approved payment;
//  - WalletConnect without a returned hash is resolved from the sender's validated transactions.
import { Router } from "express";
import QRCode from "qrcode";
import { dropsToXrp } from "xrpl";
import { getEnv } from "../config/env.js";
import { getSetting } from "../services/settings.js";
import { randomHex } from "../lib/crypto.js";
import { getJson, setJson } from "../db/redis.js";
import { rateLimit, requireSession, sendRateLimited } from "../middleware/security.js";
import { sendGate, maxPaymentDrops, logPaymentStart, logPaymentUpdate } from "../services/payments.js";
import { memoText } from "../xrpl/memo.js";
import * as pay from "../xrpl/payment.js";
import { request } from "../xrpl/client.js";
import * as sw from "../xrpl/swap.js";
import { watchAccount } from "../xrpl/watch.js";
import * as xaman from "../providers/xaman.js";
import { REQUEST_TTL_SEC, LEDGER_WINDOW, XAMAN_LATE, advanceRequest, askWalletConnect, explorerTxUrl, isFinal, signMethod } from "../services/wallet_requests.js";
import { logger } from "../lib/logger.js";

const xrp = (drops) => String(dropsToXrp(String(drops)));
const sendKey = (uid) => `send:${uid}`;

function publicSummary(s) {
  return {
    activated: s.activated,
    balance_xrp: xrp(s.balance_drops),
    reserve_xrp: xrp(s.reserve_drops),
    available_xrp: xrp(s.available_drops),
    reserve_base_xrp: xrp(s.reserve_base_drops),
    reserve_inc_xrp: s.reserve_inc_drops == null ? null : xrp(s.reserve_inc_drops),
    owner_count: s.owner_count
  };
}

function badRequest(res, parsed) {
  return res.status(400).json({ ok: false, error: parsed.error, code: "INVALID_PAYMENT", field: parsed.field });
}

function xrplDown(res, err, what) {
  logger.error({ err: err?.message }, `[SEND] ${what} failed`);
  return res.status(502).json({ ok: false, error: "the XRPL node did not answer, please retry", code: "XRPL_UNAVAILABLE" });
}

function parseMarker(raw) {
  if (!raw) return undefined;
  try {
    const m = JSON.parse(Buffer.from(String(raw), "base64url").toString("utf8"));
    if (m && typeof m === "object" && Number.isInteger(m.ledger) && Number.isInteger(m.seq)) return { ledger: m.ledger, seq: m.seq };
  } catch {}
  return null;
}

/** Final answer for a pending send, persisted in Redis and the payment log. */
async function finish(row, status, extra = {}) {
  const next = { ...row, status, ...extra, finished_at: Date.now() };
  await setJson(sendKey(row.uid), next, REQUEST_TTL_SEC);
  const logStatus = { success: "VALIDATED", failed: "FAILED", rejected: "REJECTED", expired: "EXPIRED" }[status];
  await logPaymentUpdate(row.uid, { status: logStatus, txHash: extra.tx_hash, ledgerIndex: extra.ledger_index, errorCode: extra.code });
  return next;
}

function statusBody(row, network) {
  const messages = {
    pending: row.late ? XAMAN_LATE : row.provider === "XAMAN" ? (row.opened ? "Opened in Xaman, waiting for your signature…" : "Scan the QR code with Xaman or open the request on your phone.") : "Confirm the payment in your wallet app…",
    submitted: "Signed. Waiting for the ledger to validate it…",
    success: `Validated in ledger ${row.ledger_index ?? ""}.`,
    failed: row.message || `The payment failed on the ledger (${row.code || "unknown"}).`,
    rejected: row.message || "You declined the request in your wallet.",
    expired: row.message || (row.code === "PAYLOAD_EXPIRED" ? "The request timed out after 60 seconds. Nothing was sent. Please start again." : "The request expired before it was signed. Nothing was sent.")
  };
  return {
    ok: true,
    send_id: row.uid,
    provider: row.provider,
    status: row.status,
    final: isFinal(row.status),
    late: !!row.late, // timed out in Xaman after it was opened: only the ledger is asked
    message: messages[row.status] || "",
    tx_hash: row.tx_hash || null,
    ledger_index: row.ledger_index ?? null,
    explorer_url: explorerTxUrl(network, row.tx_hash),
    code: row.code || null
  };
}

const advance = (row) => advanceRequest(row, {
  save: (r) => setJson(sendKey(r.uid), r, REQUEST_TTL_SEC),
  finish,
  verify: pay.verifyPaymentOnLedger,
  find: pay.findMatchingPayment,
  mismatch: "The signed transaction is not the payment you approved."
});

/**
 * What the account holds next to XRP, for the cards on top of My Account: RLUSD (if the network has it) and how many
 * trust lines and open offers it has. null when the node can't tell right now: the cards then leave it out.
 */
async function holdings(account, network) {
  try {
    const at = { account, ledger_index: "validated", limit: 400 };
    const [lines, offers] = await Promise.all([
      request({ command: "account_lines", ...at }).then((r) => r.result?.lines || []),
      request({ command: "account_offers", ...at }).then((r) => r.result?.offers || [])
    ]);
    const token = sw.rlusdFor(network);
    const line = token ? sw.tokenLine(lines, token) : null;
    return {
      rlusd: token ? { balance: line ? sw.fromUnits(line.balance_units > 0n ? line.balance_units : 0n) : "0", trustline: !!line, frozen: !!line?.frozen } : null,
      trust_lines: lines.length,
      offers: offers.length
    };
  } catch (err) {
    if (err?.data?.error === "actNotFound") return { rlusd: null, trust_lines: 0, offers: 0 };
    logger.warn({ err: err?.message }, "[WALLET] holdings not read");
    return null;
  }
}

export function sendRouter() {
  const r = Router();
  const pollLimiter = rateLimit("send:poll", 240, 60);

  // My Account data ----------------------------------------------------------------
  r.get("/wallet/summary", requireSession, rateLimit("wallet:summary", 60, 60), async (req, res) => {
    const owner = req.owner;
    const network = await getSetting("xrpl.network");
    const enabled = await getSetting("payments.send_enabled");
    const maintenance = !owner.access?.isAdmin && (await getSetting("app.maintenance_mode"));
    const m = await signMethod(owner);
    let summary;
    try {
      summary = await pay.accountSummary(owner.wallet_address);
    } catch (err) {
      return xrplDown(res, err, "summary");
    }
    return res.json({
      ok: true,
      address: owner.wallet_address,
      network,
      explorer: pay.EXPLORERS[network] || pay.EXPLORERS.mainnet,
      ...publicSummary(summary),
      holdings: summary.activated ? await holdings(owner.wallet_address, network) : { rlusd: null, trust_lines: 0, offers: 0 },
      send: {
        enabled: enabled && !maintenance && !!m.method,
        method: m.method,
        reason: !enabled ? "Sending is turned off on this instance." : maintenance ? "Maintenance in progress: sending is paused." : m.reason || null,
        code: m.code || null,
        max_xrp: await getSetting("payments.max_xrp")
      }
    });
  });

  r.get("/wallet/history", requireSession, rateLimit("wallet:history", 60, 60), async (req, res) => {
    const marker = parseMarker(req.query.marker);
    if (marker === null) return res.status(400).json({ ok: false, error: "invalid marker", code: "INVALID_MARKER" });
    try {
      const out = await pay.paymentHistory(req.owner.wallet_address, { limit: 25, marker });
      const network = await getSetting("xrpl.network");
      return res.json({
        ok: true,
        entries: out.entries.map((e) => ({ ...e, explorer_url: explorerTxUrl(network, e.hash) })),
        marker: out.marker ? Buffer.from(JSON.stringify(out.marker)).toString("base64url") : null
      });
    } catch (err) {
      return xrplDown(res, err, "history");
    }
  });

  // Live updates (server-sent events): "changed" when a confirmed transaction touched the account.
  r.get("/wallet/events", requireSession, rateLimit("wallet:events", 60, 60), (req, res) => {
    let stop = () => {};
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      stop = watchAccount(req.owner.wallet_address, (e) => send("changed", e));
    } catch {
      return res.status(503).json({ ok: false, error: "live updates are not available right now", code: "LIVE_UNAVAILABLE" });
    }
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    send("ready", {});
    const beat = setInterval(() => res.write(": still here\n\n"), 25_000);
    // The browser connects again by itself; that checks the login again.
    const end = setTimeout(() => res.end(), 15 * 60_000);
    res.on("close", () => {
      clearInterval(beat);
      clearTimeout(end);
      stop();
    });
    return undefined;
  });

  r.get("/wallet/receive", requireSession, async (req, res) => {
    const raw = String(req.query.tag ?? "").trim();
    if (raw && !/^\d{1,10}$/.test(raw)) return res.status(400).json({ ok: false, error: "tag must be a whole number", code: "INVALID_TAG" });
    if (raw && Number(raw) > 4294967295) return res.status(400).json({ ok: false, error: "tag must be at most 4294967295", code: "INVALID_TAG" });
    const uri = pay.receiveUri(req.owner.wallet_address, raw ? Number(raw) : undefined);
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 260, errorCorrectionLevel: "M" });
    return res.json({ ok: true, address: req.owner.wallet_address, destination_tag: raw ? Number(raw) : null, uri, qr });
  });

  // Send ------------------------------------------------------------------------------
  r.post("/send/check", requireSession, rateLimit("send:check", 60, 60), async (req, res) => {
    const parsed = pay.parsePaymentRequest(req.body, req.owner.wallet_address, { maxDrops: await maxPaymentDrops() });
    if (parsed.error) return badRequest(res, parsed);
    try {
      const check = await pay.checkPayment(parsed.tx);
      return res.json({
        ok: true,
        can_send: check.ok,
        errors: check.errors,
        warnings: check.warnings,
        destination: check.destination,
        payment: { destination: parsed.tx.Destination, amount_xrp: xrp(parsed.tx.Amount), destination_tag: parsed.tx.DestinationTag ?? null, memo: memoText(parsed.tx) },
        sender: publicSummary(check.sender)
      });
    } catch (err) {
      return xrplDown(res, err, "check");
    }
  });

  r.post("/send/start", requireSession, async (req, res) => {
    const owner = req.owner;
    const m = await signMethod(owner);
    if (m.method === "WEBAUTHN") {
      return res.status(409).json({ ok: false, error: "passkey wallets sign in this browser", code: "USE_PASSKEY_SIGNER" });
    }
    if (!m.method) return res.status(409).json({ ok: false, error: m.reason, code: m.code || "SEND_UNAVAILABLE" });
    const parsed = pay.parsePaymentRequest(req.body, owner.wallet_address, { maxDrops: await maxPaymentDrops() });
    if (parsed.error) return badRequest(res, parsed);
    const blocked = await sendGate(owner);
    if (blocked) {
      if (blocked.code === "RATE_LIMITED") return sendRateLimited(res, { retryAfterSec: blocked.retry_after_sec }, blocked.error);
      return res.status(blocked.status).json({ ok: false, error: blocked.error, code: blocked.code });
    }
    let startLedger;
    try {
      const check = await pay.checkPayment(parsed.tx);
      if (!check.ok) return res.status(409).json({ ok: false, error: check.errors[0].message, code: check.errors[0].code, field: check.errors[0].field, errors: check.errors });
      startLedger = await pay.validatedLedgerIndex();
    } catch (err) {
      return xrplDown(res, err, "start");
    }
    if (!startLedger) return xrplDown(res, new Error("no validated ledger"), "start");
    const tx = { ...parsed.tx, LastLedgerSequence: startLedger + LEDGER_WINDOW };
    const uid = randomHex(16);
    const row = {
      uid,
      user_id: owner.user_account_id,
      wallet: owner.wallet_address,
      provider: m.method,
      status: "pending",
      expected: tx,
      start_ledger: startLedger,
      created_at: Date.now()
    };
    const appName = await getSetting("app.name");
    const network = await getSetting("xrpl.network");

    if (m.method === "XAMAN") {
      let out;
      try {
        out = await xaman.createTransaction(tx, {
          instruction: `Send ${xrp(tx.Amount)} XRP from ${appName}`,
          returnUrl: `${getEnv().publicUrl}/wallet`
        });
      } catch (err) {
        logger.error({ err: err.message }, "[SEND] xaman payload create failed");
        return res.status(502).json({ ok: false, error: "Xaman request could not be created", code: "XAMAN_START_FAILED" });
      }
      if (!out) return res.status(503).json({ ok: false, error: "Xaman unavailable", code: "XAMAN_UNAVAILABLE" });
      await setJson(sendKey(uid), { ...row, xaman_uuid: out.uuid }, REQUEST_TTL_SEC);
      await logPaymentStart({ sendUid: uid, userId: owner.user_account_id, wallet: owner.wallet_address, provider: "XAMAN", tx });
      return res.json({ ok: true, send_id: uid, provider: "XAMAN", qr: out.qr, open_url: out.open_url, payment: { destination: tx.Destination, amount_xrp: xrp(tx.Amount), destination_tag: tx.DestinationTag ?? null, network } });
    }

    await logPaymentStart({ sendUid: uid, userId: owner.user_account_id, wallet: owner.wallet_address, provider: "WALLETCONNECT", tx });
    await askWalletConnect({ owner, tx, row, load: () => getJson(sendKey(uid)), save: (r) => setJson(sendKey(uid), r, REQUEST_TTL_SEC) });
    return res.json({ ok: true, send_id: uid, provider: "WALLETCONNECT", payment: { destination: tx.Destination, amount_xrp: xrp(tx.Amount), destination_tag: tx.DestinationTag ?? null, network } });
  });

  r.get("/send/status/:uid", requireSession, pollLimiter, async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    if (!/^[0-9a-f]{32}$/.test(uid)) return res.status(400).json({ ok: false, error: "send id required", code: "INVALID_PAYLOAD" });
    let row = await getJson(sendKey(uid));
    if (!row || row.wallet !== req.owner.wallet_address || Number(row.user_id) !== Number(req.owner.user_account_id)) {
      return res.status(404).json({ ok: false, error: "payment request not found", code: "SEND_NOT_FOUND" });
    }
    try {
      row = await advance(row);
    } catch (err) {
      logger.warn({ err: err?.message, send_id: uid }, "[SEND] status check failed, will retry");
    }
    return res.json(statusBody(row, await getSetting("xrpl.network")));
  });

  r.post("/send/cancel/:uid", requireSession, rateLimit("send:cancel", 20, 60), async (req, res) => {
    const uid = String(req.params.uid || "").trim();
    const row = /^[0-9a-f]{32}$/.test(uid) ? await getJson(sendKey(uid)) : null;
    if (!row || row.wallet !== req.owner.wallet_address) return res.status(404).json({ ok: false, error: "payment request not found", code: "SEND_NOT_FOUND" });
    if (row.status !== "pending") return res.status(409).json({ ok: false, error: "already signed, it can no longer be canceled", code: "SEND_NOT_PENDING" });
    // WalletConnect requests cannot be withdrawn: the wallet shows them until they expire, and if the user
    // signs anyway the status check still finds the payment on the ledger. The same goes for a Xaman request
    // that is already opened (Xaman refuses the cancel).
    const canceled = row.provider === "XAMAN" ? await xaman.cancelPayload(row.xaman_uuid) : false;
    if (canceled) await finish(row, "rejected", { code: "CANCELED", message: "Canceled. Nothing was sent." });
    return res.json({ ok: true, canceled });
  });

  return r;
}
