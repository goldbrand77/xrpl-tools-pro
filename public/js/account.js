// Account page: ledger status, passkeys (list / add / revoke), device vault. Payments: wallet.js.
import { api, apiOk, el, loadSeedVault, loadWebAuthnBrowser, passkeyErrorMessage } from "./api.js";

const $ = (id) => document.getElementById(id);
const page = $("account-page");
const wallet = page.dataset.wallet;
let vaultMeta = null;

function setStatus(id, text, kind = "") {
  $(id).textContent = text || "";
  $(id).className = `status ${kind}`;
}

async function loadLedger() {
  const res = await api("/onboarding/account-status");
  const out = $("ledger-state");
  if (!res.ok) { out.textContent = res.error || "unavailable"; return; }
  if (res.ledger_state === "FUNDED") {
    out.textContent = `Active · ${res.balance_xrp} XRP`;
    out.className = "ok";
  } else {
    out.textContent = "Not activated yet: send at least the base reserve to this address.";
    out.className = "warn";
  }
}

async function loadVault() {
  const target = $("vault-state");
  try {
    const sv = await loadSeedVault();
    vaultMeta = await sv.getVaultMeta({ walletAddress: wallet });
  } catch {
    vaultMeta = null;
  }
  if (vaultMeta?.found && vaultMeta.vault_ready) {
    target.textContent = vaultMeta.vault_strategy === "PIN_VAULT" ? "Present. Unlocks with passkey + PIN." : "Present. Unlocks with your passkey.";
    target.className = "ok small";
  } else {
    target.textContent = "No wallet vault on this device. Xaman/WalletConnect accounts sign in their wallet app; passkey wallets sign only on the device where they were created.";
    target.className = "muted small";
  }
}

async function loadPasskeys() {
  const res = await api("/webauthn/credentials");
  const rows = $("pk-rows");
  rows.replaceChildren();
  if (!res.ok) { setStatus("pk-status", res.error, "bad"); return; }
  const list = res.credentials || [];
  $("pk-empty").classList.toggle("hidden", list.length > 0);
  $("pk-count").textContent = list.length ? `${list.length} active` : "";
  for (const c of list) {
    const revoke = el("button", { class: "btn small danger", type: "button", text: "Revoke" });
    revoke.addEventListener("click", async () => {
      if (!confirm("Revoke this passkey? It can no longer log in or sign.")) return;
      const r = await api("/webauthn/credentials/revoke", { method: "POST", body: { credential_id: c.credential_id } });
      if (!r.ok) return setStatus("pk-status", r.error, "bad");
      setStatus("pk-status", "Passkey revoked.", "ok");
      loadPasskeys();
    });
    const isVaultKey = vaultMeta?.credential_id === c.credential_id;
    rows.append(el("tr", {},
      el("td", { class: "mono" }, `${c.credential_id.slice(0, 18)}…`, isVaultKey ? el("span", { class: "badge ok", text: " vault key" }) : null),
      el("td", { text: c.created_at ? new Date(c.created_at).toLocaleString() : "" }),
      el("td", { text: c.last_used_at ? new Date(c.last_used_at).toLocaleString() : "never" }),
      el("td", {}, revoke)));
  }
}

async function addPasskey() {
  setStatus("pk-status", "Waiting for your passkey…");
  try {
    const { startRegistration } = await loadWebAuthnBrowser();
    const opts = await apiOk("/webauthn/register/options", { method: "POST", body: {} });
    const response = await startRegistration(opts.options);
    await apiOk("/webauthn/register/verify", { method: "POST", body: { challenge_uid: opts.challenge_uid, response } });
    setStatus("pk-status", "Passkey added. You can now log in with it.", "ok");
    loadPasskeys();
  } catch (err) {
    setStatus("pk-status", passkeyErrorMessage(err, "Adding the passkey failed."), "bad");
  }
}

$("btn-add-passkey").addEventListener("click", addPasskey);
if (new URLSearchParams(location.search).get("welcome") === "1") setStatus("pk-status", "Welcome! Your passkey wallet is ready.", "ok");

(async () => {
  await loadVault();
  await Promise.all([loadPasskeys(), loadLedger()]);
})();
