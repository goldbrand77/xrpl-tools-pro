// The app's own dialog for a change a module asks the user to sign. What it says comes from the app's server, not from
// the module: one sentence what happens, how much reserve comes back, which account and which wallet signs.
//   import { openSign } from "/js/sign.js";
//   const result = await openSign(signId);   // { status: "success" | "failed" | "rejected" | "expired" | "closed", tx_hash, … }
import { api, el, loadSeedVault, passkeyErrorMessage, shortAddr, sleep } from "./api.js";
import { signPrepared } from "./signer.js";

const WITH = { XAMAN: "Xaman (on your phone)", WALLETCONNECT: "your WalletConnect wallet", WEBAUTHN: "passkey wallet on this device" };

export async function openSign(signId) {
  const path = `/sign/${encodeURIComponent(signId)}`;
  const info = await api(path);
  if (!info.ok) return { status: "failed", message: info.error || "The request could not be opened." };

  const status = el("p", { class: "status", role: "status", "aria-live": "polite" });
  const say = (text, kind = "") => { status.textContent = text; status.className = `status ${kind}`; };
  const pin = el("input", { type: "password", id: "sign-pin", autocomplete: "current-password" });
  const pinBox = el("div", { class: "field", hidden: true }, el("label", { for: "sign-pin", text: "Vault PIN" }), pin);
  const qr = el("img", { class: "qr", alt: "QR code of the request for Xaman", hidden: true });
  const open = el("a", { class: "btn", target: "_blank", rel: "noopener noreferrer", text: "Open in Xaman", hidden: true });
  const sign = el("button", { class: "btn primary", type: "button", text: "Sign" });
  const cancel = el("button", { class: "btn", type: "button", text: "Cancel" });
  const rows = [["Account", shortAddr(info.account)], ["Network", info.network]];
  if (info.frees_xrp) rows.push(["Comes back to you", `${info.frees_xrp} XRP of your reserve`]);
  rows.push(["Network fee", "a few drops (far less than 0.01 XRP)"], ["Sign with", WITH[info.method] || "–"]);
  if (info.memo) rows.push(["Public memo", info.memo]);
  const dialog = el("dialog", { class: "modal", "aria-labelledby": "sign-title" },
    el("header", {}, el("h2", { id: "sign-title", text: info.title })),
    el("p", { text: info.text }),
    el("dl", { class: "kv" }, ...rows.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })])),
    pinBox, qr, el("p", { class: "center" }, open), status,
    el("div", { class: "row" }, sign, cancel));
  document.body.append(dialog);

  let result = { status: "closed" };
  let running = false;
  let waiting = false; // in the wallet, can be withdrawn
  let closed = false;

  if (!info.method) { sign.disabled = true; say(info.reason || "Signing is not available.", "bad"); }
  if (info.method === "WEBAUTHN") {
    const meta = await loadSeedVault().then((v) => v.getVaultMeta({ walletAddress: info.account })).catch(() => null);
    if (!meta?.found || !meta.vault_ready) {
      sign.disabled = true;
      say("This passkey wallet signs only on the device where it was created. Open this page on that device.", "bad");
    } else pinBox.hidden = meta.vault_strategy !== "PIN_VAULT";
  }

  const finish = (res) => {
    result = { status: res.status, message: res.message, tx_hash: res.tx_hash || null, explorer_url: res.explorer_url || "" };
    running = waiting = false;
    qr.hidden = open.hidden = pinBox.hidden = true;
    say(res.message, res.status === "success" ? "ok" : "bad");
    if (res.explorer_url) status.append(" ", el("a", { href: res.explorer_url, target: "_blank", rel: "noopener noreferrer", text: "View transaction" }));
    sign.hidden = true;
    cancel.hidden = false;
    cancel.disabled = false;
    cancel.textContent = "Close";
    cancel.focus();
    document.dispatchEvent(new Event("account:changed")); // My Account loads its figures again
  };

  async function follow() {
    const started = Date.now();
    for (let first = true; !closed && Date.now() - started < 25 * 60_000; first = false) {
      if (!first || waiting) await sleep(2500);
      if (closed || !running) return;
      const res = await api(`${path}/status`).catch(() => ({ ok: false }));
      if (!res.ok) {
        if (res.status === 404) return finish({ status: "failed", message: "The request is no longer known. Reload the page to see what changed." });
        continue; // node or network away for a moment
      }
      if (res.final) return finish(res);
      if (refused && res.status === "pending") return finish({ status: "failed", message: `${refused} Nothing was sent.` });
      if (res.status === "submitted") { waiting = false; qr.hidden = open.hidden = true; cancel.hidden = true; }
      if (res.late) qr.hidden = open.hidden = true;
      say(res.message);
    }
    if (!closed && running) finish({ status: "expired", message: "No answer from the wallet. Reload the page to see what changed." });
  }

  let refused = ""; // why the app's server did not take the signed change
  async function withPasskey() {
    let handedIn = false; // from here on only the server knows what happened
    try {
      await signPrepared({
        account: info.account,
        source: "module_change",
        getPin: async () => {
          if (!pin.value) throw Object.assign(new Error("PIN required"), { code: "VAULT_PIN_REQUIRED" });
          return pin.value;
        },
        onStatus: (t) => say(t),
        start: async (credentialId) => {
          const res = await api(`${path}/start`, { method: "POST", body: { credential_id: credentialId } });
          if (!res.ok) throw Object.assign(new Error(res.error), { code: res.code });
          return res;
        },
        finish: async (body) => {
          handedIn = true;
          const res = await api(`${path}/finish`, { method: "POST", body });
          if (!res.ok && res.code) refused = `${res.error.replace(/\.$/, "")}.`;
          return res;
        }
      });
    } catch (err) {
      if (!handedIn) return finish({ status: "failed", message: `${passkeyErrorMessage(err, "Signing failed.")} Nothing was sent.` });
    } finally {
      pin.value = "";
    }
    return follow();
  }

  sign.addEventListener("click", async () => {
    if (running) return;
    if (info.method === "WEBAUTHN" && !pinBox.hidden && !pin.value) { say("Enter your vault PIN.", "bad"); pin.focus(); return; }
    running = true;
    sign.disabled = true;
    if (info.method === "WEBAUTHN") {
      cancel.hidden = true;
      await withPasskey();
      return;
    }
    say("Creating the request…");
    const res = await api(`${path}/start`, { method: "POST" });
    if (!res.ok) {
      running = false;
      sign.disabled = res.code === "SIGN_NOT_READY";
      return say(res.error || "The request could not be started.", "bad");
    }
    waiting = true;
    sign.hidden = true;
    if (res.provider === "XAMAN") {
      qr.src = res.qr;
      qr.hidden = false;
      if (res.open_url) { open.href = res.open_url; open.hidden = false; }
      say("Scan the QR code with Xaman or open the request on your phone.");
    } else {
      say("Confirm the change in your wallet…");
    }
    await follow();
  });

  const close = async () => {
    if (!running) return dialog.close();
    if (!waiting) return; // signed: wait for the ledger
    const res = await api(`${path}/cancel`, { method: "POST" });
    if (res.canceled) finish({ status: "rejected", message: "Canceled. Nothing was changed." });
    else say("The request can't be withdrawn from here. Decline it in your wallet.", "bad");
  };
  cancel.addEventListener("click", close);
  dialog.addEventListener("cancel", (e) => { e.preventDefault(); close(); }); // Escape key

  return new Promise((resolve) => {
    dialog.addEventListener("close", () => { closed = true; dialog.remove(); resolve(result); });
    dialog.showModal();
    sign.focus();
  });
}
