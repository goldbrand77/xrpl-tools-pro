// Domain move, old address (DM-102): hands the encrypted vault rows of this browser to the new address.
// Opened as a popup by <new address>/vault-move. Sends only to that exact origin (postMessage target), only after the
// user pressed the button, and only the encrypted rows. Nothing is decrypted here and nothing is deleted.
(() => {
  const page = document.getElementById("vault-move-send");
  const target = page.dataset.target;
  const $ = (id) => document.getElementById(id);
  const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  const KIND = { PRF_VAULT: "passkey", PIN_VAULT: "passkey + PIN" };

  const state = (text, kind = "") => {
    const p = document.createElement("p");
    p.textContent = text;
    if (kind) p.className = `status ${kind}`;
    $("vm-state").replaceChildren(p);
  };
  const closeButton = () => {
    $("vm-close").hidden = false;
    $("vm-close").addEventListener("click", () => window.close());
  };

  window.addEventListener("message", (e) => {
    if (e.origin !== target || e.source !== window.opener) return;
    const m = e.data || {};
    if (m.type === "xt-vault-move:received") {
      state(`Received by ${new URL(target).host}: ${Number(m.count) || 0} wallet(s). Unlock each one there once to keep it. You can close this window.`, "ok");
      $("vm-send").hidden = true;
      closeButton();
    }
  });

  (async () => {
    if (!window.opener) {
      state(`Open this page from ${target}/vault-move: it starts the move there.`, "warn");
      return;
    }
    let rows = [];
    try {
      rows = await window.XRPLToolsSeedVault.exportVaultRecords();
    } catch {
      state("This browser's storage can't be read here (private window or storage blocked).", "bad");
      closeButton();
      return;
    }
    if (!rows.length) {
      state(`No saved wallet in this browser at ${location.host}. Did you save it in another browser or on another device? Open ${location.host} there.`);
      window.opener.postMessage({ type: "xt-vault-move", v: 1, records: [] }, target);
      closeButton();
      return;
    }
    state(`${rows.length} saved wallet(s) in this browser:`);
    const list = $("vm-list");
    for (const r of rows) {
      const li = document.createElement("li");
      li.textContent = `${short(r.wallet_address)} · unlocks with ${KIND[r.vault_strategy] || "passkey"}`;
      li.title = r.wallet_address;
      list.append(li);
    }
    list.hidden = false;
    $("vm-what").hidden = false;
    $("vm-send").hidden = false;
    $("vm-send").addEventListener("click", () => {
      $("vm-send").disabled = true;
      // the target origin makes sure only the new address can read it, even if the other window went elsewhere
      window.opener.postMessage({ type: "xt-vault-move", v: 1, records: rows }, target);
      state("Sent. Waiting for the new address…");
    });
  })();
})();
