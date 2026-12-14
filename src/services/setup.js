// First-admin setup (Sprint 2, decision I3).
// Setup mode is on while no admin exists: ADMIN_WALLETS is empty and no user_account has role 'admin'.
// The installer (or `npm run setup-code`) issues a one-time code; whoever proves the code and then
// connects a wallet claims admin. The claim is one transaction, so only one wallet can win.
import crypto from "node:crypto";
import { getEnv } from "../config/env.js";
import { query, withTransaction } from "../db/mysql.js";
import { sha256Hex, safeEqual } from "../lib/crypto.js";
import { isClassicAddress } from "./accounts.js";

export const SETUP_CODE_TTL_DAYS = 7;
export const SETUP_MAX_ATTEMPTS = 50; // then a new code is needed (CLI); per-IP rate limit comes on top
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no 0/O, 1/I/L, U

let adminKnown = false;
let checkedAt = 0;

/** Normalise user input: upper case, drop spaces and dashes. */
export function normaliseCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function newCode() {
  // 16 characters from a 30-letter alphabet ≈ 78 bits. Shown as XXXX-XXXX-XXXX-XXXX.
  let out = "";
  while (out.length < 16) {
    const b = crypto.randomBytes(1)[0];
    if (b < 240) out += ALPHABET[b % 30];
  }
  return out.match(/.{4}/g).join("-");
}

export async function adminExists() {
  if (adminKnown) return true;
  if (Date.now() - checkedAt < 3000) return false;
  if (getEnv().adminWallets.length) {
    adminKnown = true;
    return true;
  }
  const rows = await query("SELECT 1 FROM user_account WHERE role = 'admin' LIMIT 1");
  checkedAt = Date.now();
  adminKnown = rows.length > 0;
  return adminKnown;
}

export async function isSetupMode() {
  return !(await adminExists());
}

/** Tests and admin removal: forget the cached answer. */
export function resetSetupCache() {
  adminKnown = false;
  checkedAt = 0;
}

export async function getSetupState() {
  const rows = await query("SELECT code_hash, expires_at, attempts, claimed_by, claimed_at FROM setup_state WHERE id = 1");
  const row = rows[0];
  if (!row) return { hasCode: false };
  const expired = row.expires_at ? new Date(row.expires_at).getTime() <= Date.now() : true;
  return {
    hasCode: !!row.code_hash,
    expired,
    locked: Number(row.attempts) >= SETUP_MAX_ATTEMPTS,
    claimedBy: row.claimed_by || null,
    claimedAt: row.claimed_at || null
  };
}

/** Issue a new code (replaces any previous one). Only while no admin exists. */
export async function issueSetupCode({ ttlDays = SETUP_CODE_TTL_DAYS } = {}) {
  resetSetupCache();
  if (await adminExists()) throw Object.assign(new Error("an admin already exists; setup is closed"), { code: "SETUP_CLOSED" });
  const code = newCode();
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 3600 * 1000);
  await query(
    `INSERT INTO setup_state (id, code_hash, expires_at, attempts, created_at, claimed_by, claimed_at)
     VALUES (1, ?, ?, 0, NOW(), NULL, NULL)
     ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), expires_at = VALUES(expires_at), attempts = 0,
                             created_at = NOW(), claimed_by = NULL, claimed_at = NULL`,
    [sha256Hex(normaliseCode(code)), expiresAt]
  );
  return { code, expiresAt };
}

/** Check a code. Every failed check counts towards SETUP_MAX_ATTEMPTS (fails closed, unlike Redis limits). */
export async function verifySetupCode(code) {
  if (!(await isSetupMode())) return { ok: false, code: "SETUP_CLOSED" };
  const rows = await query("SELECT code_hash, expires_at, attempts FROM setup_state WHERE id = 1");
  const row = rows[0];
  if (!row || !row.code_hash) return { ok: false, code: "SETUP_CODE_MISSING" };
  if (Number(row.attempts) >= SETUP_MAX_ATTEMPTS) return { ok: false, code: "SETUP_CODE_LOCKED" };
  if (!row.expires_at || new Date(row.expires_at).getTime() <= Date.now()) return { ok: false, code: "SETUP_CODE_EXPIRED" };
  const given = normaliseCode(code);
  if (given.length === 16 && safeEqual(sha256Hex(given), row.code_hash)) return { ok: true };
  await query("UPDATE setup_state SET attempts = attempts + 1 WHERE id = 1");
  return { ok: false, code: "SETUP_CODE_INVALID" };
}

/**
 * Make `wallet` the first admin. Locks the setup row, re-checks that no admin exists and the code is
 * still valid, then sets user_account.role = 'admin' and burns the code, all in one transaction.
 */
export async function claimFirstAdmin(wallet) {
  const addr = String(wallet || "").trim();
  if (!isClassicAddress(addr)) return { ok: false, code: "CONNECT_ACCOUNT_MALFORMED" };
  if (getEnv().adminWallets.length) return { ok: false, code: "SETUP_CLOSED" };
  const result = await withTransaction(async (conn) => {
    const [stateRows] = await conn.query("SELECT code_hash, expires_at FROM setup_state WHERE id = 1 FOR UPDATE");
    const state = stateRows[0];
    if (!state || !state.code_hash) return { ok: false, code: "SETUP_CODE_MISSING" };
    if (!state.expires_at || new Date(state.expires_at).getTime() <= Date.now()) return { ok: false, code: "SETUP_CODE_EXPIRED" };
    const [admins] = await conn.query("SELECT id FROM user_account WHERE role = 'admin' LIMIT 1 FOR UPDATE");
    if (admins.length) return { ok: false, code: "SETUP_CLOSED" };
    await conn.query(
      `INSERT INTO user_account (wallet_address, role, created_at, last_seen) VALUES (?, 'admin', NOW(), NOW())
       ON DUPLICATE KEY UPDATE role = 'admin', last_seen = NOW()`,
      [addr]
    );
    await conn.query("UPDATE setup_state SET code_hash = NULL, claimed_by = ?, claimed_at = NOW() WHERE id = 1", [addr]);
    return { ok: true };
  });
  resetSetupCache();
  return result;
}

// Admins (env + DB) ---------------------------------------------------------------

export async function listAdmins() {
  const envAdmins = [...getEnv().adminWallets];
  const rows = await query("SELECT wallet_address, created_at, last_seen FROM user_account WHERE role = 'admin' ORDER BY id");
  const db = rows.filter((r) => !envAdmins.includes(r.wallet_address));
  return {
    env: envAdmins.map((w) => ({ wallet_address: w, source: "env" })),
    db: db.map((r) => ({ ...r, source: "db" }))
  };
}

export async function addAdmin(wallet) {
  const addr = String(wallet || "").trim();
  if (!isClassicAddress(addr)) return { ok: false, code: "INVALID_ADDRESS" };
  await query(
    `INSERT INTO user_account (wallet_address, role, created_at, last_seen) VALUES (?, 'admin', NOW(), NOW())
     ON DUPLICATE KEY UPDATE role = 'admin'`,
    [addr]
  );
  resetSetupCache();
  return { ok: true };
}

/** Remove a DB admin. Env admins can't be removed here, and the last admin can't be removed. */
export async function removeAdmin(wallet) {
  const addr = String(wallet || "").trim();
  if (getEnv().adminWallets.includes(addr)) return { ok: false, code: "ADMIN_FROM_ENV" };
  return withTransaction(async (conn) => {
    const [rows] = await conn.query("SELECT wallet_address FROM user_account WHERE role = 'admin' FOR UPDATE");
    if (!rows.some((r) => r.wallet_address === addr)) return { ok: false, code: "NOT_AN_ADMIN" };
    if (rows.length + getEnv().adminWallets.length <= 1) return { ok: false, code: "LAST_ADMIN" };
    await conn.query("UPDATE user_account SET role = 'user' WHERE wallet_address = ?", [addr]);
    return { ok: true };
  });
}
