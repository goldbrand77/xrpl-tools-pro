import net from "node:net";
import { getEnv } from "../config/env.js";
import { getCookie, setCookie } from "../lib/cookies.js";
import { randomToken, safeEqual } from "../lib/crypto.js";
import { getRedis } from "../db/redis.js";
import { getSetting } from "../services/settings.js";

export const CSRF_COOKIE = "xt_csrf";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Double-submit CSRF token + Origin check on every state-changing request. */
export function csrf(req, res, next) {
  let token = getCookie(req, CSRF_COOKIE);
  if (!token || token.length < 20 || token.length > 100) {
    token = randomToken(24);
    setCookie(res, CSRF_COOKIE, token, { httpOnly: false, sameSite: "Strict", maxAge: 7 * 24 * 3600 * 1000 });
  }
  req.csrfToken = token;
  res.locals.csrfToken = token;
  if (SAFE_METHODS.has(req.method)) return next();

  const origin = req.headers.origin;
  if (origin && origin !== "null" && origin !== getEnv().publicOrigin) {
    return deny(req, res, "ORIGIN_MISMATCH", "cross-origin request blocked");
  }
  const sent = String(req.headers["x-csrf-token"] || req.body?._csrf || "");
  const cookie = getCookie(req, CSRF_COOKIE);
  if (!cookie || !sent || !safeEqual(sent, cookie)) {
    return deny(req, res, "CSRF_INVALID", "security token missing or invalid, reload the page");
  }
  return next();
}

function wantsJson(req) {
  return req.path.startsWith("/api/") || String(req.headers.accept || "").includes("application/json") || req.is("application/json");
}

function deny(req, res, code, message) {
  if (wantsJson(req)) return res.status(403).json({ ok: false, error: message, code });
  return res.status(403).type("text/plain").send(message);
}

export function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || "unknown");
}

/** Who a limit counts for. An IPv6 customer has at least a whole /64 of addresses, so the network counts, not the address. */
export function limitKey(identity) {
  const ip = String(identity).replace(/^::ffff:(?=\d+\.)/i, "");
  if (net.isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split("%")[0].split("::").map((p) => (p ? p.split(":") : []));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

/**
 * Fixed-window rate limit in Redis. Returns { ok, retryAfterSec }.
 * Fails open if Redis is unavailable (logins must not depend on the limiter being up),
 * which /readyz reports separately.
 */
export async function consumeRateLimit(bucket, identity, maxHits, windowSec) {
  const key = `rl:${bucket}:${limitKey(identity)}`;
  try {
    const r = getRedis();
    const hits = await r.incr(key);
    if (hits === 1) await r.expire(key, windowSec);
    if (hits > maxHits) {
      const ttl = await r.ttl(key);
      return { ok: false, retryAfterSec: ttl > 0 ? ttl : windowSec };
    }
    return { ok: true, retryAfterSec: 0 };
  } catch {
    return { ok: true, retryAfterSec: 0 };
  }
}

export function sendRateLimited(res, limited, message = "too many requests, please retry later") {
  res.setHeader("Retry-After", String(limited.retryAfterSec || 60));
  return res.status(429).json({ ok: false, error: message, code: "RATE_LIMITED", retry_after_sec: limited.retryAfterSec });
}

/** Express middleware form: per-IP limit for a route group. */
export function rateLimit(bucket, maxHits, windowSec) {
  return async (req, res, next) => {
    const limited = await consumeRateLimit(bucket, clientIp(req), maxHits, windowSec);
    if (!limited.ok) return sendRateLimited(res, limited);
    return next();
  };
}

export function requireSession(req, res, next) {
  if (req.owner?.connected) return next();
  return res.status(401).json({ ok: false, error: "connect required", code: "SESSION_REQUIRED" });
}

export function requireAdmin(req, res, next) {
  if (req.owner?.connected && req.owner.access?.isAdmin) return next();
  if (wantsJson(req)) {
    return res.status(req.owner?.connected ? 403 : 401).json({ ok: false, error: "admin access required", code: "ADMIN_REQUIRED" });
  }
  if (!req.owner?.connected) return res.redirect(303, "/?connect=1&next=" + encodeURIComponent(req.originalUrl));
  return res.status(403).render("error", { title: "Admin access required", message: "This wallet is not an admin wallet." });
}

/** Maintenance mode: block new logins for non-admins (admins still connect to switch it off). */
export async function maintenanceGate(req, res, next) {
  try {
    if (!(await getSetting("app.maintenance_mode"))) return next();
  } catch {
    return next();
  }
  req.maintenance = true;
  return next();
}
