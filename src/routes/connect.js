// Connect API: config, session, disconnect,
// Xaman, WalletConnect and passkey login.
// Pending Xaman/WalletConnect requests live in Redis and are bound to the browser
// that started them (cookie xt_connect), so a leaked uuid/payloadId cannot be redeemed elsewhere.
import { Router } from "express";
import { SOCIAL_PROVIDERS, providerConfig } from "../services/social.js";
import QRCode from "qrcode";
import { getEnv } from "../config/env.js";
import { getSetting } from "../services/settings.js";
import { createSession, destroySession } from "../services/session.js";
import { isAdminWallet, publicAccess } from "../services/roles.js";
import { getCookie, setCookie } from "../lib/cookies.js";
import { randomToken, randomHex, sha256Hex } from "../lib/crypto.js";
import { getJson, setJson, getRedis } from "../db/redis.js";
import { clientIp, consumeRateLimit, sendRateLimited, rateLimit } from "../middleware/security.js";
import * as xaman from "../providers/xaman.js";
import * as wc from "../providers/walletconnect.js";
import { getWebAuthnConfig, getWebAuthnServerRuntime, publicVaultConfig } from "../webauthn/config.js";
import { createChallenge, consumeChallenge, getActiveCredentialById, getActiveCredentials, updateCredentialCounter, logWebAuthnAuditEvent, normalizeBase64Url, transportsOf } from "../webauthn/store.js";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { logger } from "../lib/logger.js";

export const CONNECT_BIND_COOKIE = "xt_connect";
const PENDING_TTL_SEC = 10 * 60;
const wcApprovals = new Map(); // payloadId -> true while the approval promise is alive in this process

function bindingHash(req, res) {
  let token = getCookie(req, CONNECT_BIND_COOKIE);
  if (!token || token.length < 20 || token.length > 100) {
    token = randomToken(24);
    setCookie(res, CONNECT_BIND_COOKIE, token, { maxAge: PENDING_TTL_SEC * 1000 * 6 });
  }
  return sha256Hex(token);
}

function boundTo(req) {
  const token = getCookie(req, CONNECT_BIND_COOKIE);
  return token ? sha256Hex(token) : "";
}

async function loginGate(wallet) {
  if (isAdminWallet(wallet)) return null;
  if (!(await getSetting("connect.enabled"))) return { status: 503, code: "CONNECT_DISABLED", error: "login is disabled" };
  if (await getSetting("app.maintenance_mode")) return { status: 503, code: "MAINTENANCE", error: "maintenance in progress, please try again later" };
  return null;
}

/** Create the login session after a provider verified the wallet. Returns an error object or null. */
export async function establishSession(req, res, wallet, provider, meta) {
  const blocked = await loginGate(wallet);
  if (blocked) return blocked;
  await createSession(req, res, wallet, provider, meta);
  return null;
}

async function providerStatus() {
  const xc = await xaman.xamanConfig();
  const wcc = await wc.wcConfig();
  const wa = await getWebAuthnConfig();
  return {
    connect_enabled: await getSetting("connect.enabled"),
    maintenance: await getSetting("app.maintenance_mode"),
    xaman: { enabled: xc.enabled && xc.configured, configured: xc.configured, missing: xc.configured ? [] : ["xaman.api_key", "xaman.api_secret"] },
    walletconnect: { enabled: wcc.enabled && wcc.configured, configured: wcc.configured, chain_id: wcc.chainId, missing: wcc.configured ? [] : ["wc.project_id"] },
    webauthn: {
      enabled: wa.enabled,
      ready: wa.enabled && !!wa.rpId && !!wa.expectedOrigin,
      onboarding_only: wa.onboardingOnly,
      require_user_verification: wa.requireUv,
      rp_id: wa.rpId,
      expected_origin: wa.expectedOrigin,
      wallet_enabled: wa.enabled && wa.vault.enabled,
      device_vault: publicVaultConfig(wa)
    },
    // Join with X or Google (Sprint 15): only together with the passkey wallet, which creates the wallet
    social: await (async () => {
      const ready = wa.enabled && wa.vault.enabled && !!wa.rpId && !!wa.expectedOrigin;
      const [x, google] = await Promise.all(SOCIAL_PROVIDERS.map((p) => providerConfig(p)));
      return { x: ready && x.enabled, google: ready && google.enabled };
    })()
  };
}

export function connectRouter() {
  const r = Router();

  r.get("/connect/config", async (req, res) => {
    res.json(await providerStatus());
  });

  // Session -------------------------
  r.get("/session", async (req, res) => {
    const o = req.owner;
    if (!o?.connected) return res.json({ connected: false, access: publicAccess(o.access) });
    if (o.provider === "WALLETCONNECT") {
      const active = await wc.topicIsActive(o.provider_meta?.wc_topic);
      if (active === false) {
        await destroySession(req, res);
        logger.info({ wallet: o.wallet_address }, "[CONNECT] walletconnect session invalidated");
        return res.json({ connected: false, reconnect_required: true, reason: "WC_SESSION_INVALID" });
      }
    }
    let passkeyActive = false;
    try {
      passkeyActive = (await getActiveCredentials(o.user_account_id, o.wallet_address)).length > 0;
    } catch {}
    const appName = await getSetting("app.name");
    return res.json({
      connected: true,
      account: o.wallet_address,
      provider: o.provider,
      provider_raw: o.provider,
      provider_display: o.provider === "WEBAUTHN" ? `${appName} PASSKEY` : o.provider,
      passkey_active: passkeyActive,
      connected_at: o.connected_at,
      provider_meta: { wc_chainId: o.provider_meta?.wc_chainId, onboarding: !!o.provider_meta?.onboarding },
      role: o.role,
      access: publicAccess(o.access)
    });
  });

  // Disconnect ------------------
  r.post("/session/logout", async (req, res) => {
    const session = await destroySession(req, res);
    if (session?.provider === "WALLETCONNECT" && session.provider_meta?.wc_topic) {
      wc.dropTopic(session.provider_meta.wc_topic).catch(() => {});
    }
    res.json({ ok: true });
  });

  const connectLimiter = rateLimit("connect:start", 30, 60);

  // Xaman ---------------------------------------------------------------------
  r.post("/connect/xaman", connectLimiter, async (req, res) => {
    const cfg = await xaman.xamanConfig();
    if (!cfg.enabled) return res.status(403).json({ ok: false, error: "Xaman login is disabled", code: "XAMAN_DISABLED" });
    if (!cfg.configured) return res.status(503).json({ ok: false, error: "Xaman not configured (set API key and secret in the admin panel)", code: "XAMAN_NOT_CONFIGURED" });
    try {
      const out = await xaman.createSignIn({ returnUrl: `${getEnv().publicUrl}/` });
      if (!out) return res.status(503).json({ ok: false, error: "Xaman unavailable", code: "XAMAN_UNAVAILABLE" });
      await setJson(`connect:xaman:${out.uuid}`, { bind: bindingHash(req, res), created_at: Date.now() }, PENDING_TTL_SEC);
      return res.json({ ok: true, ...out });
    } catch (err) {
      logger.error({ err: err.message }, "[CONNECT] xaman start failed");
      return res.status(502).json({ ok: false, error: "xaman connect failed", code: "XAMAN_START_FAILED" });
    }
  });

  r.get("/connect/xaman/:uuid", rateLimit("connect:poll", 240, 60), async (req, res) => {
    const uuid = String(req.params.uuid || "").trim().toLowerCase();
    if (!/^[0-9a-f-]{36}$/.test(uuid)) return res.status(400).json({ connected: false, error: "uuid required" });
    const pending = await getJson(`connect:xaman:${uuid}`);
    if (!pending || pending.bind !== boundTo(req)) {
      return res.status(404).json({ connected: false, error: "sign-in request not found for this browser", code: "CONNECT_REQUEST_UNKNOWN" });
    }
    if (pending.done) return res.json({ connected: true, account: pending.account, provider: "XAMAN" });
    try {
      const result = await xaman.getSignInResult(uuid);
      if (result.state === "pending") return res.json({ connected: false, pending: true });
      if (result.state === "rejected") return res.json({ connected: false, rejected: true });
      if (result.state === "expired") return res.json({ connected: false, expired: true });
      if (result.state !== "signed") {
        logger.warn({ uuid, reason: result.reason }, "[CONNECT] xaman sign-in rejected by verification");
        return res.status(409).json({ connected: false, error: "sign-in could not be verified", code: result.reason || "XAMAN_INVALID" });
      }
      // One session per payload, even with concurrent polls.
      const lock = await getRedis().set(`connect:xaman:lock:${uuid}`, "1", "EX", PENDING_TTL_SEC, "NX");
      if (!lock) return res.json({ connected: false, pending: true });
      const blocked = await establishSession(req, res, result.account, "XAMAN", { xaman_uuid: uuid });
      if (blocked) {
        await getRedis().del(`connect:xaman:lock:${uuid}`).catch(() => {});
        return res.status(blocked.status).json({ connected: false, error: blocked.error, code: blocked.code });
      }
      await setJson(`connect:xaman:${uuid}`, { ...pending, done: true, account: result.account }, 60);
      return res.json({ connected: true, account: result.account, provider: "XAMAN" });
    } catch (err) {
      logger.error({ err: err.message }, "[CONNECT] xaman status failed");
      return res.status(502).json({ connected: false, error: "xaman status failed" });
    }
  });

  // WalletConnect ---------------------------------------------------------------
  r.post("/connect/wc", connectLimiter, async (req, res) => {
    const cfg = await wc.wcConfig();
    if (!cfg.enabled) return res.status(403).json({ ok: false, error: "WalletConnect login is disabled", code: "WC_DISABLED" });
    if (!cfg.configured) return res.status(503).json({ ok: false, error: "WalletConnect not configured (set the project ID in the admin panel)", code: "WC_NOT_CONFIGURED" });
    let pairing;
    try {
      pairing = await wc.startPairing();
    } catch (err) {
      logger.error({ err: err.message }, "[CONNECT] walletconnect init failed");
      return res.status(503).json({ ok: false, error: "WalletConnect init failed", code: "WC_INIT_FAILED" });
    }
    if (!pairing) return res.status(503).json({ ok: false, error: "WalletConnect unavailable", code: "WC_UNAVAILABLE" });
    const payloadId = randomHex(16);
    const stateKey = `connect:wc:${payloadId}`;
    await setJson(stateKey, { bind: bindingHash(req, res), status: "pending", created_at: Date.now() }, PENDING_TTL_SEC);
    let qr = "";
    try {
      qr = await QRCode.toDataURL(pairing.uri, { margin: 1, width: 280, errorCorrectionLevel: "M" });
    } catch {}
    wcApprovals.set(payloadId, true);
    pairing.approval()
      .then(async (approved) => {
        const prev = (await getJson(stateKey)) || {};
        await setJson(stateKey, { ...prev, status: "connected", wallet: approved.walletAddress, topic: approved.topic, chain_id: approved.chainId }, PENDING_TTL_SEC);
      })
      .catch(async (err) => {
        const prev = (await getJson(stateKey)) || {};
        await setJson(stateKey, { ...prev, status: "rejected", error: String(err?.message || "declined or timed out").slice(0, 160) }, PENDING_TTL_SEC);
      })
      .finally(() => wcApprovals.delete(payloadId));
    return res.json({ ok: true, payloadId, uri: pairing.uri, qr });
  });

  r.get("/connect/wc/:payloadId", rateLimit("connect:poll", 240, 60), async (req, res) => {
    const payloadId = String(req.params.payloadId || "").trim();
    if (!/^[0-9a-f]{32}$/.test(payloadId)) return res.status(400).json({ connected: false, error: "payloadId required" });
    const stateKey = `connect:wc:${payloadId}`;
    const row = await getJson(stateKey);
    if (!row || row.bind !== boundTo(req)) {
      return res.status(404).json({ connected: false, error: "pairing not found for this browser", code: "CONNECT_REQUEST_UNKNOWN" });
    }
    if (row.status === "connected") {
      if (!row.session_created) {
        const lock = await getRedis().set(`connect:wc:lock:${payloadId}`, "1", "EX", PENDING_TTL_SEC, "NX");
        if (!lock) return res.json({ connected: false, pending: true });
        const blocked = await establishSession(req, res, row.wallet, "WALLETCONNECT", { wc_topic: row.topic, wc_chainId: row.chain_id });
        if (blocked) {
          await getRedis().del(`connect:wc:lock:${payloadId}`).catch(() => {});
          wc.dropTopic(row.topic, blocked.error).catch(() => {});
          return res.status(blocked.status).json({ connected: false, error: blocked.error, code: blocked.code });
        }
        await setJson(stateKey, { ...row, session_created: true }, 60);
      }
      return res.json({ connected: true, account: row.wallet, provider: "WALLETCONNECT" });
    }
    if (row.status === "rejected") return res.json({ connected: false, rejected: true, message: row.error });
    if (!wcApprovals.has(payloadId)) return res.json({ connected: false, error: true, message: "pairing expired, start again" });
    return res.json({ connected: false, pending: true });
  });

  // Passkey login ------------
  r.post("/connect/webauthn/start", async (req, res) => {
    const cfg = await getWebAuthnConfig();
    if (!cfg.enabled) return res.status(403).json({ ok: false, error: "webauthn disabled", code: "WEBAUTHN_DISABLED" });
    const runtime = await getWebAuthnServerRuntime();
    if (!runtime.ok) return res.status(503).json({ ok: false, error: runtime.error, code: "WEBAUTHN_RUNTIME_MISSING" });
    if (!cfg.rpId || !cfg.expectedOrigin) return res.status(503).json({ ok: false, error: "webauthn origin/rp configuration missing", code: "WEBAUTHN_CONFIG_MISSING" });
    const limited = await consumeRateLimit("webauthn:connect:start", clientIp(req), cfg.maxAssertionsPerMin, 60);
    if (!limited.ok) return sendRateLimited(res, limited, "too many passkey verification attempts, please retry shortly");
    const options = await runtime.generateAuthenticationOptions({
      rpID: cfg.rpId,
      timeout: cfg.timeoutMs,
      userVerification: cfg.requireUv ? "required" : "preferred"
    });
    const challengeUid = await createChallenge({
      userId: 0,
      purpose: "ASSERTION",
      challenge: options.challenge,
      ttlSec: cfg.challengeTtlSec,
      context: { rp_id: cfg.rpId, expected_origin: cfg.expectedOrigin, user_verification_required: cfg.requireUv, connect_mode: "DIRECT_CONNECT" }
    });
    await logWebAuthnAuditEvent({ event: "ASSERT_CONNECT_OPTIONS", status: "SUCCESS", challengeUid, details: { actor_source: "connect_overlay_direct" } });
    return res.json({ ok: true, challenge_uid: challengeUid, options, webauthn: { rp_id: cfg.rpId, expected_origin: cfg.expectedOrigin, user_verification_required: cfg.requireUv } });
  });

  r.post("/connect/webauthn/finish", async (req, res) => {
    const cfg = await getWebAuthnConfig();
    if (!cfg.enabled) return res.status(403).json({ ok: false, error: "webauthn disabled", code: "WEBAUTHN_DISABLED" });
    const challengeUid = String(req.body?.challenge_uid || "").trim();
    const response = req.body?.response;
    if (!challengeUid || !response || typeof response !== "object") {
      return res.status(400).json({ ok: false, error: "invalid assertion payload", code: "INVALID_PAYLOAD" });
    }
    const limited = await consumeRateLimit("webauthn:connect:finish", clientIp(req), cfg.maxAssertionsPerMin, 60);
    if (!limited.ok) return sendRateLimited(res, limited, "too many passkey verification attempts, please retry shortly");
    const runtime = await getWebAuthnServerRuntime();
    const fail = async (status, code, error, extra = {}) => {
      await logWebAuthnAuditEvent({ event: "ASSERT_CONNECT_VERIFY_FAILED", status: "FAILED", challengeUid, details: { stage: code, ...extra }, errorMessage: error });
      return res.status(status).json({ ok: false, error, code });
    };
    const consumed = await consumeChallenge(challengeUid, "ASSERTION", { userId: 0 });
    if (!consumed.ok) return fail(409, consumed.code, "security challenge expired or already used");
    if (consumed.context.connect_mode !== "DIRECT_CONNECT") return fail(409, "CHALLENGE_CONTEXT_MISSING", "challenge context mismatch");
    const credentialId = normalizeBase64Url(response.id || response.rawId);
    if (!credentialId) return fail(400, "INVALID_PAYLOAD", "credential id missing");
    const cred = await getActiveCredentialById(credentialId);
    if (!cred) return fail(409, "CREDENTIAL_NOT_FOUND", "passkey not registered here (or revoked)");
    let verification;
    try {
      verification = await runtime.verifyAuthenticationResponse({
        response,
        expectedChallenge: consumed.context.challenge,
        expectedOrigin: consumed.context.expected_origin,
        expectedRPID: consumed.context.rp_id,
        requireUserVerification: !!consumed.context.user_verification_required,
        authenticator: {
          credentialID: cred.credential_id,
          credentialPublicKey: isoBase64URL.toBuffer(cred.credential_public_key),
          counter: Number(cred.sign_count || 0),
          transports: transportsOf(cred)
        }
      });
    } catch (err) {
      return fail(401, "ASSERT_VERIFY_FAILED", "passkey verification failed", { reason: String(err?.message || "").slice(0, 120) });
    }
    if (!verification?.verified) return fail(401, "ASSERT_VERIFY_FAILED", "passkey verification failed");
    await updateCredentialCounter(cred.credential_id, verification.authenticationInfo?.newCounter ?? cred.sign_count);
    const blocked = await establishSession(req, res, cred.wallet_address, "WEBAUTHN", { webauthn: true, webauthn_login: true, credential_id: cred.credential_id });
    if (blocked) return res.status(blocked.status).json({ ok: false, error: blocked.error, code: blocked.code });
    await logWebAuthnAuditEvent({ userId: cred.user_id, walletAddress: cred.wallet_address, event: "ASSERT_CONNECT_VERIFY", status: "SUCCESS", challengeUid, details: { credential_id: cred.credential_id.slice(0, 16) } });
    return res.json({ ok: true, connected: true, account: cred.wallet_address, provider: "WEBAUTHN" });
  });

  return r;
}
