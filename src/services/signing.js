// Changes a module asks a user to sign. The module's server code hands in a transaction; this service checks it against
// the fixed list (xrpl/actions.js), writes the sentence the user reads, and binds the request to the logged-in wallet.
// The browser opens it in the app's own dialog (public/js/sign.js). One request, one change, one signature.
import { dropsToXrp } from "xrpl";
import { query } from "../db/mysql.js";
import { getJson, getRedis, setJson } from "../db/redis.js";
import { randomHex } from "../lib/crypto.js";
import { logger } from "../lib/logger.js";
import { getSetting } from "./settings.js";
import { consumeRateLimit } from "../middleware/security.js";
import { ledgerFigures } from "../xrpl/payment.js";
import { moduleTransaction, verifyAction, findAction } from "../xrpl/actions.js";
import { REQUEST_TTL_SEC, advanceRequest, isFinal } from "./wallet_requests.js";

const READY_TTL_SEC = 10 * 60; // not started yet: what the module checked may be out of date after that
const PER_HOUR = 120;
export const UID_RE = /^[0-9a-f]{32}$/;
const key = (uid) => `sign:${uid}`;

export class SignRequestError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Prepare a change. module: { id, permissions }. freesObjects: the module expects that reserve comes back;
 * how much that can be is decided here, from the kind of change.
 * Returns { sign_id } for the browser. Throws SignRequestError.
 */
export async function createSignRequest(owner, module, transaction, { freesObjects = 0 } = {}) {
  if (!owner?.connected) throw new SignRequestError("SESSION_REQUIRED", "connect required", 401);
  const checked = moduleTransaction(transaction, owner.wallet_address);
  if (checked.error) throw new SignRequestError("TX_NOT_ALLOWED", checked.error);
  if (!module.permissions.includes(checked.permission)) throw new SignRequestError("PERMISSION_MISSING", `the module "${module.id}" has no permission for this`, 403);
  if (!owner.access?.isAdmin && (await getSetting("app.maintenance_mode"))) throw new SignRequestError("MAINTENANCE", "maintenance in progress, signing is paused", 503);
  const limited = await consumeRateLimit("sign:create", `u${owner.user_account_id}`, PER_HOUR, 3600);
  if (!limited.ok) throw new SignRequestError("RATE_LIMITED", "too many requests, please retry later", 429);
  const { reserveInc } = await ledgerFigures();
  const uid = randomHex(16);
  const row = {
    uid,
    module: module.id,
    user_id: owner.user_account_id,
    wallet: owner.wallet_address,
    status: "ready",
    title: checked.title,
    text: checked.text,
    frees_xrp: freesObjects > 0 && checked.frees ? String(dropsToXrp((reserveInc * BigInt(checked.frees)).toString())) : null,
    expected: checked.tx,
    created_at: Date.now()
  };
  await setJson(key(uid), row, READY_TTL_SEC);
  return { sign_id: uid };
}

/** The request, if it belongs to this login; otherwise null. */
export async function loadSignRequest(uid, owner) {
  if (!UID_RE.test(String(uid || "")) || !owner?.connected) return null;
  const row = await getJson(key(uid));
  return row && row.wallet === owner.wallet_address && Number(row.user_id) === Number(owner.user_account_id) ? row : null;
}

export const readSignRequest = (uid) => getJson(key(uid));
export const saveSignRequest = (row) => setJson(key(row.uid), row, REQUEST_TTL_SEC);

/** Exactly one start per request, also with two clicks or two tabs. A failed start gives the claim back. */
export async function claimStart(uid) {
  return (await getRedis().set(`sign:claim:${uid}`, "1", "EX", REQUEST_TTL_SEC, "NX")) === "OK";
}
export const releaseStart = (uid) => getRedis().del(`sign:claim:${uid}`).catch(() => {});

export async function logSignStart(row, provider) {
  try {
    await query(
      "INSERT INTO sign_log (sign_uid, user_id, wallet_address, module_id, provider, tx_type, title, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING')",
      [row.uid, row.user_id, row.wallet, row.module, provider, row.expected.TransactionType, row.title.slice(0, 200)]
    );
  } catch (err) {
    logger.warn({ err: err.message }, "[SIGN] log insert failed");
  }
}

export async function finishSignRequest(row, status, extra = {}) {
  const next = { ...row, status, ...extra, finished_at: Date.now() };
  await saveSignRequest(next);
  const logStatus = { success: "VALIDATED", failed: "FAILED", rejected: "REJECTED", expired: "EXPIRED" }[status];
  try {
    await query(
      "UPDATE sign_log SET status = ?, tx_hash = COALESCE(?, tx_hash), ledger_index = COALESCE(?, ledger_index), error_code = ? WHERE sign_uid = ? AND status = 'PENDING'",
      [logStatus, extra.tx_hash || row.tx_hash || null, extra.ledger_index ?? null, extra.code ? String(extra.code).slice(0, 64) : null, row.uid]
    );
  } catch (err) {
    logger.warn({ err: err.message }, "[SIGN] log update failed");
  }
  return next;
}

/** Signed with the passkey and handed over, but the ledger has not answered yet. */
export async function submittedSignRequest(row, { txHash, errorCode }) {
  await saveSignRequest({ ...row, status: "submitted", tx_hash: txHash, code: errorCode || null });
  await query("UPDATE sign_log SET tx_hash = ?, error_code = ? WHERE sign_uid = ? AND status = 'PENDING'", [txHash, errorCode || null, row.uid]).catch((err) => logger.warn({ err: err.message }, "[SIGN] log update failed"));
}

export async function advanceSignRequest(row) {
  if (row.status === "ready" || row.provider === "WEBAUTHN" || isFinal(row.status)) return row;
  return advanceRequest(row, {
    save: saveSignRequest,
    finish: finishSignRequest,
    verify: verifyAction,
    find: findAction,
    mismatch: "The signed transaction is not the change you approved."
  });
}
