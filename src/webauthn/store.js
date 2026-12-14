// WebAuthn persistence (webauthn_credential, webauthn_challenge, webauthn_sign_intent,
// webauthn_audit_log). Challenges are consumed atomically before verification,
// so each challenge can be tried exactly once.
import { query } from "../db/mysql.js";
import { randomHex, sha256Hex } from "../lib/crypto.js";
import { logger } from "../lib/logger.js";

export function normalizeBase64Url(value) {
  const s = String(value || "").trim().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return /^[A-Za-z0-9_-]{1,1024}$/.test(s) ? s : "";
}

function parseJson(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

// Audit ---------------------------------------------------------------------
export async function logWebAuthnAuditEvent({ userId = null, walletAddress = null, event, status, challengeUid = null, intentUid = null, details = null, errorMessage = null }) {
  try {
    await query(
      `INSERT INTO webauthn_audit_log (user_id, wallet_address, event, status, challenge_uid, intent_uid, details_json, error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userId || null,
        walletAddress || null,
        String(event).slice(0, 64),
        String(status).slice(0, 24),
        challengeUid,
        intentUid,
        details ? JSON.stringify(details) : null,
        errorMessage ? String(errorMessage).slice(0, 255) : null
      ]
    );
  } catch (err) {
    logger.warn({ err: err.message, event }, "[WEBAUTHN_AUDIT] write failed");
  }
}

// Challenges ----------------------------------------------------------------
export async function createChallenge({ userId = 0, walletAddress = null, purpose, challenge, ttlSec, context = {} }) {
  const challengeUid = randomHex(18);
  await query(
    `INSERT INTO webauthn_challenge (challenge_uid, user_id, wallet_address, purpose, challenge_hash, expires_at, status, context_json)
     VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
    [challengeUid, userId || 0, walletAddress, purpose, sha256Hex(challenge), new Date(Date.now() + ttlSec * 1000), JSON.stringify({ ...context, challenge })]
  );
  return challengeUid;
}

/**
 * Atomically consume a pending, unexpired challenge. Returns { ok, code, context, row }.
 * `userId` (when given) must match the challenge owner (0 = anonymous login challenge).
 */
export async function consumeChallenge(challengeUid, purpose, { userId } = {}) {
  const uid = String(challengeUid || "").trim();
  if (!/^[0-9a-f]{36}$/.test(uid)) return { ok: false, code: "CHALLENGE_NOT_FOUND" };
  const rows = await query(
    "SELECT challenge_uid, user_id, wallet_address, challenge_hash, expires_at, status, context_json FROM webauthn_challenge WHERE challenge_uid = ? AND purpose = ? LIMIT 1",
    [uid, purpose]
  );
  const row = rows[0];
  if (!row) return { ok: false, code: "CHALLENGE_NOT_FOUND" };
  if (userId !== undefined && Number(row.user_id) !== Number(userId)) return { ok: false, code: "CHALLENGE_CONTEXT_MISSING" };
  if (row.status !== "PENDING") return { ok: false, code: "CHALLENGE_NOT_PENDING" };
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await query("UPDATE webauthn_challenge SET status = 'EXPIRED' WHERE challenge_uid = ? AND status = 'PENDING'", [uid]);
    return { ok: false, code: "CHALLENGE_EXPIRED" };
  }
  const upd = await query(
    "UPDATE webauthn_challenge SET status = 'CONSUMED', consumed_at = NOW() WHERE challenge_uid = ? AND status = 'PENDING' AND expires_at > NOW()",
    [uid]
  );
  if (Number(upd.affectedRows) !== 1) return { ok: false, code: "CHALLENGE_NOT_PENDING" };
  const context = parseJson(row.context_json) || {};
  if (!context.challenge || sha256Hex(context.challenge) !== row.challenge_hash) return { ok: false, code: "CHALLENGE_MISMATCH" };
  return { ok: true, context, row };
}

// Credentials -----------------------------------------------------------------
const CRED_COLS = "id, user_id, wallet_address, credential_id, credential_public_key, aaguid, sign_count, transports, uv_required, discoverable, status, created_at, last_used_at";

export async function getActiveCredentials(userId, walletAddress) {
  return query(
    `SELECT ${CRED_COLS} FROM webauthn_credential WHERE user_id = ? AND wallet_address = ? AND status = 'ACTIVE' ORDER BY id`,
    [userId, walletAddress]
  );
}

export async function getActiveCredentialById(credentialId) {
  const rows = await query(`SELECT ${CRED_COLS} FROM webauthn_credential WHERE credential_id = ? AND status = 'ACTIVE' LIMIT 1`, [credentialId]);
  return rows[0] || null;
}

export async function credentialExists(credentialId) {
  const rows = await query("SELECT id FROM webauthn_credential WHERE credential_id = ? LIMIT 1", [credentialId]);
  return !!rows[0];
}

export async function insertCredential({ userId, walletAddress, credentialId, publicKeyB64u, aaguid, counter, transports, uvRequired, discoverable }) {
  await query(
    `INSERT INTO webauthn_credential (user_id, wallet_address, credential_id, credential_public_key, aaguid, sign_count, transports, uv_required, discoverable, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
    [userId, walletAddress, credentialId, publicKeyB64u, aaguid || null, counter || 0, (transports || []).join(",") || null, uvRequired ? 1 : 0, discoverable ? 1 : 0]
  );
}

export async function updateCredentialCounter(credentialId, counter) {
  await query("UPDATE webauthn_credential SET sign_count = ?, last_used_at = NOW() WHERE credential_id = ?", [counter, credentialId]);
}

export async function revokeCredential(userId, walletAddress, credentialId) {
  const res = await query(
    "UPDATE webauthn_credential SET status = 'REVOKED' WHERE user_id = ? AND wallet_address = ? AND credential_id = ? AND status = 'ACTIVE'",
    [userId, walletAddress, credentialId]
  );
  return Number(res.affectedRows) === 1;
}

export async function countActiveCredentials() {
  const rows = await query("SELECT COUNT(*) AS n FROM webauthn_credential WHERE status = 'ACTIVE'");
  return Number(rows[0]?.n || 0);
}

export function transportsOf(row) {
  return String(row?.transports || "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
}

export function publicCredential(row) {
  return {
    credential_id: row.credential_id,
    aaguid: row.aaguid || null,
    transports: transportsOf(row),
    created_at: row.created_at,
    last_used_at: row.last_used_at
  };
}

// Sign intents ----------------------------------------------------------------
export async function createSignIntent({ intentUid, userId, walletAddress, txType, txJson, challengeUid }) {
  await query(
    `INSERT INTO webauthn_sign_intent (intent_uid, user_id, wallet_address, provider, tx_type, tx_json, challenge_uid, status)
     VALUES (?, ?, ?, 'WEBAUTHN', ?, ?, ?, 'PENDING_AUTH')`,
    [intentUid, userId, walletAddress, txType, JSON.stringify(txJson), challengeUid]
  );
}

export async function getSignIntent(intentUid, userId, walletAddress) {
  const rows = await query(
    "SELECT intent_uid, user_id, wallet_address, tx_type, tx_json, challenge_uid, status, tx_hash, error_code FROM webauthn_sign_intent WHERE intent_uid = ? AND user_id = ? AND wallet_address = ? AND provider = 'WEBAUTHN' LIMIT 1",
    [intentUid, userId, walletAddress]
  );
  const row = rows[0];
  if (!row) return null;
  return { ...row, tx_json: parseJson(row.tx_json) };
}

export async function updateSignIntent(intentUid, fields) {
  const allowed = ["status", "signed_tx_blob", "tx_hash", "error_code", "error_message"];
  const sets = [];
  const params = [];
  for (const k of allowed) {
    if (k in fields) {
      sets.push(`${k} = ?`);
      params.push(fields[k] === undefined ? null : fields[k]);
    }
  }
  if (fields.status === "VALIDATED") sets.push("validated_at = NOW()");
  if (!sets.length) return;
  params.push(intentUid);
  await query(`UPDATE webauthn_sign_intent SET ${sets.join(", ")} WHERE intent_uid = ?`, params);
}

export function newIntentUid() {
  return `wsi_${Date.now().toString(36)}_${randomHex(8)}`;
}
