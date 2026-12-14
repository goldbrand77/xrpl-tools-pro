// Cookie helpers. Multiple Set-Cookie headers are appended, not overwritten.
import { getEnv } from "../config/env.js";

export function parseCookieHeader(header = "") {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

export function getCookie(req, name) {
  return parseCookieHeader(req?.headers?.cookie || "")[name] || "";
}

function secureDefault() {
  return getEnv().publicUrl.startsWith("https://");
}

function append(res, value) {
  const prev = res.getHeader("Set-Cookie");
  if (!prev) res.setHeader("Set-Cookie", value);
  else res.setHeader("Set-Cookie", Array.isArray(prev) ? [...prev, value] : [prev, value]);
}

export function setCookie(res, name, value, opts = {}) {
  const maxAge = Number(opts.maxAge || 0);
  const pieces = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${opts.path || "/"}`,
    `SameSite=${opts.sameSite || "Lax"}`
  ];
  if (opts.httpOnly !== false) pieces.push("HttpOnly");
  if (opts.secure ?? secureDefault()) pieces.push("Secure");
  if (maxAge > 0) pieces.push(`Max-Age=${Math.floor(maxAge / 1000)}`);
  append(res, pieces.join("; "));
}

export function clearCookie(res, name, opts = {}) {
  const pieces = [`${name}=`, `Path=${opts.path || "/"}`, `SameSite=${opts.sameSite || "Lax"}`, "Max-Age=0"];
  if (opts.httpOnly !== false) pieces.push("HttpOnly");
  if (opts.secure ?? secureDefault()) pieces.push("Secure");
  append(res, pieces.join("; "));
}
