// Signing with the passkey wallet: the server prepares one exact transaction, the passkey confirms it, the browser
// signs it, and only that transaction is submitted. Shared by Send and by changes a module asks for.
import { decode, hashes, verifySignature } from "xrpl";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { getWebAuthnConfig, getWebAuthnServerRuntime } from "./config.js";
import * as store from "./store.js";
import { consumeRateLimit, sendRateLimited } from "../middleware/security.js";
import { submitAndWait } from "../xrpl/client.js";
import { canonical } from "../xrpl/actions.js";
import { logger } from "../lib/logger.js";

export function guard(cfg, runtime, res) {
  if (!cfg.enabled) { res.status(403).json({ ok: false, error: "webauthn disabled", code: "WEBAUTHN_DISABLED" }); return false; }
  if (!runtime.ok) { res.status(503).json({ ok: false, error: runtime.error, code: "WEBAUTHN_RUNTIME_MISSING" }); return false; }
  if (!cfg.rpId || !cfg.expectedOrigin) { res.status(503).json({ ok: false, error: "webauthn origin/rp configuration missing", code: "WEBAUTHN_CONFIG_MISSING" }); return false; }
  return true;
}

/**
 * Signed tx must equal the intent exactly, plus only the signature fields.
 * The intent comes back from a MySQL JSON column, which reorders object keys (e.g. inside Memos),
 * so values are compared in canonical form.
 */
export function signedTxMatchesIntent(decoded, expected, sender) {
  if (!decoded || !expected) return false;
  if (decoded.Account !== sender || expected.Account !== sender) return false;
  const ignore = new Set(["SigningPubKey", "TxnSignature"]);
  const keys = new Set([...Object.keys(decoded), ...Object.keys(expected)]);
  for (const k of keys) {
    if (ignore.has(k)) continue;
    if (canonical(decoded[k]) !== canonical(expected[k])) return false;
  }
  return !!decoded.TxnSignature && !!decoded.SigningPubKey;
}

/** Who signs: the logged-in wallet and its passkeys. Answers the request itself (and returns null) if that is not possible. */
export async function passkeySigner(req, res) {
  const cfg = await getWebAuthnConfig();
  const runtime = await getWebAuthnServerRuntime();
  if (!guard(cfg, runtime, res)) return null;
  if (!req.owner?.connected) { res.status(401).json({ ok: false, error: "connect required", code: "SESSION_REQUIRED" }); return null; }
  const uid = req.owner.user_account_id;
  const wallet = req.owner.wallet_address;
  const limited = await consumeRateLimit("webauthn:sign-start", `u${uid}`, cfg.maxSignAttemptsPerMin, 60);
  if (!limited.ok) { sendRateLimited(res, limited, "too many passkey signing attempts, please retry shortly"); return null; }
  const creds = await store.getActiveCredentials(uid, wallet);
  if (!creds.length) { res.status(409).json({ ok: false, error: "no active passkey found for this account", code: "NO_ACTIVE_CREDENTIAL" }); return null; }
  return { cfg, runtime, uid, wallet, creds };
}

export function prepareFailed(res, err) {
  const notFound = err?.data?.error === "actNotFound" || /actNotFound|Account not found/i.test(String(err?.message));
  if (notFound) return res.status(409).json({ ok: false, error: "this wallet is not activated yet: send it at least the base reserve first", code: "ACCOUNT_NOT_FOUND" });
  logger.error({ err: err?.message }, "[WEBAUTHN_SIGN] autofill failed");
  return res.status(502).json({ ok: false, error: "could not prepare the transaction (XRPL node)", code: "TX_PREPARE_FAILED" });
}

/** Store the prepared transaction and ask for the passkey. Returns the answer for the browser. */
export async function startIntent({ cfg, runtime, uid, wallet, creds }, { prepared, scope, preferred, details = {} }) {
  const txType = prepared.TransactionType;
  const wanted = store.normalizeBase64Url(preferred);
  const allow = wanted ? creds.filter((c) => c.credential_id === wanted) : creds;
  const options = await runtime.generateAuthenticationOptions({
    rpID: cfg.rpId,
    allowCredentials: (allow.length ? allow : creds).map((c) => ({ id: c.credential_id, type: "public-key", transports: store.transportsOf(c) })),
    timeout: cfg.timeoutMs,
    userVerification: cfg.requireUv ? "required" : "preferred"
  });
  const intentUid = store.newIntentUid();
  const challengeUid = await store.createChallenge({
    userId: uid,
    walletAddress: wallet,
    purpose: "TX_SIGN",
    challenge: options.challenge,
    ttlSec: cfg.challengeTtlSec,
    context: { rp_id: cfg.rpId, expected_origin: cfg.expectedOrigin, user_verification_required: cfg.requireUv, intent_uid: intentUid, tx_type: txType, tx_scope: scope, wallet_address: wallet }
  });
  await store.createSignIntent({ intentUid, userId: uid, walletAddress: wallet, txType, txJson: prepared, challengeUid });
  await store.logWebAuthnAuditEvent({ userId: uid, walletAddress: wallet, event: "SIGN_INTENT_START", status: "SUCCESS", challengeUid, intentUid, details: { tx_type: txType, ...details } });
  return { ok: true, intent_uid: intentUid, challenge_uid: challengeUid, options, tx_json: prepared, account: wallet };
}

const ANSWER_AFTER_MS = 45_000; // nginx gives up after 60 seconds
export const UNKNOWN_MESSAGE = "The result is not known yet: the XRP Ledger node does not answer. Look at your account before you try again.";

/**
 * Check the passkey and the signed transaction, submit it and wait for the validated ledger.
 * accepts(intent): does this intent belong to the caller's route?
 * onResult(intentUid, { status, txHash, ledgerIndex, errorCode }) runs when the outcome is known; status "SUBMITTED" means
 * not yet: the browser got its answer, the server keeps looking and calls again.
 */
export async function finishIntent(req, res, { accepts, scopes = null, onResult, submit = submitAndWait, answerAfterMs = ANSWER_AFTER_MS }) {
  const cfg = await getWebAuthnConfig();
  const runtime = await getWebAuthnServerRuntime();
  if (!guard(cfg, runtime, res)) return undefined;
  if (!req.owner?.connected) return res.status(401).json({ ok: false, error: "connect required", code: "SESSION_REQUIRED" });
  const uid = req.owner.user_account_id;
  const wallet = req.owner.wallet_address;
  const intentUid = String(req.body?.intent_uid || "").trim();
  const challengeUid = String(req.body?.challenge_uid || "").trim();
  const response = req.body?.response;
  const blob = String(req.body?.signed_tx_blob || "").trim();
  if (!intentUid || !challengeUid || !response || typeof response !== "object" || !/^[0-9A-Fa-f]{20,20000}$/.test(blob)) {
    return res.status(400).json({ ok: false, error: "invalid sign intent payload", code: "INVALID_PAYLOAD" });
  }
  const limited = await consumeRateLimit("webauthn:sign-finish", `u${uid}`, cfg.maxSignAttemptsPerMin, 60);
  if (!limited.ok) return sendRateLimited(res, limited, "too many passkey signing attempts, please retry shortly");
  const intent = await store.getSignIntent(intentUid, uid, wallet);
  // Only the request that used up the challenge decides about the intent. A second one (double click, repeated by the
  // network) is refused, and must not write "failed" over a transaction that is on its way.
  let mine = false;
  const failIntent = async (code, message, status = 409) => {
    if (mine) {
      await store.updateSignIntent(intentUid, { status: "FAILED", error_code: code.slice(0, 64), error_message: String(message).slice(0, 255) }).catch(() => {});
      await onResult(intentUid, { status: code === "EXPIRED" ? "EXPIRED" : "FAILED", errorCode: code });
    }
    await store.logWebAuthnAuditEvent({ userId: uid, walletAddress: wallet, event: "SIGN_INTENT_FINISH_FAILED", status: "FAILED", challengeUid, intentUid, details: { stage: code }, errorMessage: message });
    return res.status(status).json({ ok: false, error: message, code });
  };
  if (!intent || !accepts(intent)) return failIntent("INTENT_NOT_FOUND", "sign intent not found", 404);
  if (intent.status !== "PENDING_AUTH") return failIntent("INTENT_NOT_ACTIVE", "sign intent is not active");
  if (intent.challenge_uid !== challengeUid) return failIntent("CHALLENGE_MISMATCH", "challenge mismatch");
  const consumed = await store.consumeChallenge(challengeUid, "TX_SIGN", { userId: uid });
  mine = consumed.ok || consumed.code === "CHALLENGE_EXPIRED";
  if (!consumed.ok) return failIntent(consumed.code, "security challenge expired or already used");
  if (consumed.context.intent_uid !== intentUid) return failIntent("CHALLENGE_MISMATCH", "challenge mismatch");
  // Each feature finishes only what it started: a swap is not finished as an order, and so on.
  if (scopes && !scopes.includes(consumed.context.tx_scope)) return failIntent("INTENT_NOT_FOUND", "sign intent not found", 404);
  const credentialId = store.normalizeBase64Url(response.id || response.rawId);
  const cred = credentialId ? await store.getActiveCredentialById(credentialId) : null;
  if (!cred || Number(cred.user_id) !== Number(uid) || cred.wallet_address !== wallet) return failIntent("CREDENTIAL_NOT_FOUND", "passkey credential not found");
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
        transports: store.transportsOf(cred)
      }
    });
  } catch (err) {
    return failIntent("ASSERT_VERIFY_FAILED", `passkey verification failed: ${String(err?.message || "").slice(0, 120)}`, 401);
  }
  if (!verification?.verified) return failIntent("ASSERT_VERIFY_FAILED", "passkey verification failed", 401);
  await store.updateCredentialCounter(cred.credential_id, verification.authenticationInfo?.newCounter ?? cred.sign_count);
  await store.updateSignIntent(intentUid, { status: "AUTH_VERIFIED" });
  let decoded;
  try {
    decoded = decode(blob);
  } catch (err) {
    return failIntent("INVALID_SIGNED_BLOB", "invalid signed transaction blob", 400);
  }
  let sigOk = false;
  try { sigOk = verifySignature(blob); } catch {}
  if (!sigOk || !signedTxMatchesIntent(decoded, intent.tx_json, wallet)) {
    return failIntent("INTENT_MISMATCH", "signed tx does not match sign intent");
  }
  await store.updateSignIntent(intentUid, { status: "SIGNED", signed_tx_blob: blob });
  // Writes down how it ended and returns the answer for the browser: [HTTP status, body].
  const settle = async (result) => {
    const { hash } = result;
    const note = (event, status, details) => store.logWebAuthnAuditEvent({ userId: uid, walletAddress: wallet, event, status, challengeUid, intentUid, details: { tx_hash: hash, ...details } });
    if (result.unknown) {
      await store.updateSignIntent(intentUid, { status: "SUBMITTED", tx_hash: hash, error_code: "RESULT_UNKNOWN", error_message: "no answer from the ledger" });
      await onResult(intentUid, { status: "SUBMITTED", txHash: hash, errorCode: "RESULT_UNKNOWN" });
      await note("SIGN_INTENT_FINISH_FAILED", "FAILED", { stage: "RESULT_UNKNOWN" });
      return [200, { ok: true, status: "submitted", tx_hash: hash, message: UNKNOWN_MESSAGE }];
    }
    if (!result.ok) {
      const code = String(result.tx_result || result.engine_result || "SUBMIT_FAILED").slice(0, 64);
      const error = result.validated ? `transaction failed on ledger (${code})`
        : code === "EXPIRED" ? "The transaction did not reach the ledger in time. Nothing was changed." : `XRPL did not accept the transaction (${code})`;
      await store.updateSignIntent(intentUid, { status: "FAILED", tx_hash: hash, error_code: code, error_message: error });
      await onResult(intentUid, { status: code === "EXPIRED" ? "EXPIRED" : "FAILED", txHash: result.validated ? hash : null, ledgerIndex: result.ledger_index, errorCode: code });
      await note("SIGN_INTENT_FINISH_FAILED", "FAILED", { tx_result: code });
      return [409, { ok: false, error, code, ...(result.validated ? { tx_hash: hash } : {}) }];
    }
    await store.updateSignIntent(intentUid, { status: "VALIDATED", tx_hash: hash, error_code: null, error_message: null });
    await onResult(intentUid, { status: "VALIDATED", txHash: hash, ledgerIndex: result.ledger_index });
    await note("SIGN_INTENT_FINISH", "SUCCESS", { ledger_index: result.ledger_index, tx_type: intent.tx_type });
    return [200, { ok: true, provider: "WEBAUTHN", status: "success", txid: hash, tx_hash: hash, ledger_index: result.ledger_index }];
  };

  let timer;
  const waited = new Promise((resolve) => { timer = setTimeout(resolve, answerAfterMs, null); });
  const outcome = submit(blob, { lastLedgerSequence: intent.tx_json.LastLedgerSequence });
  const result = await Promise.race([outcome, waited]);
  clearTimeout(timer);
  if (!result) {
    const hash = hashes.hashSignedTx(blob);
    await store.updateSignIntent(intentUid, { status: "SUBMITTED", tx_hash: hash });
    await onResult(intentUid, { status: "SUBMITTED", txHash: hash });
    outcome.then(settle).catch((err) => logger.error({ err: err.message, intent_uid: intentUid }, "[WEBAUTHN_SIGN] result not stored"));
    return res.json({ ok: true, provider: "WEBAUTHN", status: "submitted", tx_hash: hash, message: UNKNOWN_MESSAGE });
  }
  const [status, body] = await settle(result);
  return res.status(status).json(body);
}
