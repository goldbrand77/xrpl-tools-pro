// Passkey wallet onboarding session (kept in Redis).
//
// Security: a wallet address sent by the browser is never trusted on its own, or a caller could bind a
// passkey and a login session to someone else's address. The browser must first prove control of the new wallet by signing
// a server nonce with its key (an AccountSet that can never be applied: Fee 0, Sequence 0,
// LastLedgerSequence 1). Only the proven address is used for the rest of the onboarding.
import { decode, verifySignature, deriveAddress, convertHexToString } from "xrpl";
import { getJson, setJson, getRedis } from "../db/redis.js";
import { getCookie, setCookie, clearCookie } from "../lib/cookies.js";
import { randomToken, randomHex, sha256Hex } from "../lib/crypto.js";
import { isClassicAddress } from "./accounts.js";
import { query } from "../db/mysql.js";
import { logger } from "../lib/logger.js";

export const ONBOARDING_COOKIE = "xt_onboarding";
export const ONBOARDING_TTL_SEC = 60 * 60;
export const PROOF_MEMO_TYPE = "xrpl-tools/onboarding-proof";

const key = (token) => `onb:${sha256Hex(token)}`;

/**
 * A new onboarding session. social: { provider: "x" | "google", id, name, email_hash } when the person joins with X or
 * Google (Sprint 15): the identity is linked to the wallet at the end.
 */
export async function startOnboarding(res, social = null) {
  const token = randomToken(32);
  const now = new Date().toISOString();
  const session = {
    provider: social ? social.provider.toUpperCase() : "PASSKEY",
    provider_user_id: social ? social.id : `passkey_${Date.now().toString(36)}_${randomHex(6)}`,
    social,
    proof_nonce: randomHex(16),
    wallet_address: null,
    wallet_public_key: null,
    completed_at: null,
    created_at: now
  };
  await setJson(key(token), session, ONBOARDING_TTL_SEC);
  setCookie(res, ONBOARDING_COOKIE, token, { maxAge: ONBOARDING_TTL_SEC * 1000 });
  return session;
}

export async function getOnboarding(req) {
  const token = getCookie(req, ONBOARDING_COOKIE);
  if (!token || token.length > 128) return null;
  const session = await getJson(key(token));
  return session ? { token, session } : null;
}

export async function saveOnboarding(token, session) {
  await setJson(key(token), session, ONBOARDING_TTL_SEC);
}

export async function endOnboarding(req, res) {
  const token = getCookie(req, ONBOARDING_COOKIE);
  if (token) await getRedis().del(key(token)).catch(() => {});
  clearCookie(res, ONBOARDING_COOKIE);
}

/** Validate the wallet ownership proof. Returns { ok, code, wallet, publicKey }. */
export function verifyWalletProof(blob, nonce) {
  const hex = String(blob || "").trim();
  if (!/^[0-9A-Fa-f]{20,4000}$/.test(hex)) return { ok: false, code: "PROOF_INVALID" };
  let tx;
  try {
    tx = decode(hex);
  } catch {
    return { ok: false, code: "PROOF_INVALID" };
  }
  const wallet = String(tx.Account || "");
  if (tx.TransactionType !== "AccountSet" || !isClassicAddress(wallet)) return { ok: false, code: "PROOF_INVALID" };
  // Must never be applicable on the ledger.
  if (String(tx.Fee) !== "0" || Number(tx.Sequence) !== 0 || Number(tx.LastLedgerSequence) !== 1) {
    return { ok: false, code: "PROOF_NOT_INERT" };
  }
  const memo = tx.Memos?.[0]?.Memo || {};
  let memoType = "";
  let memoData = "";
  try {
    memoType = convertHexToString(memo.MemoType || "");
    memoData = convertHexToString(memo.MemoData || "");
  } catch {}
  if (memoType !== PROOF_MEMO_TYPE || !nonce || memoData !== nonce) return { ok: false, code: "PROOF_NONCE_MISMATCH" };
  if (!tx.SigningPubKey || deriveAddress(tx.SigningPubKey) !== wallet) return { ok: false, code: "PROOF_KEY_MISMATCH" };
  let sigOk = false;
  try { sigOk = verifySignature(hex); } catch {}
  if (!sigOk) return { ok: false, code: "PROOF_SIGNATURE_INVALID" };
  return { ok: true, wallet, publicKey: tx.SigningPubKey };
}

export async function logOnboardingAuditEvent({ userId = null, event, status = "SUCCESS", details = null, errorMessage = null }) {
  try {
    await query(
      "INSERT INTO onboarding_audit_log (user_id, provider, event, status, details_json, error_message) VALUES (?, 'PASSKEY', ?, ?, ?, ?)",
      [userId, String(event).slice(0, 64), status, details ? JSON.stringify(details) : null, errorMessage ? String(errorMessage).slice(0, 255) : null]
    );
  } catch (err) {
    logger.warn({ err: err.message, event }, "[ONBOARDING] audit write failed");
  }
}

export async function upsertOnboardingAccountState(userId, walletAddress, ledgerState = "UNKNOWN") {
  await query(
    `INSERT INTO onboarding_account_state (user_id, wallet_address, ledger_state, created_at, updated_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON DUPLICATE KEY UPDATE wallet_address = VALUES(wallet_address), updated_at = CURRENT_TIMESTAMP`,
    [userId, walletAddress, ledgerState]
  );
}

export async function setAccountLedgerState(userId, state) {
  await query(
    `UPDATE onboarding_account_state
        SET ledger_state = ?, last_checked_at = NOW(),
            first_funded_at = IF(? = 'FUNDED' AND first_funded_at IS NULL, NOW(), first_funded_at)
      WHERE user_id = ?`,
    [state, state, userId]
  );
}

export async function getOnboardingAccountState(userId) {
  const rows = await query(
    "SELECT wallet_address, ledger_state, last_checked_at, first_funded_at FROM onboarding_account_state WHERE user_id = ? LIMIT 1",
    [userId]
  );
  return rows[0] || null;
}
