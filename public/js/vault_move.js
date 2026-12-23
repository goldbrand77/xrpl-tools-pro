// Domain move, new address (DM-102): receives the encrypted vault rows from the old address and keeps each one only
// after it unlocked once here. The check runs in this browser only: passkey (or PIN) → decrypt → the seed must give
// the same wallet address → seed dropped. A row that does not unlock is removed again. Rows already here stay untouched.
import { loadSeedVault, loadXrpl, passkeyErrorMessage } from "./api.js";

const page = document.getElementById("vault-move");
const source = page.dataset.source;
const $ = (id) => document.getElementById(id);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const MAX_ROWS = 20;
let popup = null;

function status(text, kind = "") {
  $("vm-status").textContent = text;
  $("vm-status").className = `status ${kind}`;
}

/** Asks for the PIN in the page (no browser prompt). Resolves with the PIN or null when cancelled. */
function askPin() {
  const form = $("vm-pin"), input = $("vm-pin-input");
  form.hidden = false;
  input.value = "";
  input.focus();
  return new Promise((resolve) => {
    const done = (v) => { form.hidden = true; form.onsubmit = null; $("vm-pin-cancel").onclick = null; resolve(v); };
    form.onsubmit = (e) => { e.preventDefault(); const v = input.value; input.value = ""; done(v); };
    $("vm-pin-cancel").onclick = () => done(null);
  });
}

/** Unlocks the stored row once. Returns true when the seed belongs to the row's wallet. */
async function checkUnlock(sv, row) {
  let seed = "";
  try {
    let out;
    if (row.vault_strategy === sv.STRATEGY_PIN) {
      const pin = await askPin();
      if (pin === null) throw Object.assign(new Error("cancelled"), { code: "CANCELLED" });
      out = await sv.decryptSeedWithPin({ walletAddress: row.wallet_address, pin, credentialId: row.credential_id, rpId: row.rp_id, pinMinLength: 4 });
    } else {
      const publicKey = sv.buildPrfGetOptions({ rpId: row.rp_id, timeout: 120000 }, { credentialId: row.credential_id, requireUserVerification: true });
      const assertion = await navigator.credentials.get({ publicKey });
      out = await sv.decryptSeedFromAssertion({ walletAddress: row.wallet_address, assertion, credentialId: row.credential_id, rpId: row.rp_id });
    }
    seed = String(out?.seed || "");
    const xrpl = await loadXrpl();
    return xrpl.Wallet.fromSeed(seed).classicAddress === row.wallet_address;
  } finally {
    seed = "";
  }
}

function rowItem(row, text, kind = "") {
  const li = document.createElement("li");
  li.dataset.wallet = row.wallet_address;
  const label = document.createElement("span");
  label.className = "mono";
  label.textContent = short(row.wallet_address);
  label.title = row.wallet_address;
  const note = document.createElement("span");
  note.className = `status ${kind}`;
  note.textContent = text;
  li.append(label, " ", note);
  return { li, note };
}

async function receive(records) {
  const sv = await loadSeedVault();
  const list = $("vm-rows");
  list.replaceChildren();
  list.hidden = false;
  if (!records.length) { status(`No saved wallet in that browser at ${new URL(source).host}.`, "warn"); return; }
  let kept = 0, here = 0, failed = 0;
  for (const raw of records.slice(0, MAX_ROWS)) {
    const row = sv.cleanVaultRecord(raw);
    if (!row) { failed += 1; list.append(rowItem({ wallet_address: "r?????????" }, "Skipped: not a valid vault.", "bad").li); continue; }
    const { li, note } = rowItem(row, "Checking…");
    list.append(li);
    const put = await sv.importVaultRecord(row);
    if (!put.imported) {
      note.textContent = put.reason === "exists" ? "Already in this browser: left as it is." : "Skipped: not a valid vault.";
      note.className = `status ${put.reason === "exists" ? "ok" : "bad"}`;
      if (put.reason === "exists") here += 1; else failed += 1;
      continue;
    }
    note.textContent = row.vault_strategy === sv.STRATEGY_PIN ? "Enter its PIN to check it…" : "Confirm with your passkey to check it…";
    let ok = false, why = "";
    try {
      ok = await checkUnlock(sv, row);
      if (!ok) why = "It unlocked, but to another wallet.";
    } catch (err) {
      why = err?.code === "CANCELLED" ? "Cancelled." : passkeyErrorMessage(err, "It did not unlock.");
    }
    if (ok) {
      kept += 1;
      note.textContent = "Moved and checked. Ready to use here.";
      note.className = "status ok";
    } else {
      failed += 1;
      await sv.removeVault({ walletAddress: row.wallet_address }); // only the row this page just added
      note.textContent = `Not kept: ${why} Press the button again to retry.`;
      note.className = "status bad";
    }
  }
  const parts = [];
  if (kept) parts.push(`${kept} wallet(s) moved.`);
  if (here) parts.push(`${here} already in this browser.`);
  if (failed) parts.push(`${failed} not kept: see below.`);
  status(parts.join(" ") || "No wallet was kept.", failed ? "warn" : "ok");
}

window.addEventListener("message", (e) => {
  if (e.origin !== source || !popup || e.source !== popup) return;
  const m = e.data || {};
  if (m.type !== "xt-vault-move" || m.v !== 1 || !Array.isArray(m.records)) return;
  popup.postMessage({ type: "xt-vault-move:received", count: m.records.length }, source);
  $("vm-open").disabled = false;
  receive(m.records).catch((err) => status(`The move failed: ${err?.message || err}`, "bad"));
});

$("vm-open").addEventListener("click", () => {
  popup = window.open(`${source}/vault-move`, "xt-vault-move", "popup,width=520,height=680");
  if (!popup) { status("The window was blocked. Allow pop-ups for this site and press the button again.", "bad"); return; }
  status(`Waiting for ${new URL(source).host}: press "Send" in the small window.`);
});
