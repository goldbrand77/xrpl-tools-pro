// The user's side of a change a module asked for (services/signing.js): show it, start it in the user's wallet, follow it.
// There is no endpoint that accepts a transaction from the browser: only a module's server code can prepare one.
import { Router } from "express";
import { getEnv } from "../config/env.js";
import { getSetting } from "../services/settings.js";
import { rateLimit, requireSession } from "../middleware/security.js";
import { validatedLedgerIndex } from "../xrpl/payment.js";
import { autofill } from "../xrpl/client.js";
import { memoText } from "../xrpl/memo.js";
import { sameTransaction } from "../xrpl/actions.js";
import * as xaman from "../providers/xaman.js";
import { LEDGER_WINDOW, XAMAN_LATE, askWalletConnect, explorerTxUrl, isFinal, signMethod } from "../services/wallet_requests.js";
import { advanceSignRequest, claimStart, finishSignRequest, loadSignRequest, logSignStart, readSignRequest, releaseStart, saveSignRequest, submittedSignRequest } from "../services/signing.js";
import { UNKNOWN_MESSAGE, finishIntent, passkeySigner, prepareFailed, startIntent } from "../webauthn/signing.js";
import { logger } from "../lib/logger.js";

const MESSAGES = {
  ready: () => "",
  pending: (row) => row.late ? XAMAN_LATE : (row.provider === "XAMAN" ? (row.opened ? "Opened in Xaman, waiting for your signature…" : "Scan the QR code with Xaman or open the request on your phone.") : "Confirm the change in your wallet…"),
  submitted: (row) => row.code === "RESULT_UNKNOWN" ? UNKNOWN_MESSAGE : "Signed. Waiting for the ledger to validate it…",
  success: (row) => `Done. Validated in ledger ${row.ledger_index ?? ""}.`,
  failed: (row) => row.message || `The ledger did not accept the change (${row.code || "unknown"}).`,
  rejected: (row) => row.message || "You declined the request in your wallet. Nothing was changed.",
  expired: (row) => row.message || (row.code === "PAYLOAD_EXPIRED" ? "The request timed out after 60 seconds. Nothing was changed. Please start again." : "The request expired before it was signed. Nothing was changed.")
};

async function statusBody(row) {
  const network = await getSetting("xrpl.network");
  return {
    ok: true,
    sign_id: row.uid,
    status: row.status,
    final: isFinal(row.status),
    late: !!row.late,
    message: MESSAGES[row.status]?.(row) || "",
    tx_hash: row.tx_hash || null,
    ledger_index: row.ledger_index ?? null,
    explorer_url: explorerTxUrl(network, row.tx_hash),
    code: row.code || null
  };
}

export function signRouter() {
  const r = Router();

  const load = async (req, res, next) => {
    const row = await loadSignRequest(req.params.uid, req.owner);
    if (!row) return res.status(404).json({ ok: false, error: "This request is no longer known. Start again from the page.", code: "SIGN_NOT_FOUND" });
    req.signRow = row;
    return next();
  };

  r.get("/sign/:uid", requireSession, load, async (req, res) => {
    const row = req.signRow;
    const m = await signMethod(req.owner);
    const maintenance = !req.owner.access?.isAdmin && (await getSetting("app.maintenance_mode"));
    return res.json({
      ...(await statusBody(row)),
      title: row.title,
      text: row.text,
      frees_xrp: row.frees_xrp,
      memo: memoText(row.expected),
      account: row.wallet,
      network: await getSetting("xrpl.network"),
      method: maintenance ? null : m.method,
      reason: maintenance ? "Maintenance in progress: signing is paused." : m.reason || null
    });
  });

  r.post("/sign/:uid/start", requireSession, load, async (req, res) => {
    const { owner, signRow: row } = req;
    const m = await signMethod(owner);
    if (!m.method) return res.status(409).json({ ok: false, error: m.reason, code: m.code || "SIGN_UNAVAILABLE" });
    if (row.status !== "ready" || !(await claimStart(row.uid))) return res.status(409).json({ ok: false, error: "this request was already started", code: "SIGN_NOT_READY" });

    const giveBack = async (status, body) => {
      await releaseStart(row.uid);
      return res.status(status).json({ ok: false, ...body });
    };

    if (m.method === "WEBAUTHN") {
      const signer = await passkeySigner(req, res);
      if (!signer) return releaseStart(row.uid);
      let prepared;
      try {
        prepared = await autofill(row.expected);
      } catch (err) {
        await releaseStart(row.uid);
        return prepareFailed(res, err);
      }
      if (!sameTransaction(prepared, row.expected) || prepared.Account !== owner.wallet_address || !prepared.LastLedgerSequence) {
        return giveBack(400, { error: "unsupported webauthn signing scope", code: "TX_SCOPE_BLOCKED" });
      }
      const intent = await startIntent(signer, { prepared, scope: `MODULE:${row.module}`.slice(0, 64), preferred: req.body?.credential_id, details: { module: row.module } });
      await saveSignRequest({ ...row, status: "pending", provider: "WEBAUTHN", intent_uid: intent.intent_uid, created_at: Date.now() });
      await logSignStart(row, "WEBAUTHN");
      return res.json({ ...intent, provider: "WEBAUTHN" });
    }

    let startLedger = null;
    try {
      startLedger = await validatedLedgerIndex();
    } catch (err) {
      logger.error({ err: err?.message }, "[SIGN] start failed");
    }
    if (!startLedger) return giveBack(502, { error: "the XRPL node did not answer, please retry", code: "XRPL_UNAVAILABLE" });
    const tx = { ...row.expected, LastLedgerSequence: startLedger + LEDGER_WINDOW };
    const next = { ...row, status: "pending", provider: m.method, expected: tx, start_ledger: startLedger, created_at: Date.now() };

    if (m.method === "XAMAN") {
      let out = null;
      try {
        out = await xaman.createTransaction(tx, {
          instruction: `${row.title} (${await getSetting("app.name")})`,
          returnUrl: `${getEnv().publicUrl}/m/${row.module}/`
        });
      } catch (err) {
        logger.error({ err: err.message }, "[SIGN] xaman payload create failed");
      }
      if (!out) return giveBack(502, { error: "Xaman request could not be created", code: "XAMAN_START_FAILED" });
      await saveSignRequest({ ...next, xaman_uuid: out.uuid });
      await logSignStart(row, "XAMAN");
      return res.json({ ok: true, provider: "XAMAN", qr: out.qr, open_url: out.open_url });
    }

    await logSignStart(row, "WALLETCONNECT");
    await askWalletConnect({ owner, tx, row: next, load: () => readSignRequest(row.uid), save: saveSignRequest, submittedSignRequest });
    return res.json({ ok: true, provider: "WALLETCONNECT" });
  });

  r.post("/sign/:uid/finish", requireSession, load, (req, res) => {
    const row = req.signRow;
    if (row.provider !== "WEBAUTHN" || row.status !== "pending") return res.status(409).json({ ok: false, error: "this request is not waiting for a passkey", code: "SIGN_NOT_PENDING" });
    return finishIntent(req, res, {
      accepts: (intent) => intent.intent_uid === row.intent_uid && intent.tx_type === row.expected.TransactionType,
      onResult: (intentUid, x) => x.status === "SUBMITTED" ? submittedSignRequest(row, x) : finishSignRequest(row, x.status === "VALIDATED" ? "success" : x.status === "EXPIRED" ? "expired" : "failed", { tx_hash: x.txHash, ledger_index: x.ledgerIndex, code: x.errorCode })
    });
  });

  r.get("/sign/:uid/status", requireSession, rateLimit("sign:poll", 240, 60), load, async (req, res) => {
    let row = req.signRow;
    try {
      row = await advanceSignRequest(row);
    } catch (err) {
      logger.warn({ err: err?.message, sign_id: row.uid }, "[SIGN] status check failed, will retry");
    }
    return res.json(await statusBody(row));
  });

  r.post("/sign/:uid/cancel", requireSession, load, async (req, res) => {
    const row = req.signRow;
    if (row.status === "ready") {
      await finishSignRequest(row, "rejected", { code: "CANCELED", message: "Canceled. Nothing was changed." });
      return res.json({ ok: true, canceled: true });
    }
    if (row.status !== "pending") return res.status(409).json({ ok: false, error: "already signed, it can no longer be canceled", code: "SIGN_NOT_PENDING" });
    const canceled = row.provider === "XAMAN" ? await xaman.cancelPayload(row.xaman_uuid) : false;
    if (canceled) await finishSignRequest(row, "rejected", { code: "CANCELED", message: "Canceled. Nothing was changed." });
    return res.json({ ok: true, canceled });
  });

  return r;
}
