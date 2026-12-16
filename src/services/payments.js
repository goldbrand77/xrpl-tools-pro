// Payment log (table payment_log) and the send gate shared by all signing paths.
import { query } from "../db/mysql.js";
import { getSetting } from "./settings.js";
import { consumeRateLimit } from "../middleware/security.js";
import { logger } from "../lib/logger.js";

/** May this owner start a payment right now? Returns null or { status, code, error }. Counts one attempt. */
export async function sendGate(owner) {
  if (!owner?.connected) return { status: 401, code: "SESSION_REQUIRED", error: "connect required" };
  if (!(await getSetting("payments.send_enabled"))) return { status: 403, code: "SEND_DISABLED", error: "sending is turned off on this instance" };
  if (!owner.access?.isAdmin && (await getSetting("app.maintenance_mode"))) {
    return { status: 503, code: "MAINTENANCE", error: "maintenance in progress, sending is paused" };
  }
  const perHour = await getSetting("payments.max_per_hour");
  const limited = await consumeRateLimit("payments:start", `u${owner.user_account_id}`, perHour, 3600);
  if (!limited.ok) return { status: 429, code: "RATE_LIMITED", error: "too many payments started, please retry later", retry_after_sec: limited.retryAfterSec };
  return null;
}

export async function maxPaymentDrops() {
  return BigInt(await getSetting("payments.max_xrp")) * 1_000_000n;
}

export async function logPaymentStart({ sendUid, userId, wallet, provider, tx }) {
  try {
    await query(
      `INSERT INTO payment_log (send_uid, user_id, wallet_address, provider, destination, amount_drops, destination_tag, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
      [sendUid, userId, wallet, provider, tx.Destination, tx.Amount, tx.DestinationTag ?? null]
    );
  } catch (err) {
    logger.warn({ err: err.message }, "[PAYMENTS] log insert failed");
  }
}

/** status "SUBMITTED": signed and handed over, the ledger has not answered yet. It stays PENDING in the log. */
export async function logPaymentUpdate(sendUid, { status, txHash, ledgerIndex, errorCode } = {}) {
  try {
    await query(
      `UPDATE payment_log SET status = ?, tx_hash = COALESCE(?, tx_hash), ledger_index = COALESCE(?, ledger_index), error_code = ?
        WHERE send_uid = ? AND status NOT IN ('VALIDATED', 'FAILED', 'REJECTED', 'EXPIRED')`,
      [status === "SUBMITTED" ? "PENDING" : status, txHash || null, ledgerIndex ?? null, errorCode ? String(errorCode).slice(0, 64) : null, sendUid]
    );
  } catch (err) {
    logger.warn({ err: err.message }, "[PAYMENTS] log update failed");
  }
}
