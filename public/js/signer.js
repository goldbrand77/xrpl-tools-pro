// Passkey + device vault transaction signer.
// The seed is decrypted in this browser only, used to sign, then dropped. The server receives the
// passkey assertion and the signed blob, never the seed.
import { api, apiOk, loadXrpl, loadSeedVault } from "./api.js";

const b64uToBytes = (v) => {
  let s = String(v || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
};
const bytesToB64u = (v) => {
  const bytes = v instanceof Uint8Array ? v : new Uint8Array(v instanceof ArrayBuffer ? v : v.buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

function toGetOptions(json) {
  return {
    ...json,
    challenge: b64uToBytes(json.challenge),
    allowCredentials: (json.allowCredentials || []).map((c) => ({ ...c, id: b64uToBytes(c.id) }))
  };
}

function serializeAssertion(cred) {
  const r = cred.response;
  return {
    id: cred.id,
    rawId: bytesToB64u(cred.rawId),
    type: cred.type || "public-key",
    response: {
      authenticatorData: bytesToB64u(r.authenticatorData),
      clientDataJSON: bytesToB64u(r.clientDataJSON),
      signature: bytesToB64u(r.signature),
      userHandle: r.userHandle ? bytesToB64u(r.userHandle) : undefined
    },
    // PRF outputs are secret key material: never sent to the server.
    clientExtensionResults: {}
  };
}

export async function reportVaultEvent(action, status, details = {}) {
  try { await api("/webauthn/vault/event", { method: "POST", body: { action, status, details } }); } catch {}
}

/**
 * Sign one transaction the server prepared, with the passkey wallet on this device.
 * start(credentialId) asks the server for it, finish(body) hands back the passkey answer and the signed blob.
 * getPin: async ({ minLength }) => string, used only for PIN vaults. Returns what finish() returned.
 */
export async function signPrepared({ account, start: ask, finish, source, getPin, onStatus = () => {} }) {
  const seedVault = await loadSeedVault();
  const meta = await seedVault.getVaultMeta({ walletAddress: account });
  if (!meta.found || !meta.vault_ready) throw Object.assign(new Error("vault missing"), { code: "VAULT_NOT_FOUND" });
  const status = await apiOk("/webauthn/credentials");
  const vaultCfg = status.device_vault || {};

  onStatus("Preparing transaction…");
  const start = await ask(meta.credential_id);
  if (start.tx_json?.Account !== account) throw new Error("Server prepared a transaction for another account.");

  let publicKey = toGetOptions(start.options);
  const usePin = meta.vault_strategy === seedVault.STRATEGY_PIN;
  if (!usePin) {
    publicKey = seedVault.buildPrfGetOptions(publicKey, {
      credentialId: meta.credential_id,
      requireUserVerification: vaultCfg.require_uv !== false
    });
  }
  onStatus("Confirm with your passkey…");
  const assertion = await navigator.credentials.get({ publicKey });
  const payload = serializeAssertion(assertion);

  let seed = "";
  try {
    try {
      let unlocked;
      if (usePin) {
        const pin = await getPin({ minLength: vaultCfg.pin_fallback?.min_length || 6 });
        unlocked = await seedVault.decryptSeedWithPin({
          walletAddress: account,
          pin,
          credentialId: meta.credential_id,
          rpId: meta.rp_id,
          pinMinLength: vaultCfg.pin_fallback?.min_length || 6
        });
      } else {
        unlocked = await seedVault.decryptSeedFromAssertion({ walletAddress: account, assertion, credentialId: meta.credential_id, rpId: meta.rp_id });
      }
      seed = String(unlocked?.seed || "");
      await reportVaultEvent("UNLOCK", "SUCCESS", { source, vault_strategy: meta.vault_strategy });
    } catch (err) {
      await reportVaultEvent("UNLOCK", "FAILED", { source, code: String(err?.code || "").slice(0, 48), vault_strategy: meta.vault_strategy });
      throw err;
    }
    const xrpl = await loadXrpl();
    const wallet = xrpl.Wallet.fromSeed(seed);
    if (wallet.classicAddress !== account) throw new Error("Vault seed does not match the connected account.");
    const signed = wallet.sign(start.tx_json);
    onStatus("Submitting and waiting for validation…");
    return await finish({ intent_uid: start.intent_uid, challenge_uid: start.challenge_uid, response: payload, signed_tx_blob: signed.tx_blob });
  } finally {
    seed = "";
  }
}

/** Sign and submit an XRP payment. Returns the finish response ({ tx_hash, ledger_index }). */
export function signPayment({ account, destination, amountXrp, destinationTag, getPin, onStatus }) {
  const post = (path, body) => apiOk(`/webauthn/sign/payment/${path}`, { method: "POST", body });
  return signPrepared({
    account,
    source: "wallet_payment",
    getPin,
    onStatus,
    start: (credentialId) => post("start", { destination, amount_xrp: amountXrp, destination_tag: destinationTag, credential_id: credentialId }),
    finish: (body) => post("finish", body)
  });
}
