// Social login: join with X or Google. OAuth 2.0 with PKCE; the identity only says who
// joins. The wallet is created and secured in the browser (Create wallet with passkey), and a returning person logs in
// with the passkey of the linked wallet: an X or Google account alone never opens a wallet.
import crypto from "node:crypto";
import { getSetting } from "./settings.js";
import { getEnv } from "../config/env.js";
import { query } from "../db/mysql.js";
import { sha256Hex } from "../lib/crypto.js";

export const SOCIAL_PROVIDERS = Object.freeze(["x", "google"]);
const TIMEOUT_MS = 15_000;

// The providers' addresses (fakes in tests: SOCIAL_X_* and SOCIAL_GOOGLE_* in the environment).
const endpoint = (name, fallback) => String(process.env[name] || fallback).replace(/\/+$/, "");
const ENDPOINTS = {
  x: () => ({
    auth: endpoint("SOCIAL_X_AUTH_URL", "https://x.com/i/oauth2/authorize"),
    token: `${endpoint("SOCIAL_X_API_URL", "https://api.x.com")}/2/oauth2/token`,
    profile: `${endpoint("SOCIAL_X_API_URL", "https://api.x.com")}/2/users/me`,
    scope: "users.read tweet.read" // X needs tweet.read next to users.read to read the account
  }),
  google: () => ({
    auth: endpoint("SOCIAL_GOOGLE_AUTH_URL", "https://accounts.google.com/o/oauth2/v2/auth"),
    token: endpoint("SOCIAL_GOOGLE_TOKEN_URL", "https://oauth2.googleapis.com/token"),
    profile: endpoint("SOCIAL_GOOGLE_USERINFO_URL", "https://openidconnect.googleapis.com/v1/userinfo"),
    scope: "openid email profile"
  })
};

export const callbackUrl = (provider) => `${getEnv().publicUrl}/api/v1/onboarding/social/${provider}/callback`;
export const providerName = (provider) => (provider === "x" ? "X" : "Google");

/** The provider's keys from the settings, and whether it is switched on and complete. */
export async function providerConfig(provider) {
  if (!SOCIAL_PROVIDERS.includes(provider)) return null;
  const [enabled, clientId, clientSecret] = await Promise.all([getSetting(`social.${provider}_enabled`), getSetting(`social.${provider}_client_id`), getSetting(`social.${provider}_client_secret`)]);
  const configured = !!String(clientId || "").trim() && !!String(clientSecret || "").trim();
  return { provider, enabled: !!enabled && configured, configured, clientId: String(clientId || "").trim(), clientSecret: String(clientSecret || "").trim() };
}

export function pkce() {
  const verifier = crypto.randomBytes(48).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizeUrl(provider, { clientId, state, challenge }) {
  const e = ENDPOINTS[provider]();
  const u = new URL(e.auth);
  const params = { response_type: "code", client_id: clientId, redirect_uri: callbackUrl(provider), scope: e.scope, state, code_challenge: challenge, code_challenge_method: "S256" };
  if (provider === "google") params.prompt = "select_account";
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

async function http(url, { form = null, token = null, basic = null } = {}) {
  const headers = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (basic) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(basic.id)}:${encodeURIComponent(basic.secret)}`).toString("base64")}`;
  let body;
  if (form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
  const res = await fetch(url, { method: form ? "POST" : "GET", headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text || "{}"); } catch { data = {}; }
  if (!res.ok) throw Object.assign(new Error(String(data.error_description || data.detail || data.error || `HTTP ${res.status}`).slice(0, 160)), { status: res.status });
  return data;
}

/**
 * Code → access token → the person's account: { id, name, email_hash }. X: id and @name. Google: the stable "sub", the
 * display name and the e-mail as a hash (only a verified e-mail). The access token is used once and not kept.
 */
export async function identityFromCode(provider, cfg, { code, verifier }) {
  const e = ENDPOINTS[provider]();
  const form = { grant_type: "authorization_code", code, redirect_uri: callbackUrl(provider), code_verifier: verifier, client_id: cfg.clientId };
  const tok = provider === "x"
    ? await http(e.token, { form, basic: { id: cfg.clientId, secret: cfg.clientSecret } })
    : await http(e.token, { form: { ...form, client_secret: cfg.clientSecret } });
  if (!tok.access_token) throw new Error("no access token from the provider");
  const p = await http(e.profile, { token: tok.access_token });
  if (provider === "x") {
    const d = p.data || {};
    if (!/^\d{1,30}$/.test(String(d.id || "")) || !d.username) throw new Error("X sent no account");
    return { id: String(d.id), name: `@${String(d.username).slice(0, 60)}`, email_hash: null };
  }
  if (!/^[0-9A-Za-z_-]{1,64}$/.test(String(p.sub || ""))) throw new Error("Google sent no account");
  const email = p.email_verified === true || p.email_verified === "true" ? String(p.email || "").trim().toLowerCase() : "";
  return { id: String(p.sub), name: String(p.name || p.given_name || "Google account").slice(0, 100), email_hash: email ? sha256Hex(email) : null };
}

/** The wallet an identity belongs to, or null. */
export async function linkedIdentity(provider, providerUserId) {
  const [row] = await query("SELECT user_id, wallet_address, display_name FROM social_identity WHERE provider = ? AND provider_user_id = ?", [provider, providerUserId]);
  return row || null;
}

export async function touchIdentity(provider, providerUserId) {
  await query("UPDATE social_identity SET last_seen_at = NOW() WHERE provider = ? AND provider_user_id = ?", [provider, providerUserId]);
}

/** Links an identity to the new wallet. false when the identity belongs to a wallet already (it was linked meanwhile). */
export async function linkIdentity({ provider, providerUserId, userId, wallet, name, emailHash }) {
  try {
    await query("INSERT INTO social_identity (provider, provider_user_id, user_id, wallet_address, display_name, email_hash) VALUES (?, ?, ?, ?, ?, ?)",
      [provider, providerUserId, userId, wallet, name || null, emailHash || null]);
    return true;
  } catch (err) {
    if (err?.code === "ER_DUP_ENTRY") return false;
    throw err;
  }
}

/** The identities of a user (My Account). */
export const identitiesOf = (userId) => query("SELECT provider, display_name, created_at FROM social_identity WHERE user_id = ? ORDER BY id", [userId]);
