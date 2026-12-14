// Connect sessions. The cookie token is random 256-bit, DB stores only SHA-256(token); sliding expiry;
// a new login replaces the browser's previous session (rotation).
import { query } from "../db/mysql.js";
import { getSetting } from "./settings.js";
import { upsertUserAccount, isClassicAddress } from "./accounts.js";
import { resolveRole, buildRoleAccess } from "./roles.js";
import { getCookie, setCookie, clearCookie } from "../lib/cookies.js";
import { randomToken, sha256Hex } from "../lib/crypto.js";
import { logger } from "../lib/logger.js";

export const SESSION_COOKIE = "xt_session";
export const PROVIDERS = Object.freeze(["XAMAN", "WALLETCONNECT", "WEBAUTHN"]);
const TOUCH_EVERY_MS = 60_000;

async function ttlMs() {
  return (await getSetting("session.ttl_days")) * 24 * 60 * 60 * 1000;
}

function parseMeta(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try { return JSON.parse(raw); } catch { return {}; }
}

/** Create a session for a verified wallet and set the cookie. Returns { userId }. */
export async function createSession(req, res, walletAddress, provider, providerMeta = {}) {
  const wallet = String(walletAddress || "").trim();
  if (!isClassicAddress(wallet)) {
    throw Object.assign(new Error("A valid XRPL classic address is required"), { code: "CONNECT_ACCOUNT_MALFORMED" });
  }
  if (!PROVIDERS.includes(provider)) throw new Error(`unknown provider ${provider}`);
  const { id: userId } = await upsertUserAccount(wallet);

  // Rotation: drop the previous session of this browser, if any.
  const prior = getCookie(req, SESSION_COOKIE);
  if (prior) await query("DELETE FROM connect_sessions WHERE session_id = ?", [sha256Hex(prior)]).catch(() => {});

  const token = randomToken(32);
  const ttl = await ttlMs();
  await query(
    `INSERT INTO connect_sessions (session_id, wallet_address, provider, provider_meta, connected_at, last_seen, expires_at)
     VALUES (?, ?, ?, ?, NOW(), NOW(), ?)`,
    [sha256Hex(token), wallet, provider, JSON.stringify(providerMeta || {}), new Date(Date.now() + ttl)]
  );
  setCookie(res, SESSION_COOKIE, token, { maxAge: ttl });
  logger.info({ wallet, provider, user_id: userId }, "[CONNECT] session created");
  return { userId };
}

export async function getSessionByToken(token) {
  if (!token || token.length > 128) return null;
  const rows = await query(
    `SELECT s.session_id, s.wallet_address, s.provider, s.provider_meta, s.connected_at, s.last_seen, s.expires_at,
            u.id AS user_account_id, u.role
       FROM connect_sessions s
       LEFT JOIN user_account u ON u.wallet_address = s.wallet_address
      WHERE s.session_id = ? LIMIT 1`,
    [sha256Hex(token)]
  );
  const row = rows[0];
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await query("DELETE FROM connect_sessions WHERE session_id = ?", [row.session_id]).catch(() => {});
    return null;
  }
  return { ...row, provider_meta: parseMeta(row.provider_meta) };
}

async function touch(session) {
  if (Date.now() - new Date(session.last_seen).getTime() < TOUCH_EVERY_MS) return;
  const ttl = await ttlMs();
  await query("UPDATE connect_sessions SET last_seen = NOW(), expires_at = ? WHERE session_id = ?", [
    new Date(Date.now() + ttl),
    session.session_id
  ]);
}

export async function updateSessionMeta(sessionId, meta) {
  await query("UPDATE connect_sessions SET provider_meta = ? WHERE session_id = ?", [JSON.stringify(meta || {}), sessionId]);
}

export async function destroySession(req, res) {
  const token = getCookie(req, SESSION_COOKIE);
  let session = null;
  if (token) {
    session = await getSessionByToken(token).catch(() => null);
    await query("DELETE FROM connect_sessions WHERE session_id = ?", [sha256Hex(token)]);
  }
  clearCookie(res, SESSION_COOKIE);
  return session;
}

export async function countActiveSessions() {
  const rows = await query("SELECT COUNT(*) AS n FROM connect_sessions WHERE expires_at > NOW()");
  return Number(rows[0]?.n || 0);
}

export async function purgeExpiredSessions() {
  const res = await query("DELETE FROM connect_sessions WHERE expires_at <= NOW()");
  return Number(res.affectedRows || 0);
}

const GUEST = Object.freeze({ connected: false, role: "guest", wallet_address: "", user_account_id: 0, provider: "" });

/** Middleware: sets req.owner. */
export async function resolveOwner(req, res, next) {
  req.owner = { ...GUEST, access: buildRoleAccess("guest", false) };
  try {
    const token = getCookie(req, SESSION_COOKIE);
    if (!token) return next();
    const session = await getSessionByToken(token);
    if (!session) {
      clearCookie(res, SESSION_COOKIE);
      return next();
    }
    await touch(session).catch(() => {});
    const role = resolveRole(session.wallet_address, session.role, true);
    req.owner = {
      connected: true,
      session_id: session.session_id,
      wallet_address: session.wallet_address,
      user_account_id: Number(session.user_account_id || 0),
      provider: session.provider,
      provider_meta: session.provider_meta,
      connected_at: session.connected_at,
      role,
      access: buildRoleAccess(role, true)
    };
  } catch (err) {
    logger.error({ err: err.message }, "[CONNECT] owner resolve failed");
  }
  return next();
}
