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
import * as pay from "../xrpl/payment.js";
import { watchAccount } from "../xrpl/watch.js";
import * as xaman from "../providers/xaman.js";
import * as wc from "../providers/walletconnect.js";
import { getActiveCredentials } from "../webauthn/store.js";
import { logger } from "../lib/logger.js";

const SEND_TTL_SEC = 30 * 60;
const LEDGER_WINDOW = 300; // LastLedgerSequence = validated + 300 (about 15-20 minutes)
const XAMAN_EXPIRE_MIN = 10;
const WC_EXPIRY_SEC = 600;
const SCAN_EVERY_MS = 4_000;

const xrp = (drops) => String(dropsToXrp(String(drops)));
const sendKey = (uid) => `send:${uid}`;

function publicSummary(s) {
  return {
    activated: s.activated,
    balance_xrp: xrp(s.balance_drops),
    reserve_xrp: xrp(s.reserve_drops),
    available_xrp: xrp(s.available_drops),
    reserve_base_xrp: xrp(s.reserve_base_drops),
    owner_count: s.owner_count
  };
}

/** How this session signs payments: "XAMAN" | "WALLETCONNECT" | "WEBAUTHN" | null (+ reason). */
async function sendMethod(owner) {
  if (owner.provider === "XAMAN") {
    const cfg = await xaman.xamanConfig();
    return cfg.enabled && cfg.configured ? { method: "XAMAN" } : { method: null, reason: "Xaman is not available on this instance right now." };
  }
  if (owner.provider === "WALLETCONNECT") {
    const cfg = await wc.wcConfig();
    if (!cfg.enabled || !cfg.configured) return { method: null, reason: "WalletConnect is not available on this instance right now." };
    const topic = String(owner.provider_meta?.wc_topic || "");
    const active = topic ? await wc.topicIsActive(topic) : false;
    if (active === false) return { method: null, reason: "Your WalletConnect session has ended. Disconnect and connect your wallet again to send.", code: "WC_SESSION_GONE" };
    return { method: "WALLETCONNECT" };
  }
  if (owner.provider === "WEBAUTHN") {
    const creds = await getActiveCredentials(owner.user_account_id, owner.wallet_address);
    return creds.length ? { method: "WEBAUTHN" } : { method: null, reason: "No active passkey for this wallet." };
  }
  return { method: null, reason: "This login cannot sign payments." };
}

function explorerTxUrl(network, hash) {
  const base = pay.EXPLORERS[network] || pay.EXPLORERS.mainnet;
  return hash ? `${base}/transactions/${hash}` : "";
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
  await setJson(sendKey(row.uid), next, SEND_TTL_SEC);
  const logStatus = { success: "VALIDATED", failed: "FAILED", rejected: "REJECTED", expired: "EXPIRED" }[status];
  await logPaymentUpdate(row.uid, { status: logStatus, txHash: extra.tx_hash, ledgerIndex: extra.ledger_index, errorCode: extra.code });
  return next;
}

function statusBody(row, network) {
  const messages = {
    pending: row.provider === "XAMAN" ? (row.opened ? "Opened in Xaman, waiting for your signature…" : "Scan the QR code with Xaman or open the request on your phone.") : "Confirm the payment in your wallet app…",
    submitted: "Signed. Waiting for the ledger to validate it…",
    success: `Validated in ledger ${row.ledger_index ?? ""}.`,
    failed: row.message || `The payment failed on the ledger (${row.code || "unknown"}).`,
    rejected: row.message || "You declined the request in your wallet.",
    expired: row.message || "The request expired before it was signed. Nothing was sent."
  };
  return {
    ok: true,
    send_id: row.uid,
    provider: row.provider,
    status: row.status,
    final: ["success", "failed", "rejected", "expired"].includes(row.status),
    message: messages[row.status] || "",
    tx_hash: row.tx_hash || null,
    ledger_index: row.ledger_index ?? null,
    explorer_url: explorerTxUrl(network, row.tx_hash),
    code: row.code || null
  };
}

/** Advance a pending send by asking Xaman / the ledger. Returns the (possibly updated) row. */
async function advance(row) {
  if (["success", "failed", "rejected", "expired"].includes(row.status)) return row;
  const expected = row.expected;

  // 1) Learn the hash from the wallet side.
  if (!row.tx_hash && row.provider === "XAMAN") {
    const r = await xaman.getPaymentResult(row.xaman_uuid);
    if (r.state === "pending") {
      if (r.opened && !row.opened) { row = { ...row, opened: true }; await setJson(sendKey(row.uid), row, SEND_TTL_SEC); }
    } else if (r.state === "rejected") {
      return finish(row, "rejected", { code: "USER_DECLINED" });
    } else if (r.state === "expired") {
      return finish(row, "expired", { code: "PAYLOAD_EXPIRED" });
    } else if (r.state === "signed") {
      if (r.account && r.account !== expected.Account) {
        return finish(row, "failed", { code: "ACCOUNT_MISMATCH", message: "Xaman signed with a different account than the one you are logged in with." });
      }
      if (!/^[0-9A-F]{64}$/.test(r.txid)) return finish(row, "failed", { code: "NO_TXID", message: "Xaman did not return a transaction id." });
      row = { ...row, status: "submitted", tx_hash: r.txid };
      await setJson(sendKey(row.uid), row, SEND_TTL_SEC);
    } else {
      return finish(row, "failed", { code: r.reason || "XAMAN_INVALID", message: "The Xaman request could not be verified." });
    }
  }
  if (!row.tx_hash && row.provider === "WALLETCONNECT" && row.wc_error) {
    return finish(row, "rejected", { code: "USER_DECLINED", message: `Your wallet did not sign: ${row.wc_error}` });
  }

  // 2) Ledger: a known hash is verified directly; a WalletConnect send without hash is searched for.
  if (row.tx_hash) {
    const v = await pay.verifyPaymentOnLedger(row.tx_hash, expected);
    if (v.state === "success") return finish(row, "success", { ledger_index: v.ledger_index });
    if (v.state === "failed") return finish(row, "failed", { code: v.code, ledger_index: v.ledger_index });
    if (v.state === "mismatch") return finish(row, "failed", { code: v.code, message: "The signed transaction is not the payment you approved." });
  } else if (row.provider === "WALLETCONNECT" && Date.now() - (row.last_scan_at || 0) > SCAN_EVERY_MS) {
    row = { ...row, last_scan_at: Date.now() };
    await setJson(sendKey(row.uid), row, SEND_TTL_SEC);
    const found = await pay.findMatchingPayment(expected, row.start_ledger);
    if (found.state === "success") return finish(row, "success", { tx_hash: found.hash, ledger_index: found.ledger_index });
    if (found.state === "failed") return finish(row, "failed", { tx_hash: found.hash, code: found.code, ledger_index: found.ledger_index });
  }

  // 3) Expiry: past LastLedgerSequence nothing can validate any more.
  if (row.status !== "pending" || Date.now() - row.created_at > 60_000) {
    const current = await pay.validatedLedgerIndex().catch(() => null);
    if (current && current > expected.LastLedgerSequence) {
      if (row.provider === "WALLETCONNECT" && !row.tx_hash) {
        const found = await pay.findMatchingPayment(expected, row.start_ledger);
        if (found.state === "success") return finish(row, "success", { tx_hash: found.hash, ledger_index: found.ledger_index });
      }
      return finish(row, "expired", { code: "LEDGER_EXPIRED" });
    }
  }
  return row;
}

export function sendRouter() {
  const r = Router();
  const pollLimiter = rateLimit("send:poll", 240, 60);

  // My Account data ----------------------------------------------------------------
  r.get("/wallet/summary", requireSession, async (req, res) => {
    const owner = req.owner;
    const network = await getSetting("xrpl.network");
    const enabled = await getSetting("payments.send_enabled");
    const maintenance = !owner.access?.isAdmin && (await getSetting("app.maintenance_mode"));
    const m = await sendMethod(owner);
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
        payment: { destination: parsed.tx.Destination, amount_xrp: xrp(parsed.tx.Amount), destination_tag: parsed.tx.DestinationTag ?? null, memo: pay.memoText(parsed.tx) },
        sender: publicSummary(check.sender)
      });
    } catch (err) {
      return xrplDown(res, err, "check");
    }
  });

  r.post("/send/start", requireSession, async (req, res) => {
    const owner = req.owner;
    const m = await sendMethod(owner);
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
        out = await xaman.createPayment(tx, {
          expireMinutes: XAMAN_EXPIRE_MIN,
          instruction: `Send ${xrp(tx.Amount)} XRP from ${appName}`,
          returnUrl: `${getEnv().publicUrl}/wallet`
        });
      } catch (err) {
        logger.error({ err: err.message }, "[SEND] xaman payload create failed");
        return res.status(502).json({ ok: false, error: "Xaman request could not be created", code: "XAMAN_START_FAILED" });
      }
      if (!out) return res.status(503).json({ ok: false, error: "Xaman unavailable", code: "XAMAN_UNAVAILABLE" });
      await setJson(sendKey(uid), { ...row, xaman_uuid: out.uuid }, SEND_TTL_SEC);
      await logPaymentStart({ sendUid: uid, userId: owner.user_account_id, wallet: owner.wallet_address, provider: "XAMAN", tx });
      return res.json({ ok: true, send_id: uid, provider: "XAMAN", qr: out.qr, open_url: out.open_url, payment: { destination: tx.Destination, amount_xrp: xrp(tx.Amount), destination_tag: tx.DestinationTag ?? null, network } });
    }

    // WalletConnect: the request promise lives in this process; its outcome is written to Redis.
    const topic = String(owner.provider_meta?.wc_topic || "");
    const chainId = await wc.sessionChain(topic, String(owner.provider_meta?.wc_chainId || ""));
    await setJson(sendKey(uid), row, SEND_TTL_SEC);
    await logPaymentStart({ sendUid: uid, userId: owner.user_account_id, wallet: owner.wallet_address, provider: "WALLETCONNECT", tx });
    wc.requestSignAndSubmit({ topic, chainId, tx, expirySec: WC_EXPIRY_SEC })
      .then(async (hash) => {
        const prev = (await getJson(sendKey(uid))) || row;
        if (prev.status !== "pending") return;
        await setJson(sendKey(uid), hash ? { ...prev, status: "submitted", tx_hash: hash } : { ...prev, status: "submitted" }, SEND_TTL_SEC);
      })
      .catch(async (err) => {
        const prev = (await getJson(sendKey(uid))) || row;
        if (prev.status !== "pending") return;
        await setJson(sendKey(uid), { ...prev, wc_error: String(err?.message || "declined or timed out").slice(0, 160) }, SEND_TTL_SEC);
      });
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

  r.post("/send/cancel/:uid", requireSession, async (req, res) => {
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
