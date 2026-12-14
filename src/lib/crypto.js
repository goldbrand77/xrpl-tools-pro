import crypto from "node:crypto";
import { getEnv } from "../config/env.js";

export const sha256Hex = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

export const randomHex = (bytes = 16) => crypto.randomBytes(bytes).toString("hex");

export function hmacHex(value) {
  return crypto.createHmac("sha256", getEnv().sessionSecret).update(String(value)).digest("hex");
}

// Short, non-reversible IP fingerprint for audit logs.
export function ipHash(ip) {
  if (!ip) return null;
  return hmacHex(`ip:${ip}`).slice(0, 16);
}

export function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// AES-256-GCM for secret settings. Format: v1.<iv b64url>.<tag b64url>.<ciphertext b64url>
export function encryptSecret(plaintext, key = getEnv().settingsKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("xrpl-tools/settings/v1"));
  const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(payload, key = getEnv().settingsKey) {
  const parts = String(payload || "").split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("invalid secret payload");
  const [, ivB, tagB, ctB] = parts;
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB, "base64url"));
  decipher.setAAD(Buffer.from("xrpl-tools/settings/v1"));
  decipher.setAuthTag(Buffer.from(tagB, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ctB, "base64url")), decipher.final()]).toString("utf8");
}
