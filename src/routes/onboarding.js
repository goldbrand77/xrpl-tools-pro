// Passkey wallet onboarding: config, passkey/start, complete, reset, account-status.
// Flow: start -> browser generates wallet -> POST /onboarding/wallet (ownership proof) -> passkey register
// (/webauthn/register/*) -> device vault (browser only) -> complete (login session, provider WEBAUTHN).
import { Router } from "express";
import { dropsToXrp } from "xrpl";
import { getWebAuthnConfig, publicVaultConfig } from "../webauthn/config.js";
import { getActiveCredentials } from "../webauthn/store.js";
import * as onboarding from "../services/onboarding.js";
import { upsertUserAccount } from "../services/accounts.js";
import { establishSession } from "./connect.js";
import { clientIp, consumeRateLimit, sendRateLimited } from "../middleware/security.js";
import { request } from "../xrpl/client.js";
import { logger } from "../lib/logger.js";

async function onboardingEnabled() {
  const cfg = await getWebAuthnConfig();
  return { cfg, enabled: cfg.enabled && cfg.vault.enabled };
}

export function onboardingRouter() {
  const r = Router();

  r.get("/onboarding/config", async (req, res) => {
    const { cfg, enabled } = await onboardingEnabled();
    const onb = await onboarding.getOnboarding(req);
    let credentialCount = 0;
    if (onb?.session.wallet_address) {
      const { id } = await upsertUserAccount(onb.session.wallet_address);
      credentialCount = (await getActiveCredentials(id, onb.session.wallet_address)).length;
    }
    res.json({
      ok: true,
      enabled,
      rp_id: cfg.rpId,
      require_user_verification: cfg.requireUv,
      device_vault: publicVaultConfig(cfg),
      proof_memo_type: onboarding.PROOF_MEMO_TYPE,
      session: onb
        ? {
            active: true,
            proof_nonce: onb.session.wallet_address ? null : onb.session.proof_nonce,
            wallet_address: onb.session.wallet_address,
            passkey_count: credentialCount,
            completed: !!onb.session.completed_at
          }
        : { active: false }
    });
  });

  r.post("/onboarding/passkey/start", async (req, res) => {
    const { enabled } = await onboardingEnabled();
    if (!enabled) return res.status(403).json({ ok: false, error: "passkey wallet creation is disabled", code: "WEBAUTHN_DISABLED" });
    const limited = await consumeRateLimit("onboarding:passkey:start", clientIp(req), 20, 3600);
    if (!limited.ok) {
      await onboarding.logOnboardingAuditEvent({ event: "PASSKEY_START_BLOCKED", status: "BLOCKED", details: { stage: "ip_rate_limit" } });
      return sendRateLimited(res, limited);
    }
    const session = await onboarding.startOnboarding(res);
    await onboarding.logOnboardingAuditEvent({ event: "PASSKEY_START", details: { provider_user_id: session.provider_user_id } });
    return res.json({ ok: true, provider: "PASSKEY", proof_nonce: session.proof_nonce, proof_memo_type: onboarding.PROOF_MEMO_TYPE });
  });

  r.post("/onboarding/wallet", async (req, res) => {
    const { enabled } = await onboardingEnabled();
    if (!enabled) return res.status(403).json({ ok: false, error: "passkey wallet creation is disabled", code: "WEBAUTHN_DISABLED" });
    const onb = await onboarding.getOnboarding(req);
    if (!onb || onb.session.completed_at) return res.status(409).json({ ok: false, error: "onboarding session missing, start again", code: "ONBOARDING_SESSION_MISSING" });
    const limited = await consumeRateLimit("onboarding:wallet", clientIp(req), 30, 3600);
    if (!limited.ok) return sendRateLimited(res, limited);
    const proof = onboarding.verifyWalletProof(req.body?.proof_blob, onb.session.proof_nonce);
    if (!proof.ok) {
      await onboarding.logOnboardingAuditEvent({ event: "WALLET_PROOF_FAILED", status: "BLOCKED", details: { code: proof.code } });
      return res.status(400).json({ ok: false, error: "wallet ownership proof is invalid", code: proof.code });
    }
    if (onb.session.wallet_address && onb.session.wallet_address !== proof.wallet) {
      return res.status(409).json({ ok: false, error: "a different wallet is already bound to this onboarding; reset to start over", code: "ONBOARDING_WALLET_BOUND" });
    }
    const next = { ...onb.session, wallet_address: proof.wallet, wallet_public_key: proof.publicKey, proof_nonce: null, wallet_bound_at: new Date().toISOString() };
    await onboarding.saveOnboarding(onb.token, next);
    await onboarding.logOnboardingAuditEvent({ event: "WALLET_BOUND", details: { wallet_address: proof.wallet } });
    return res.json({ ok: true, wallet_address: proof.wallet });
  });

  r.post("/onboarding/complete", async (req, res) => {
    const { enabled } = await onboardingEnabled();
    if (!enabled) return res.status(403).json({ ok: false, error: "passkey wallet creation is disabled", code: "WEBAUTHN_DISABLED" });
    const onb = await onboarding.getOnboarding(req);
    if (!onb) return res.status(409).json({ ok: false, error: "onboarding session missing", code: "ONBOARDING_SESSION_MISSING" });
    if (onb.session.completed_at) return res.status(409).json({ ok: false, error: "onboarding already completed", code: "ONBOARDING_WINDOW_CLOSED" });
    const wallet = onb.session.wallet_address;
    if (!wallet) return res.status(409).json({ ok: false, error: "create the wallet first", code: "ONBOARDING_WALLET_REQUIRED" });
    const { id: userId } = await upsertUserAccount(wallet);
    const creds = await getActiveCredentials(userId, wallet);
    if (!creds.length) return res.status(409).json({ ok: false, error: "register a passkey first", code: "NO_ACTIVE_CREDENTIAL" });
    const blocked = await establishSession(req, res, wallet, "WEBAUTHN", {
      onboarding: true,
      onboarding_provider: "PASSKEY",
      onboarding_provider_user_id: onb.session.provider_user_id,
      webauthn: true,
      webauthn_login: true,
      webauthn_onboarding_handoff: true
    });
    if (blocked) return res.status(blocked.status).json({ ok: false, error: blocked.error, code: blocked.code });
    await onboarding.upsertOnboardingAccountState(userId, wallet);
    await onboarding.endOnboarding(req, res);
    const vaultStrategy = String(req.body?.vault_strategy || "").toUpperCase().replace(/[^A-Z_]/g, "").slice(0, 16) || null;
    await onboarding.logOnboardingAuditEvent({ userId, event: "COMPLETE", details: { wallet_address: wallet, passkey_credential_count: creds.length, vault_strategy: vaultStrategy } });
    return res.json({ ok: true, connected: true, provider: "ONBOARDING_PASSKEY", account: wallet, user_account_id: userId });
  });

  r.post("/onboarding/reset", async (req, res) => {
    await onboarding.endOnboarding(req, res);
    res.json({ ok: true });
  });

  // Activation status of the connected account.
  r.get("/onboarding/account-status", async (req, res) => {
    if (!req.owner?.connected) return res.status(401).json({ ok: false, error: "connect required", code: "SESSION_REQUIRED" });
    const wallet = req.owner.wallet_address;
    try {
      const info = await request({ command: "account_info", account: wallet, ledger_index: "validated" });
      const balance = info.result?.account_data?.Balance;
      await onboarding.setAccountLedgerState(req.owner.user_account_id, "FUNDED").catch(() => {});
      return res.json({ ok: true, wallet_address: wallet, ledger_state: "FUNDED", balance_xrp: balance ? String(dropsToXrp(balance)) : null });
    } catch (err) {
      if (err?.data?.error === "actNotFound") {
        await onboarding.setAccountLedgerState(req.owner.user_account_id, "UNFUNDED").catch(() => {});
        return res.json({ ok: true, wallet_address: wallet, ledger_state: "UNFUNDED", balance_xrp: "0" });
      }
      logger.warn({ err: err.message }, "[ONBOARDING] account status lookup failed");
      return res.status(502).json({ ok: false, error: "XRPL node unavailable", code: "XRPL_UNAVAILABLE" });
    }
  });

  return r;
}

const SEED_KEYS = /^(seed|family_?seed|secret|seed_?phrase|mnemonic|private_?key|privatekey)$/i;
const FAMILY_SEED = /^s[1-9A-HJ-NP-Za-km-z]{25,34}$/;

/** The server never accepts seed material. Applied to every JSON API request. */
export function rejectSeedPayloads(req, res, next) {
  const body = req.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const [k, v] of Object.entries(body)) {
      if (SEED_KEYS.test(k) || (typeof v === "string" && FAMILY_SEED.test(v.trim()) && k !== "_csrf")) {
        logger.warn({ path: req.path, field: k }, "[SECURITY] seed payload rejected");
        return res.status(400).json({ ok: false, error: "invalid payload: seeds are never sent to the server", code: "SEED_PAYLOAD_REJECTED" });
      }
    }
  }
  return next();
}
