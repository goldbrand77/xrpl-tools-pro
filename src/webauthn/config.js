// WebAuthn runtime configuration,
// resolved from admin settings with PUBLIC_URL as the fallback for RP ID and origin.
import { getEnv } from "../config/env.js";
import { getSettings } from "../services/settings.js";

let runtimePromise = null;

/** @simplewebauthn/server, loaded lazily. */
export async function getWebAuthnServerRuntime() {
  if (!runtimePromise) {
    runtimePromise = import("@simplewebauthn/server")
      .then((mod) => ({
        ok: true,
        generateRegistrationOptions: mod.generateRegistrationOptions,
        verifyRegistrationResponse: mod.verifyRegistrationResponse,
        generateAuthenticationOptions: mod.generateAuthenticationOptions,
        verifyAuthenticationResponse: mod.verifyAuthenticationResponse
      }))
      .catch((err) => {
        runtimePromise = null;
        return { ok: false, error: `webauthn runtime unavailable: ${err.message}`, missing: ["@simplewebauthn/server"] };
      });
  }
  return runtimePromise;
}

export async function getWebAuthnConfig() {
  const s = await getSettings();
  const env = getEnv();
  return {
    enabled: !!s["webauthn.enabled"],
    onboardingOnly: !!s["webauthn.onboarding_only"],
    // after a domain move the passkeys stay registered for the old domain (related origins, DM-101)
    rpId: String(s["webauthn.rp_id"] || env.previousHost || env.publicHost || "").toLowerCase(),
    rpName: String(s["webauthn.rp_name"] || s["app.name"] || "XRPL TOOLS"),
    expectedOrigin: String(s["webauthn.expected_origin"] || env.publicOrigin || ""),
    requireUv: !!s["webauthn.require_uv"],
    challengeTtlSec: Number(s["webauthn.challenge_ttl_sec"]),
    timeoutMs: Number(s["webauthn.assertion_timeout_ms"]),
    maxAssertionsPerMin: Number(s["webauthn.max_assertions_per_min"]),
    maxSignAttemptsPerMin: Number(s["webauthn.max_sign_attempts_per_min"]),
    maxRegistrationsPerDay: Number(s["webauthn.max_registrations_per_day"]),
    vault: {
      enabled: !!s["vault.enabled"],
      requirePrf: !!s["vault.require_prf"],
      requireUv: !!s["vault.require_uv"],
      prfRetry: Number(s["vault.prf_retry"]),
      pinEnabled: !!s["vault.pin_enabled"],
      pinMinLength: Number(s["vault.pin_min_length"]),
      pinPbkdf2Iterations: Number(s["vault.pin_pbkdf2_iterations"]),
      pinMaxAttempts: Number(s["vault.pin_max_attempts"]),
      allowManualSeedPrompt: !!s["vault.allow_manual_seed_prompt"]
    }
  };
}

/** Public part of the vault configuration for the browser. */
export function publicVaultConfig(cfg) {
  return {
    enabled: cfg.vault.enabled,
    require_prf: cfg.vault.requirePrf,
    require_uv: cfg.vault.requireUv,
    prf_retry: cfg.vault.prfRetry,
    allow_manual_seed_prompt: cfg.vault.allowManualSeedPrompt,
    pin_fallback: {
      enabled: cfg.vault.pinEnabled,
      min_length: cfg.vault.pinMinLength,
      pbkdf2_iterations: cfg.vault.pinPbkdf2Iterations,
      max_attempts: cfg.vault.pinMaxAttempts
    }
  };
}
