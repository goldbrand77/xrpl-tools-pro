// Passkey wallet onboarding ceremony:
// start -> generate wallet in browser -> prove ownership -> seed backup -> passkey -> device vault -> complete.
import { api, apiOk, loadXrpl, loadSeedVault, loadWebAuthnBrowser, passkeyErrorMessage, showPasskeyStoreHint } from "./api.js";
import { reportVaultEvent } from "./signer.js";

const $ = (id) => document.getElementById(id);
const state = { wallet: null, nonce: "", memoType: "", cfg: null, credentialId: "", vaultStrategy: "", busy: false };

function status(text, kind = "") {
  $("wc-status").textContent = text || "";
  $("wc-status").className = `status ${kind}`;
}
function error(text) {
  $("wc-error").textContent = text;
  $("wc-error").classList.toggle("hidden", !text);
}
function step(id, { done = false, unlocked = true } = {}) {
  const li = $(id);
  li.classList.toggle("done", done);
  li.classList.toggle("locked", !unlocked);
}
const toHex = (s) => Array.from(new TextEncoder().encode(s)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();

async function busy(fn) {
  if (state.busy) return;
  state.busy = true;
  error("");
  try { await fn(); } catch (err) { error(passkeyErrorMessage(err, "Something went wrong.")); status(""); } finally { state.busy = false; }
}

async function init() {
  const cfg = await api("/onboarding/config");
  state.cfg = cfg;
  if (!cfg.enabled) {
    error("Creating a wallet with a passkey is disabled on this site.");
    $("btn-generate").disabled = true;
    return;
  }
  const seedVault = await loadSeedVault().catch(() => null);
  const { browserSupportsWebAuthn } = await loadWebAuthnBrowser();
  if (!browserSupportsWebAuthn() || !seedVault?.isSupported()) {
    error("This browser does not support passkeys and the secure wallet vault. Use a current Chrome, Safari, Edge or Firefox.");
    $("btn-generate").disabled = true;
    return;
  }
  // Joining with X or Google (Sprint 15): the session holds the identity and the proof nonce; keep it while no wallet is
  // bound yet. Otherwise a seed exists only in this page's memory: a reload means starting over.
  const s = cfg.session || {};
  if (s.active && s.social && !s.wallet_address && !s.completed && s.proof_nonce) {
    state.social = s.social;
    state.nonce = s.proof_nonce;
    state.memoType = cfg.proof_memo_type;
    const box = $("wc-social");
    box.textContent = `Joining with ${s.social.provider === "google" ? "Google" : "X"} as ${s.social.name}. Your ${s.social.provider === "google" ? "Google" : "X"} account will belong to this new wallet.`;
    box.classList.remove("hidden");
  } else if (s.active) {
    await api("/onboarding/reset", { method: "POST", body: {} });
    if (s.social) error(`Your sign-in with ${s.social.provider === "google" ? "Google" : "X"} was lost when the page reloaded. Open Connect and continue with ${s.social.provider === "google" ? "Google" : "X"} again.`);
  }
  $("pin-min").textContent = String(cfg.device_vault?.pin_fallback?.min_length || 6);
}

async function generate() {
  status("Starting…");
  if (!state.social) {
    const start = await apiOk("/onboarding/passkey/start", { method: "POST", body: {} });
    state.nonce = start.proof_nonce;
    state.memoType = start.proof_memo_type;
  }
  const xrpl = await loadXrpl();
  const wallet = xrpl.Wallet.generate();
  // Ownership proof: an AccountSet that can never apply (Fee 0, Sequence 0, LastLedgerSequence 1).
  const proof = wallet.sign({
    TransactionType: "AccountSet",
    Account: wallet.classicAddress,
    Fee: "0",
    Sequence: 0,
    LastLedgerSequence: 1,
    Memos: [{ Memo: { MemoType: toHex(state.memoType), MemoData: toHex(state.nonce) } }]
  });
  await apiOk("/onboarding/wallet", { method: "POST", body: { proof_blob: proof.tx_blob } });
  state.wallet = { address: wallet.classicAddress, seed: wallet.seed };
  $("wallet-address").textContent = wallet.classicAddress;
  $("wallet-out").classList.remove("hidden");
  $("seed-value").textContent = wallet.seed;
  $("seed-value").classList.remove("hidden");
  $("seed-ack").disabled = false;
  $("btn-generate").disabled = true;
  step("step-generate", { done: true });
  step("step-seed");
  status("Wallet created. Back up the seed before continuing.");
}

async function createPasskey() {
  const { startRegistration } = await loadWebAuthnBrowser();
  status("Creating passkey…");
  const opts = await apiOk("/webauthn/register/options", { method: "POST", body: {} });
  const options = { ...opts.options, extensions: { ...(opts.options.extensions || {}), prf: {} } };
  const response = await startRegistration(options);
  const verified = await apiOk("/webauthn/register/verify", { method: "POST", body: { challenge_uid: opts.challenge_uid, response } });
  state.credentialId = verified.credential_id;
  // What the authenticator told us at creation: is it on another device (phone via QR), does it support PRF?
  state.crossDevice = response?.authenticatorAttachment === "cross-platform";
  state.prfAtCreate = response?.clientExtensionResults?.prf?.enabled; // true, false or undefined (unknown)
  $("btn-passkey").disabled = true;
  status("Passkey created. Securing the wallet on this device…");
  await createVault(opts.webauthn?.rp_id || state.cfg.rp_id);
}

async function createVault(rpId) {
  const seedVault = await loadSeedVault();
  const vaultCfg = state.cfg.device_vault || {};
  const plan = seedVault.buildVaultStrategyPlan({ deviceVaultConfig: vaultCfg });
  // The passkey said at creation that it has no PRF: asking again can't help, go to the PIN vault.
  const prfImpossible = state.prfAtCreate === false;
  if (plan.primary === seedVault.STRATEGY_PRF && !prfImpossible) {
    try {
      status(state.crossDevice
        ? "Last step: scan the QR code once more with the same phone to lock the wallet vault."
        : "Last step: confirm with your passkey once more to lock the wallet vault.");
      const out = await seedVault.createVaultFromSeed({
        walletAddress: state.wallet.address,
        seed: state.wallet.seed,
        credentialId: state.credentialId,
        rpId,
        requireUserVerification: vaultCfg.require_uv !== false,
        prfRetry: vaultCfg.prf_retry,
        // Passkey on a phone: one try only (each try is another scan), in the form phones support best.
        prfModes: state.crossDevice ? ["EVAL_ONLY"] : null
      });
      await reportVaultEvent("SETUP", "SUCCESS", { source: "onboarding", vault_strategy: out.vault_strategy });
      return vaultReady(out.vault_strategy);
    } catch (err) {
      await reportVaultEvent("SETUP", "FAILED", { source: "onboarding", code: String(err?.code || "").slice(0, 48), vault_strategy: "PRF_VAULT" });
      const prfProblem = /^VAULT_PRF/.test(String(err?.code || ""));
      if (!(prfProblem && plan.pin_fallback_enabled)) throw err;
    }
  }
  if (!plan.pin_fallback_enabled) throw Object.assign(new Error("no vault strategy available"), { code: "VAULT_PRF_UNSUPPORTED" });
  $("pin-box").classList.remove("hidden");
  status(state.crossDevice
    ? "This phone's passkey can't lock the vault by itself. Set a vault PIN to finish (you'll need it together with the passkey to sign)."
    : "Set a vault PIN to finish securing the wallet.");
}

async function createPinVault() {
  const seedVault = await loadSeedVault();
  const vaultCfg = state.cfg.device_vault || {};
  const pin = $("pin-input").value;
  if (pin !== $("pin-input2").value) throw new Error("The two PINs do not match.");
  const out = await seedVault.createPinVaultFromSeed({
    walletAddress: state.wallet.address,
    seed: state.wallet.seed,
    pin,
    credentialId: state.credentialId,
    rpId: state.cfg.rp_id,
    pinMinLength: vaultCfg.pin_fallback?.min_length,
    pbkdf2Iterations: vaultCfg.pin_fallback?.pbkdf2_iterations
  });
  $("pin-input").value = "";
  $("pin-input2").value = "";
  $("pin-box").classList.add("hidden");
  await reportVaultEvent("SETUP", "SUCCESS", { source: "onboarding", vault_strategy: out.vault_strategy, pin_vault_used: true });
  vaultReady(out.vault_strategy);
}

function vaultReady(strategy) {
  state.vaultStrategy = strategy;
  step("step-passkey", { done: true });
  step("step-complete");
  $("btn-complete").disabled = false;
  status(strategy === "PIN_VAULT" ? "Wallet secured with passkey + PIN on this device." : "Wallet secured with your passkey on this device.", "ok");
}

async function complete() {
  status("Logging in…");
  await apiOk("/onboarding/complete", { method: "POST", body: { vault_strategy: state.vaultStrategy } });
  state.wallet.seed = "";
  $("seed-value").textContent = "";
  location.assign("/account?welcome=1");
}

$("btn-generate").addEventListener("click", () => busy(generate));
$("seed-ack").addEventListener("change", (e) => {
  const ok = e.target.checked && !!state.wallet;
  $("btn-passkey").disabled = !ok || !!state.credentialId;
  step("step-seed", { done: ok, unlocked: true });
  step("step-passkey", { unlocked: ok });
});
$("btn-passkey").addEventListener("click", () => busy(createPasskey));
$("btn-pin").addEventListener("click", () => busy(createPinVault));
showPasskeyStoreHint($("passkey-hint"));
$("btn-complete").addEventListener("click", () => busy(complete));
$("btn-reset").addEventListener("click", async () => {
  await api("/onboarding/reset", { method: "POST", body: {} });
  location.reload();
});
window.addEventListener("beforeunload", (e) => {
  if (state.wallet?.seed && !state.vaultStrategy) e.preventDefault();
});

init().catch((err) => error(err.message));
