// Passkey API: registration, credential status/revoke,
// vault telemetry and Payment signing with the device vault.
// Safeguards:
//  - registration during onboarding uses only the wallet proven in the onboarding session (see services/onboarding.js);
//  - discoverable credentials (residentKey required) so passkey login works without typing an address;
//  - a payment intent is marked VALIDATED only after the ledger validated it.
import { Router } from "express";
import { isoBase64URL, isoUint8Array } from "@simplewebauthn/server/helpers";
import { getWebAuthnConfig, getWebAuthnServerRuntime, publicVaultConfig } from "../webauthn/config.js";
import * as store from "../webauthn/store.js";
import { getOnboarding } from "../services/onboarding.js";
import { upsertUserAccount } from "../services/accounts.js";
import { clientIp, consumeRateLimit, sendRateLimited } from "../middleware/security.js";
import { autofill } from "../xrpl/client.js";
import { finishIntent, guard, passkeySigner, prepareFailed, startIntent } from "../webauthn/signing.js";
import { parsePaymentRequest, paymentInScope, checkPayment } from "../xrpl/payment.js";
import { sendGate, maxPaymentDrops, logPaymentStart, logPaymentUpdate } from "../services/payments.js";

/** Who is registering a passkey: onboarding (proven wallet) or a connected session. */
async function registrationActor(req, cfg) {
  const onb = await getOnboarding(req);
  if (onb && !onb.session.completed_at) {
    if (!onb.session.wallet_address) {
      return { ok: false, status: 409, code: "ONBOARDING_WALLET_REQUIRED", error: "create the wallet first" };
    }
    const { id } = await upsertUserAccount(onb.session.wallet_address);
    return { ok: true, userId: id, walletAddress: onb.session.wallet_address, source: "onboarding" };
  }
  if (req.owner?.connected) {
    if (cfg.onboardingOnly) {
      return { ok: false, status: 403, code: "WEBAUTHN_SCOPE_RESTRICTED", error: "passkeys can only be added while creating a passkey wallet" };
    }
    return { ok: true, userId: req.owner.user_account_id, walletAddress: req.owner.wallet_address, source: "connect_session" };
  }
  return { ok: false, status: 401, code: "SESSION_REQUIRED", error: "connect or onboarding session required" };
}

async function sessionActor(req) {
  if (req.owner?.connected) {
    return { ok: true, userId: req.owner.user_account_id, walletAddress: req.owner.wallet_address, source: "connect_session" };
  }
  const onb = await getOnboarding(req);
  if (onb?.session.wallet_address && !onb.session.completed_at) {
    const { id } = await upsertUserAccount(onb.session.wallet_address);
    return { ok: true, userId: id, walletAddress: onb.session.wallet_address, source: "onboarding" };
  }
  return { ok: false, status: 401, code: "SESSION_REQUIRED", error: "connect required" };
}

function sanitizeDetails(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw).slice(0, 40)) {
    if (!/^[a-z0-9_]{1,48}$/i.test(k)) continue;
    if (/seed|secret|pin(?!_)/i.test(k) && !/^pin_(attempt|max_attempts|min_length|length|vault_used|fallback_enabled)$/.test(k)) continue;
    if (typeof v === "boolean" || typeof v === "number") out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 200);
    else if (v === null) out[k] = null;
  }
  return out;
}

export function webauthnRouter() {
  const r = Router();

  // Registration -----------------------------------------------------------------
  r.post("/webauthn/register/options", async (req, res) => {
    const cfg = await getWebAuthnConfig();
    const runtime = await getWebAuthnServerRuntime();
    if (!guard(cfg, runtime, res)) return;
    const actor = await registrationActor(req, cfg);
    if (!actor.ok) return res.status(actor.status).json({ ok: false, error: actor.error, code: actor.code });
    const limited = await consumeRateLimit("webauthn:register:daily", `u${actor.userId}`, cfg.maxRegistrationsPerDay, 24 * 3600);
    if (!limited.ok) return sendRateLimited(res, limited, "too many passkey registration attempts, please retry later");
    const existing = await store.getActiveCredentials(actor.userId, actor.walletAddress);
    const options = await runtime.generateRegistrationOptions({
      rpName: cfg.rpName,
      rpID: cfg.rpId,
      userID: isoUint8Array.fromUTF8String(`xt-user-${actor.userId}`),
      userName: actor.walletAddress,
      userDisplayName: `${cfg.rpName} ${actor.walletAddress.slice(0, 6)}…${actor.walletAddress.slice(-4)}`,
      timeout: cfg.timeoutMs,
      attestationType: "none",
      excludeCredentials: existing.map((c) => ({ id: c.credential_id, type: "public-key", transports: store.transportsOf(c) })),
      authenticatorSelection: { residentKey: "required", userVerification: cfg.requireUv ? "required" : "preferred" },
      supportedAlgorithmIDs: [-7, -257]
    });
    const challengeUid = await store.createChallenge({
      userId: actor.userId,
      walletAddress: actor.walletAddress,
      purpose: "REGISTER",
      challenge: options.challenge,
      ttlSec: cfg.challengeTtlSec,
      context: { rp_id: cfg.rpId, expected_origin: cfg.expectedOrigin, user_verification_required: cfg.requireUv, actor_source: actor.source }
    });
    await store.logWebAuthnAuditEvent({ userId: actor.userId, walletAddress: actor.walletAddress, event: "REGISTER_OPTIONS", status: "SUCCESS", challengeUid, details: { actor_source: actor.source, exclude_credentials: existing.length } });
    return res.json({ ok: true, challenge_uid: challengeUid, options, webauthn: { rp_id: cfg.rpId, expected_origin: cfg.expectedOrigin, user_verification_required: cfg.requireUv } });
  });

  r.post("/webauthn/register/verify", async (req, res) => {
    const cfg = await getWebAuthnConfig();
    const runtime = await getWebAuthnServerRuntime();
    if (!guard(cfg, runtime, res)) return;
    const challengeUid = String(req.body?.challenge_uid || "").trim();
    const response = req.body?.response;
    if (!challengeUid || !response || typeof response !== "object") return res.status(400).json({ ok: false, error: "invalid registration payload", code: "INVALID_PAYLOAD" });
    const actor = await registrationActor(req, cfg);
    if (!actor.ok) return res.status(actor.status).json({ ok: false, error: actor.error, code: actor.code });
    const fail = async (status, code, error, extra = {}) => {
      await store.logWebAuthnAuditEvent({ userId: actor.userId, walletAddress: actor.walletAddress, event: "REGISTER_VERIFY_FAILED", status: "FAILED", challengeUid, details: { stage: code, ...extra }, errorMessage: error });
      return res.status(status).json({ ok: false, error, code });
    };
    const consumed = await store.consumeChallenge(challengeUid, "REGISTER", { userId: actor.userId });
    if (!consumed.ok) return fail(409, consumed.code, "security challenge expired or already used");
    if (consumed.row.wallet_address !== actor.walletAddress) return fail(409, "CHALLENGE_CONTEXT_MISSING", "challenge context mismatch");
    let verification;
    try {
      verification = await runtime.verifyRegistrationResponse({
        response,
        expectedChallenge: consumed.context.challenge,
        expectedOrigin: consumed.context.expected_origin,
        expectedRPID: consumed.context.rp_id,
        requireUserVerification: !!consumed.context.user_verification_required
      });
    } catch (err) {
      return fail(400, "REGISTER_VERIFY_FAILED", "passkey registration could not be verified", { reason: String(err?.message || "").slice(0, 120) });
    }
    if (!verification?.verified || !verification.registrationInfo) return fail(400, "REGISTER_VERIFY_FAILED", "passkey registration could not be verified");
    const info = verification.registrationInfo;
    const credentialId = store.normalizeBase64Url(info.credentialID);
    if (!credentialId) return fail(400, "INVALID_PAYLOAD", "credential id missing");
    if (await store.credentialExists(credentialId)) return fail(409, "CREDENTIAL_EXISTS", "this passkey is already registered");
    const transports = Array.isArray(response?.response?.transports) ? response.response.transports.filter((t) => /^[a-z-]{2,16}$/.test(t)).slice(0, 6) : [];
    await store.insertCredential({
      userId: actor.userId,
      walletAddress: actor.walletAddress,
      credentialId,
      publicKeyB64u: isoBase64URL.fromBuffer(info.credentialPublicKey),
      aaguid: info.aaguid,
      counter: info.counter,
      transports,
      uvRequired: !!consumed.context.user_verification_required,
      discoverable: true
    });
    const prfEnabled = !!response?.clientExtensionResults?.prf?.enabled;
    await store.logWebAuthnAuditEvent({ userId: actor.userId, walletAddress: actor.walletAddress, event: "REGISTER_VERIFY", status: "SUCCESS", challengeUid, details: { actor_source: actor.source, device_type: info.credentialDeviceType, backed_up: !!info.credentialBackedUp, prf_enabled: prfEnabled } });
    return res.json({ ok: true, credential_id: credentialId, wallet_address: actor.walletAddress, prf_enabled: prfEnabled });
  });

  // Credential status / revoke -------------
  r.get("/webauthn/credentials", async (req, res) => {
    const cfg = await getWebAuthnConfig();
    const actor = await sessionActor(req);
    if (!actor.ok) return res.status(actor.status).json({ ok: false, error: actor.error, code: actor.code });
    const creds = await store.getActiveCredentials(actor.userId, actor.walletAddress);
    return res.json({
      ok: true,
      enabled: cfg.enabled,
      wallet_address: actor.walletAddress,
      rp_id: cfg.rpId,
      credentials: creds.map(store.publicCredential),
      device_vault: publicVaultConfig(cfg)
    });
  });

  r.post("/webauthn/credentials/revoke", async (req, res) => {
    if (!req.owner?.connected) return res.status(401).json({ ok: false, error: "connect required", code: "SESSION_REQUIRED" });
    const credentialId = store.normalizeBase64Url(req.body?.credential_id);
    if (!credentialId) return res.status(400).json({ ok: false, error: "credential_id required", code: "INVALID_PAYLOAD" });
    const ok = await store.revokeCredential(req.owner.user_account_id, req.owner.wallet_address, credentialId);
    await store.logWebAuthnAuditEvent({ userId: req.owner.user_account_id, walletAddress: req.owner.wallet_address, event: "CREDENTIAL_REVOKE", status: ok ? "SUCCESS" : "FAILED", details: { credential_id: credentialId.slice(0, 16) } });
    if (!ok) return res.status(404).json({ ok: false, error: "passkey not found", code: "CREDENTIAL_NOT_FOUND" });
    return res.json({ ok: true });
  });

  // Vault telemetry -------------------------
  r.post("/webauthn/vault/event", async (req, res) => {
    const actor = await sessionActor(req);
    const limited = await consumeRateLimit("webauthn:vault:event", clientIp(req), 60, 60);
    if (!limited.ok) return sendRateLimited(res, limited);
    const action = String(req.body?.action || "").trim().toUpperCase().replace(/[^A-Z_]/g, "").slice(0, 24);
    const status = String(req.body?.status || "SUCCESS").trim().toUpperCase().replace(/[^A-Z_]/g, "").slice(0, 24) || "SUCCESS";
    if (!action) return res.status(400).json({ ok: false, error: "action required", code: "INVALID_PAYLOAD" });
    await store.logWebAuthnAuditEvent({
      userId: actor.ok ? actor.userId : null,
      walletAddress: actor.ok ? actor.walletAddress : null,
      event: `VAULT_${action}`,
      status,
      details: sanitizeDetails(req.body?.details)
    });
    return res.json({ ok: true });
  });

  // Payment signing (changes a module asks for: services/signing.js) ---------------
  r.post("/webauthn/sign/payment/start", async (req, res) => {
    const signer = await passkeySigner(req, res);
    if (!signer) return undefined;
    const { wallet } = signer;
    const parsed = parsePaymentRequest(req.body, wallet, { maxDrops: await maxPaymentDrops() });
    if (parsed.error) return res.status(400).json({ ok: false, error: parsed.error, code: "INVALID_PAYMENT", field: parsed.field });
    const blocked = await sendGate(req.owner);
    if (blocked) {
      if (blocked.code === "RATE_LIMITED") return sendRateLimited(res, { retryAfterSec: blocked.retry_after_sec }, blocked.error);
      return res.status(blocked.status).json({ ok: false, error: blocked.error, code: blocked.code });
    }
    let prepared;
    try {
      const check = await checkPayment(parsed.tx);
      if (!check.ok) {
        const e = check.errors[0];
        return res.status(409).json({ ok: false, error: e.message, code: e.code === "SENDER_NOT_ACTIVATED" ? "ACCOUNT_NOT_FOUND" : e.code, field: e.field, errors: check.errors });
      }
      prepared = await autofill(parsed.tx);
    } catch (err) {
      return prepareFailed(res, err);
    }
    if (!paymentInScope(prepared, wallet) || !prepared.LastLedgerSequence) {
      return res.status(400).json({ ok: false, error: "unsupported webauthn signing scope", code: "TX_SCOPE_BLOCKED" });
    }
    const intent = await startIntent(signer, { prepared, scope: "SEND_PAYMENT", preferred: req.body?.credential_id, details: { amount_drops: prepared.Amount } });
    await logPaymentStart({ sendUid: intent.intent_uid, userId: signer.uid, wallet, provider: "WEBAUTHN", tx: prepared });
    return res.json(intent);
  });

  r.post("/webauthn/sign/payment/finish", (req, res) =>
    finishIntent(req, res, { accepts: (intent) => intent.tx_type === "Payment", scopes: ["SEND_PAYMENT"], onResult: (intentUid, result) => logPaymentUpdate(intentUid, result) }));

  return r;
}
