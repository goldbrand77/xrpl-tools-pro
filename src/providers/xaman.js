// Xaman SignIn and payment payloads.
// When Xaman returns the signed SignIn blob, its signature and account are verified.
import { verifySignature, decode } from "xrpl";
import { getSetting, onSettingsChange } from "../services/settings.js";
import { logger } from "../lib/logger.js";
import { createXamanRequests } from "./xaman_requests.js";

let sdkPromise = null;
let sdkKey = "";

export async function xamanConfig() {
  const enabled = await getSetting("xaman.enabled");
  const apiKey = await getSetting("xaman.api_key");
  const apiSecret = await getSetting("xaman.api_secret");
  return { enabled, configured: !!(apiKey && apiSecret), apiKey, apiSecret };
}

export async function getXumm() {
  const cfg = await xamanConfig();
  if (!cfg.enabled || !cfg.configured) return null;
  const signature = `${cfg.apiKey}:${cfg.apiSecret.length}:${cfg.apiSecret.slice(-6)}`;
  if (sdkPromise && sdkKey === signature) return sdkPromise;
  sdkKey = signature;
  sdkPromise = (async () => {
    const mod = await import("xumm-sdk");
    const XummSdk = mod?.XummSdk || mod?.default?.XummSdk || mod?.default;
    if (!XummSdk) throw new Error("xumm-sdk missing XummSdk export");
    return createXamanRequests(new XummSdk(cfg.apiKey, cfg.apiSecret), {
      socketUrl: process.env.XAMAN_SOCKET_URL || undefined, // tests point it to a dead local port
      callsPerMinute: 10,
      onPause: (info) => logger.warn(info, "[XAMAN] requests paused")
    });
  })();
  try {
    return await sdkPromise;
  } catch (err) {
    sdkPromise = null;
    logger.error({ err: err.message }, "[XAMAN] sdk init failed");
    return null;
  }
}

onSettingsChange((changed) => {
  if (changed.some((k) => k.startsWith("xaman."))) {
    sdkPromise = null;
    sdkKey = "";
  }
});

export async function createSignIn({ returnUrl } = {}) {
  const client = await getXumm();
  if (!client) return null;
  const payload = await client.payload.create({
    txjson: { TransactionType: "SignIn" },
    options: returnUrl ? { return_url: { web: returnUrl } } : undefined,
    custom_meta: { instruction: `Sign in to ${await getSetting("app.name")}` }
  });
  const uuid = payload?.uuid || "";
  const qr = payload?.refs?.qr_png || "";
  const openUrl = payload?.next?.always || "";
  if (!uuid || !qr) throw new Error("invalid xaman payload");
  return { uuid, qr, open_url: openUrl };
}

/**
 * Status of a SignIn payload. Returns one of:
 *  { state: "pending" } | { state: "rejected" } | { state: "expired" } | { state: "signed", account }
 *  | { state: "invalid", reason }
 */
export async function getSignInResult(uuid) {
  const client = await getXumm();
  if (!client) return { state: "invalid", reason: "XAMAN_DISABLED" };
  const payload = await client.payload.get(uuid);
  if (payload.timeout) return { state: "expired" };
  if (!payload.payload) return { state: "pending" }; // no answer from Xaman yet
  const meta = payload.meta || {};
  if (String(payload.payload?.tx_type || "") !== "SignIn") return { state: "invalid", reason: "NOT_SIGNIN" };
  if (meta.resolved !== true) return { state: "pending" };
  if (meta.signed === false) return { state: "rejected" };
  const account = String(payload.response?.account || "").trim();
  if (!account) return { state: "pending" };
  // The authenticated server-to-server API response is authoritative.
  // Defence in depth: if the signed blob is decodable, it must agree with that response.
  const hex = String(payload.response?.hex || "").trim();
  if (hex) {
    let tx = null;
    try { tx = decode(hex); } catch {}
    if (tx) {
      if (tx.Account && tx.Account !== account) return { state: "invalid", reason: "ACCOUNT_MISMATCH" };
      let sigOk = null;
      try { sigOk = verifySignature(hex); } catch {}
      if (sigOk === false) return { state: "invalid", reason: "SIGNATURE_INVALID" };
    }
  }
  return { state: "signed", account, signer: String(payload.response?.signer || "") || null };
}

export async function cancelPayload(uuid) {
  const client = await getXumm();
  if (!client) return false;
  try {
    // Xaman refuses to cancel a payload that is already opened or signed: report what really happened.
    const res = await client.payload.cancel(uuid);
    return res?.result?.cancelled === true;
  } catch {
    return false;
  }
}

/** Payload for a transaction. Xaman signs with the account in txjson and submits it itself. */
export async function createTransaction(txjson, { instruction, returnUrl } = {}) {
  const client = await getXumm();
  if (!client) return null;
  const options = { submit: true };
  if (returnUrl) options.return_url = { web: returnUrl };
  const payload = await client.payload.create({
    txjson,
    options,
    custom_meta: instruction ? { instruction: String(instruction).slice(0, 280) } : undefined
  });
  const uuid = payload?.uuid || "";
  const qr = payload?.refs?.qr_png || "";
  const openUrl = payload?.next?.always || "";
  if (!uuid || !qr) throw new Error("invalid xaman payload");
  return { uuid, qr, open_url: openUrl };
}

/**
 * Status of a transaction payload (`type`: the TransactionType that was asked for):
 *  { state: "pending", opened } | { state: "rejected" }
 *  | { state: "expired", opened } (opened: it may still be signed in Xaman, the ledger has the answer)
 *  | { state: "signed", txid, account, dispatched } | { state: "invalid", reason }
 */
export async function getTransactionResult(uuid, type) {
  const client = await getXumm();
  if (!client) return { state: "invalid", reason: "XAMAN_DISABLED" };
  const payload = await client.payload.get(uuid);
  if (payload.timeout) return { state: "expired", opened: payload.timeout.opened };
  if (!payload.payload) return { state: "pending", opened: false }; // no answer from Xaman yet
  const meta = payload.meta || {};
  if (String(payload.payload?.tx_type || "") !== type) return { state: "invalid", reason: "WRONG_TYPE" };
  if (meta.resolved !== true) return { state: "pending", opened: meta.app_opened === true || meta.opened_by_deeplink === true };
  if (meta.signed === false) return { state: "rejected" };
  return {
    state: "signed",
    txid: String(payload.response?.txid || "").toUpperCase(),
    account: String(payload.response?.account || ""),
    dispatched: String(payload.response?.dispatched_result || "")
  };
}
