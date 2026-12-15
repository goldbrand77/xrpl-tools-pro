// "Continue with ChatGPT": the admin lets Codex use their ChatGPT plan. This is OpenAI's sign-in for open-source and
// self-hosted apps (developers.openai.com/siwc/token-sharing-open-source): every installation registers itself
// during the first sign-in, there is no client secret and no key of ours.
//
// OpenAI sends the browser back to 127.0.0.1, so to the computer of the person who signs in. On localhost a small
// listener waits there. On a server the page can't open; the admin copies its address into the settings instead.
// The tokens stay on the server, encrypted. Only the agent's gateway gets an access token, never the sandbox.
import crypto from "node:crypto";
import http from "node:http";
import { query, withTransaction } from "../db/mysql.js";
import { getRedis, setJson } from "../db/redis.js";
import { getEnv } from "../config/env.js";
import { decryptSecret, encryptSecret, randomToken } from "../lib/crypto.js";
import { logger } from "../lib/logger.js";
import { getSetting, saveGroup } from "../services/settings.js";

const PROVIDER = "chatgpt";
const APP_NAME = "XRPL TOOLS";
const FIRST_CLIENT = "dynamic_agent_client";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const RESOURCE = "https://api.openai.com/v1";
const CALLBACK = "/auth/callback";
const PORT = 1455;
const PENDING_SEC = 15 * 60;
const MODEL_SLUG = /^[a-z0-9][a-z0-9.-]{0,63}$/;
// The refresh token can't be used any more: the admin signs in again.
const ENDED = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

// CHATGPT_AUTH_UPSTREAM, AGENT_OPENAI_UPSTREAM: development and tests only (a simulated provider).
const authBase = () => process.env.CHATGPT_AUTH_UPSTREAM || "https://auth.openai.com";
const apiBase = () => process.env.AGENT_OPENAI_UPSTREAM || "https://api.openai.com";

/** An error whose text is written for the admin. */
const problem = (message, code = "") => Object.assign(new Error(message), { code, expected: true });

// The stored login ------------------------------------------------------------------------------------------
const decode = (rows) => {
  if (!rows.length) return null;
  try {
    return JSON.parse(decryptSecret(rows[0].data));
  } catch (err) {
    logger.error({ err: err.message }, "[CHATGPT] stored login unreadable");
    return null;
  }
};
const load = async () => decode(await query("SELECT data FROM agent_login WHERE provider = ?", [PROVIDER]));

/** Change the stored login. The row is locked meanwhile, so two processes never use the same refresh token. */
async function change(fn, actor = null) {
  // Before the transaction: inside, its lock on the row would lead to a deadlock with the next line.
  await query("INSERT IGNORE INTO agent_login (provider, data) VALUES (?, ?)", [PROVIDER, encryptSecret("{}")]);
  return withTransaction(async (conn) => {
    const [rows] = await conn.query("SELECT data FROM agent_login WHERE provider = ? FOR UPDATE", [PROVIDER]);
    const login = decode(rows) || {};
    const result = await fn(login);
    await conn.query("UPDATE agent_login SET data = ?, updated_by = COALESCE(?, updated_by) WHERE provider = ?", [encryptSecret(JSON.stringify(login)), actor, PROVIDER]);
    return result;
  });
}

const dropTokens = (login) => {
  for (const k of ["id_token", "access_token", "refresh_token", "expires_at", "refresh_at"]) delete login[k];
};

/** What the settings page and the Builder show. Never contains a token. */
export async function loginStatus() {
  const l = (await load()) || {};
  return { connected: Boolean(l.refresh_token && l.plan), refused: Boolean(l.refresh_token && !l.plan), known: Boolean(l.client_id), ended: Boolean(l.ended), email: l.email || "", models: l.models || [] };
}

// OpenAI ----------------------------------------------------------------------------------------------------
async function request(url, opts = {}) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "error", ...opts });
  } catch {
    throw problem("OpenAI could not be reached. Try again in a moment.", "unreachable");
  }
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

const form = (fields) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(fields).toString() });
const errorCode = (body) => String(body?.error?.code || body?.code || (typeof body?.error === "string" ? body.error : "") || "");

async function token(fields) {
  const r = await request(`${authBase()}/api/accounts/oauth/token`, form({ ...fields, resource: RESOURCE }));
  if (!r.ok || !r.body.access_token) {
    logger.warn({ status: r.status, code: errorCode(r.body) }, "[CHATGPT] token request refused");
    throw problem(`OpenAI refused the login (${errorCode(r.body) || `status ${r.status}`}).`, errorCode(r.body) || `status_${r.status}`);
  }
  return r.body;
}

let discovery = null;
async function endpoints() {
  if (discovery?.base === authBase() && Date.now() - discovery.at < 3600_000) return discovery;
  const { ok, body } = await request(`${authBase()}/.well-known/openid-configuration`);
  const own = (u) => typeof u === "string" && u.startsWith(`${authBase()}/`);
  if (!ok || body.issuer !== authBase() || !own(body.jwks_uri) || !own(body.revocation_endpoint)) throw problem("OpenAI's sign-in gave an unexpected answer.");
  return (discovery = { base: authBase(), at: Date.now(), jwks: body.jwks_uri, revoke: body.revocation_endpoint });
}

/** Check the signature and the claims of an ID token. Returns the claims. */
async function checkIdToken(jwt, { clientId, nonce }) {
  const bad = () => problem("The answer of OpenAI could not be verified. Start again.");
  const [h, p, s] = String(jwt || "").split(".");
  let head, claims;
  try {
    head = JSON.parse(Buffer.from(h, "base64url"));
    claims = JSON.parse(Buffer.from(p, "base64url"));
  } catch {
    throw bad();
  }
  if (head.alg !== "RS256" || !s) throw bad();
  const { body } = await request((await endpoints()).jwks);
  const jwk = (Array.isArray(body.keys) ? body.keys : []).find((k) => k.kid === head.kid && k.kty === "RSA");
  if (!jwk) throw bad();
  const signed = crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
  const aud = [].concat(claims.aud);
  const now = Date.now() / 1000;
  if (!signed || claims.iss !== authBase() || !aud.includes(clientId) || (aud.length > 1 && claims.azp !== clientId) || claims.nonce !== nonce || !(claims.exp > now - 60) || !claims.sub) throw bad();
  return claims;
}

const time = (v) => (typeof v === "number" ? v * 1000 : Date.parse(v) || 0);
function keepTokens(login, t) {
  login.access_token = t.access_token;
  if (t.refresh_token) login.refresh_token = t.refresh_token;
  if (t.id_token) login.id_token = t.id_token;
  login.expires_at = Date.now() + (Number(t.expires_in) || 3600) * 1000;
  login.refresh_at = time(t.earliest_refresh_at);
  if (typeof t.scope === "string") login.plan = t.scope.split(" ").includes(PLAN_SCOPE);
}

// Sign in ---------------------------------------------------------------------------------------------------
const isLocal = () => ["localhost", "127.0.0.1"].includes(getEnv().publicHost);
const pendingKey = (state) => `chatgpt:pending:${state}`;

/** Start a sign-in. Returns the address to open, and if the answer comes back by itself (localhost). */
export async function startLogin({ actor, other = false }) {
  const login = await change((l) => {
    l.host_id ||= `urn:uuid:${crypto.randomUUID()}`;
    return { ...l };
  }, actor);
  const known = other ? null : login.client_id;
  const port = isLocal() ? await listen() : null;
  const p = { actor, client_id: known || null, sub: known ? login.sub : null, nonce: randomToken(), verifier: randomToken(48), redirect_uri: `http://127.0.0.1:${port || PORT}${CALLBACK}` };
  const state = randomToken();
  await setJson(pendingKey(state), p, PENDING_SEC);
  const url = new URL(`${authBase()}/api/accounts/authorize`);
  const set = (o) => Object.entries(o).forEach(([k, v]) => v && url.searchParams.set(k, v));
  set({
    client_id: known || FIRST_CLIENT,
    agent_name_hint: known ? "" : APP_NAME,
    ext_agent_host_id: login.host_id,
    id_token_hint: known ? login.id_token : "",
    login_hint: known ? login.email : "",
    prompt: known && login.plan === false ? "consent" : "", // plan use was declined before: ask again
    response_type: "code",
    redirect_uri: p.redirect_uri,
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce: p.nonce,
    code_challenge_method: "S256",
    code_challenge: crypto.createHash("sha256").update(p.verifier).digest("base64url")
  });
  return { url: url.href, auto: Boolean(port) };
}

/** Finish with the address OpenAI sent the browser to. `actor`: the admin who pasted it; null: our own listener. */
export async function finishLogin(address, actor = null) {
  const text = String(address || "").trim();
  const params = new URLSearchParams(text.length < 8000 && text.includes("?") ? text.slice(text.indexOf("?") + 1).split("#")[0] : "");
  const state = params.get("state") || "";
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(state)) throw problem("This is not the address of the last page. It starts with http://127.0.0.1 and contains code= and state=.", "address");
  const raw = await getRedis().get(pendingKey(state));
  const p = raw ? JSON.parse(raw) : null;
  if (!p || (actor && p.actor !== actor)) throw problem("This sign-in has expired or was already used. Start again.", "expired");
  if ((await getRedis().del(pendingKey(state))) !== 1) throw problem("This sign-in was already used. Start again.", "expired");
  if (params.get("error")) throw problem(params.get("error") === "access_denied" ? "You did not allow the use of your ChatGPT plan. Nothing was connected." : "OpenAI ended the sign-in. Start again.", "denied");

  const clientId = params.get("client_id") || p.client_id;
  if (!clientId || clientId === FIRST_CLIENT || clientId.length > 200 || (p.client_id && clientId !== p.client_id)) throw problem("The answer of OpenAI is not complete. Start again.", "incomplete");
  const t = await token({ grant_type: "authorization_code", client_id: clientId, code: params.get("code") || "", code_verifier: p.verifier, redirect_uri: p.redirect_uri });
  const claims = await checkIdToken(t.id_token, { clientId, nonce: p.nonce });
  if (p.sub && claims.sub !== p.sub) throw problem("This is another ChatGPT account than before. Choose “Use another account” to change it.", "other_account");

  const plan = await change((l) => {
    Object.assign(l, { client_id: clientId, sub: claims.sub, email: String(claims.email || "").slice(0, 254), models: [], plan: false, ended: false });
    dropTokens(l);
    keepTokens(l, t);
    return l.plan;
  }, p.actor);
  if (!plan) throw problem("You are signed in, but the use of your ChatGPT plan was not allowed. Choose “Continue with ChatGPT” again and allow it.", "no_plan");
  await refreshModels().catch(() => {}); // not needed to be connected; the test button shows problems
  // Codex is the only agent that is ready: use it.
  if (!(await getSetting("agent.api_key"))) await saveGroup("agent", { "agent.provider": "codex" }, { actor: p.actor });
  return { actor: p.actor, first: !p.client_id };
}

let listener = null;
/** The waiting end of the sign-in on localhost. Only on 127.0.0.1, only while a sign-in is open. Returns the port. */
async function listen() {
  clearTimeout(listener?.timer);
  if (!listener) {
    const server = http.createServer(async (req, res) => {
      if (req.method !== "GET" || !req.url.startsWith(`${CALLBACK}?`)) return res.writeHead(404).end();
      let result;
      try {
        result = `connected=${(await finishLogin(req.url)).first ? "first" : "1"}`;
        close();
      } catch (err) {
        result = `connect_error=${encodeURIComponent(err.expected ? err.message : "The sign-in did not work. Start again.")}`;
        if (!err.expected) logger.error({ err: err.message }, "[CHATGPT] sign-in failed");
      }
      return res.writeHead(302, { Location: `${getEnv().publicUrl}/admin/settings/agent?${result}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Connection: "close" }).end();
    });
    const on = (port) => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve(server.off("error", reject)));
    });
    await on(PORT).catch(() => on(0)); // only the port may differ
    server.unref();
    listener = { server, port: server.address().port };
  }
  listener.timer = setTimeout(close, PENDING_SEC * 1000);
  listener.timer.unref();
  return listener.port;
}
function close() {
  clearTimeout(listener?.timer);
  listener?.server.close();
  listener = null;
}
export const stopListener = close;

// Use -------------------------------------------------------------------------------------------------------
/** A valid access token, renewed when it ends within `minLeftMs`. */
export async function accessToken(minLeftMs = 5 * 60_000) {
  const fresh = (l) => l?.access_token && (l.expires_at - Date.now() > minLeftMs || (l.refresh_at > Date.now() && l.expires_at - Date.now() > 30_000));
  const again = "The ChatGPT login has ended. Connect it again under Settings → Coding agent.";
  const l = await load();
  if (!l?.refresh_token || !l.plan) throw problem(l?.ended ? again : "Connect your ChatGPT plan first (Settings → Coding agent).", "not_connected");
  if (fresh(l)) return l.access_token;
  const r = await change(async (login) => {
    if (fresh(login)) return { token: login.access_token }; // another process was faster
    if (!login.refresh_token) return { error: problem(again, "not_connected") };
    try {
      keepTokens(login, await token({ grant_type: "refresh_token", client_id: login.client_id, refresh_token: login.refresh_token }));
      return { token: login.access_token };
    } catch (error) {
      if (!ENDED.has(error.code)) return { error };
      dropTokens(login);
      login.ended = true;
      return { error: problem(again, "not_connected") };
    }
  });
  if (r.error) throw r.error;
  return r.token;
}

/** Ask OpenAI which models the account can use. Costs nothing and shows that the login works. */
export async function refreshModels() {
  const r = await request(`${apiBase()}/v1/models`, { headers: { Authorization: `Bearer ${await accessToken()}` } });
  if (!r.ok) {
    const message = r.body?.error?.message || r.body?.detail;
    throw problem(r.status === 401 ? "OpenAI does not accept the login. Connect it again." : `OpenAI answered with status ${r.status}${typeof message === "string" ? `: ${message.slice(0, 200)}` : ""}`, "models");
  }
  const models = (Array.isArray(r.body.models) ? r.body.models : [])
    .filter((m) => m?.visibility === "list" && MODEL_SLUG.test(String(m.slug)))
    .slice(0, 50)
    .map((m) => ({ slug: m.slug, name: String(m.display_name || m.slug).slice(0, 60) }));
  await change((l) => void (l.models = models));
  return models;
}

/** The model for a task: the chosen one, or the first OpenAI offers for this account. */
export async function codexModel(chosen) {
  if (chosen) return chosen;
  const models = (await loginStatus()).models;
  const first = (models.length ? models : await refreshModels())[0];
  if (!first) throw problem("OpenAI offers no models for this ChatGPT account.", "models");
  return first.slug;
}

/** End the login here and at OpenAI. Returns false when OpenAI did not confirm it. */
export async function signOut(actor) {
  const l = await load();
  let confirmed = true;
  if (l?.refresh_token) {
    confirmed = await endpoints()
      .then((e) => fetch(e.revoke, { ...form({ token: l.refresh_token, token_type_hint: "refresh_token", client_id: l.client_id }), signal: AbortSignal.timeout(15_000), redirect: "error" }))
      .then((res) => res.ok, () => false);
  }
  await change((login) => {
    dropTokens(login);
    Object.assign(login, { models: [], ended: false, plan: undefined });
  }, actor);
  return confirmed;
}
