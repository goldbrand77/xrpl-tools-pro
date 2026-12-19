// My Account: live balance, Send (Xaman / WalletConnect / passkey wallet), Receive (QR) and payment history.
import { api, apiOk, el, sleep, shortAddr, loadSeedVault, passkeyErrorMessage } from "./api.js";
import { signPayment } from "./signer.js";
import { onPrice } from "./price.js";

const $ = (id) => document.getElementById(id);
const page = $("account-page");
const wallet = page.dataset.wallet;
const METHOD_LABEL = { XAMAN: "Xaman (on your phone)", WALLETCONNECT: "Your WalletConnect wallet", WEBAUTHN: "Passkey wallet on this device" };

let summary = null;
let price = null;
let vaultMeta = null;
let pending = null; // { send_id } while a Xaman / WalletConnect request is open
let historyMarker = null;
let latest = []; // newest history entries, as last loaded

function setStatus(id, text, kind = "") {
  $(id).textContent = text || "";
  $(id).className = `status ${kind}`;
}

function show(id, on) { $(id).classList.toggle("hidden", !on); }

function fieldErrors(errors = {}) {
  for (const node of document.querySelectorAll("#send-form .err")) node.textContent = errors[node.dataset.for] || "";
}

// Balance -------------------------------------------------------------------------------
function showValue() {
  const n = price && summary?.network === "mainnet" ? Number(summary.balance_xrp) * price.rlusd : 0;
  $("w-value").textContent = n ? ` · about ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} RLUSD` : "";
}
onPrice((p) => { price = p; showValue(); });

async function loadSummary() {
  const res = await api("/wallet/summary");
  if (!res.ok) {
    $("w-balance").textContent = "–";
    setStatus("send-status", res.error || "Balance unavailable.", "bad");
    return;
  }
  summary = res;
  $("w-balance").textContent = res.balance_xrp;
  showValue();
  $("w-available").textContent = res.available_xrp;
  $("w-reserve").textContent = res.reserve_xrp;
  $("w-reserve-help").textContent = res.owner_count
    ? `${res.reserve_base_xrp} XRP for the account itself, the rest for ${res.owner_count} ${res.owner_count === 1 ? "thing" : "things"} it stores, such as trust lines and offers.`
    : "Locked by the XRP Ledger while the account exists.";
  $("w-base-reserve").textContent = res.reserve_base_xrp;
  show("w-unfunded", !res.activated);
  $("w-network").textContent = res.network;
  await applySendAvailability();
}

async function applySendAvailability() {
  let reason = summary.send.enabled ? "" : summary.send.reason || "Sending is not available.";
  if (!reason && summary.send.method === "WEBAUTHN") {
    try {
      const sv = await loadSeedVault();
      vaultMeta = await sv.getVaultMeta({ walletAddress: wallet });
    } catch {
      vaultMeta = null;
    }
    if (!vaultMeta?.found || !vaultMeta.vault_ready) {
      reason = "The key of this passkey wallet is stored in the browser where you created it. Open this site in that browser to send.";
    }
  }
  if (!reason && !summary.activated) reason = "Activate the wallet first: receive at least the base reserve.";
  $("send-off").textContent = reason;
  show("send-off", !!reason);
  $("send-review-btn").disabled = !!reason;
  $("send-max").disabled = !!reason;
}

// Send ----------------------------------------------------------------------------------
function formValues() {
  return {
    destination: $("send-dest").value.trim(),
    amount_xrp: $("send-amount").value.trim().replace(",", "."),
    destination_tag: $("send-tag").value.trim()
  };
}

async function review(e) {
  e.preventDefault();
  fieldErrors();
  setStatus("send-status", "Checking…");
  const btn = $("send-review-btn");
  btn.disabled = true;
  try {
    const res = await api("/send/check", { method: "POST", body: formValues() });
    if (!res.ok) {
      if (res.field) fieldErrors({ [res.field]: res.error });
      setStatus("send-status", res.field ? "" : res.error || "Check failed.", res.field ? "" : "bad");
      return;
    }
    if (!res.can_send) {
      const byField = {};
      for (const err of res.errors) if (err.field && !byField[err.field]) byField[err.field] = err.message;
      fieldErrors(byField);
      setStatus("send-status", res.errors.filter((x) => !x.field).map((x) => x.message).join(" "), "bad");
      return;
    }
    setStatus("send-status", "");
    $("r-dest").textContent = res.payment.destination;
    $("r-amount").textContent = res.payment.amount_xrp;
    $("r-tag").textContent = res.payment.destination_tag ?? "none";
    $("r-memo").textContent = res.payment.memo || "";
    $("r-method").textContent = METHOD_LABEL[summary.send.method] || summary.send.method;
    const list = $("r-warnings");
    list.replaceChildren(...res.warnings.map((w) => el("li", { class: "warn", text: w.message })));
    show("r-pin-box", summary.send.method === "WEBAUTHN" && vaultMeta?.vault_strategy === "PIN_VAULT");
    show("send-form", false);
    show("send-review", true);
    $("r-confirm").focus();
  } finally {
    btn.disabled = false;
  }
}

function backToForm() {
  show("send-review", false);
  show("send-progress", false);
  show("send-form", true);
  $("r-pin").value = "";
}

function resetProgress() {
  for (const id of ["p-qr", "p-open", "p-cancel", "p-new"]) show(id, false);
}

async function confirmSend() {
  const btn = $("r-confirm");
  btn.disabled = true;
  try {
    if (summary.send.method === "WEBAUTHN") return await sendWithPasskey();
    return await sendWithWallet();
  } finally {
    btn.disabled = false;
  }
}

async function sendWithPasskey() {
  const v = formValues();
  try {
    const result = await signPayment({
      account: wallet,
      destination: v.destination,
      amountXrp: v.amount_xrp,
      destinationTag: v.destination_tag,
      getPin: async () => {
        const pin = $("r-pin").value;
        if (!pin) throw Object.assign(new Error("PIN required"), { code: "VAULT_PIN_REQUIRED" });
        return pin;
      },
      onStatus: (t) => setStatus("send-status", t)
    });
    $("r-pin").value = "";
    if (result.status === "submitted") return done({ status: "submitted", message: result.message, tx_hash: result.tx_hash, explorer_url: explorerUrl(result.tx_hash) });
    done({ status: "success", message: `Validated in ledger ${result.ledger_index}.`, tx_hash: result.tx_hash, explorer_url: explorerUrl(result.tx_hash) });
  } catch (err) {
    setStatus("send-status", passkeyErrorMessage(err, "Payment failed."), "bad");
  }
}

async function sendWithWallet() {
  setStatus("send-status", "Creating the request…");
  let start;
  try {
    start = await apiOk("/send/start", { method: "POST", body: formValues() });
  } catch (err) {
    if (err.data?.field) {
      backToForm();
      fieldErrors({ [err.data.field]: err.message });
      setStatus("send-status", "");
    } else {
      setStatus("send-status", err.message || "Could not start the payment.", "bad");
    }
    return;
  }
  pending = { send_id: start.send_id };
  show("send-review", false);
  show("send-progress", true);
  resetProgress();
  if (start.provider === "XAMAN") {
    $("p-qr").src = start.qr;
    show("p-qr", true);
    if (start.open_url) { $("p-open").href = start.open_url; show("p-open", true); }
    show("p-cancel", true);
    setStatus("send-status", "Scan the QR code with Xaman or open the request on your phone.");
  } else {
    setStatus("send-status", "Confirm the payment in your wallet app…");
  }
  await poll(start.send_id);
}

async function poll(sendId) {
  const started = Date.now();
  while (pending?.send_id === sendId && Date.now() - started < 25 * 60 * 1000) {
    await sleep(2500);
    if (pending?.send_id !== sendId) return;
    const res = await api(`/send/status/${sendId}`);
    if (!res.ok) {
      if (res.status === 404) return done({ status: "failed", message: "The payment request is no longer known. Check your history before retrying." });
      continue; // transient (node or network): keep polling
    }
    if (res.status === "submitted") {
      show("p-qr", false); show("p-open", false); show("p-cancel", false);
    }
    if (res.final) return done(res);
    if (res.late) { show("p-qr", false); show("p-open", false); }
    setStatus("send-status", res.message);
  }
  if (pending?.send_id === sendId) done({ status: "expired", message: "No answer from the wallet. Check your history before retrying." });
}

function explorerUrl(hash) {
  return summary?.explorer && hash ? `${summary.explorer}/transactions/${hash}` : "";
}

function done(res) {
  pending = null;
  resetProgress();
  show("send-review", false);
  show("send-progress", true);
  show("p-new", true);
  const sent = res.status === "success" || res.status === "submitted"; // submitted: signed, the ledger has not answered yet
  const node = $("send-status");
  node.className = `status ${res.status === "success" ? "ok" : sent ? "warn" : "bad"}`;
  node.replaceChildren(res.status === "success" ? `Sent. ${res.message}` : res.message || "Payment failed.");
  const url = res.explorer_url || explorerUrl(res.tx_hash);
  if (url) {
    node.append(" ", el("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: "View transaction" }));
  }
  if (sent) {
    $("send-dest").value = "";
    $("send-amount").value = "";
    $("send-tag").value = "";
  }
  loadSummary();
  loadHistory(true);
}

async function cancelPending() {
  if (!pending) return;
  const id = pending.send_id;
  const res = await api(`/send/cancel/${id}`, { method: "POST" });
  if (res.ok && res.canceled) {
    pending = null;
    done({ status: "rejected", message: "Canceled. Nothing was sent." });
  } else {
    setStatus("send-status", res.ok ? "Already opened in Xaman: decline it there to cancel." : res.error, "bad");
  }
}

function fillMax() {
  if (summary) $("send-amount").value = summary.available_xrp;
}

// Receive -------------------------------------------------------------------------------
let qrTimer = null;
async function loadReceiveQr() {
  const tag = $("rcv-tag").value.trim();
  const res = await api(`/wallet/receive${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`);
  if (!res.ok) return setStatus("rcv-status", res.error, "bad");
  setStatus("rcv-status", res.destination_tag !== null ? `Code includes destination tag ${res.destination_tag}.` : "");
  $("rcv-qr").src = res.qr;
}

async function copyAddress() {
  try {
    await navigator.clipboard.writeText(wallet);
    setStatus("rcv-status", "Address copied.", "ok");
  } catch {
    setStatus("rcv-status", "Copy is blocked in this browser: select the address and copy it manually.", "bad");
  }
}

// History -------------------------------------------------------------------------------
function fmtDate(iso) {
  return iso ? new Date(iso).toLocaleString() : "";
}

function historyRow(e) {
  const dir = { in: "Received", out: "Sent", self: "Self" }[e.direction];
  const amt = e.amount ? `${e.direction === "out" ? "−" : e.direction === "in" ? "+" : ""}${e.amount.value} ${e.amount.currency}` : "";
  const ok = e.result === "tesSUCCESS";
  const link = e.explorer_url ? el("a", { href: e.explorer_url, target: "_blank", rel: "noopener noreferrer", text: ok ? "ok" : e.result }) : (ok ? "ok" : e.result);
  return el("tr", {},
    el("td", { text: fmtDate(e.date) }),
    el("td", {}, el("span", { class: `badge ${e.direction === "in" ? "ok" : ""}`, text: dir })),
    el("td", {},
      el("span", { class: "mono", title: e.counterparty, text: shortAddr(e.counterparty) }),
      e.memo ? el("div", { class: "muted small memo", title: e.memo, text: e.memo }) : null),
    el("td", { class: `num ${e.direction === "in" ? "ok" : ""}`, text: amt }),
    el("td", { text: e.destination_tag ?? "" }),
    el("td", { class: ok ? "" : "bad" }, link));
}

async function loadHistory(reset = false) {
  if (reset) historyMarker = null;
  const res = await api(`/wallet/history${historyMarker ? `?marker=${encodeURIComponent(historyMarker)}` : ""}`);
  if (!res.ok) return setStatus("h-status", res.error || "History unavailable.", "bad");
  setStatus("h-status", "");
  if (!historyMarker) latest = res.entries;
  const rows = $("h-rows");
  if (reset) rows.replaceChildren();
  rows.append(...res.entries.map(historyRow));
  historyMarker = res.marker;
  show("h-more", !!res.marker);
  show("h-empty", rows.children.length === 0 && !res.marker);
}

// Live ----------------------------------------------------------------------------------
// The server tells us when a confirmed transaction touched this account; then balance and history load again. Without
// that connection the page asks once a minute. Nothing runs while the tab is hidden.
const LIVE_GAP_MS = 3000;
let live = null;
let liveTimer = null;
let lastRefresh = 0;
let receivedTimer = null;
let awaited = ""; // transaction we were told about and have not seen in the history yet

async function refreshLive() {
  liveTimer = null;
  lastRefresh = Date.now();
  const known = new Set(latest.map((e) => e.hash));
  const before = summary?.balance_xrp;
  await Promise.all([loadSummary(), loadHistory(true)]);
  document.dispatchEvent(new Event("account:updated")); // for the tabs of modules
  if (before !== undefined && summary?.balance_xrp !== before) {
    const card = $("balance-card");
    card.classList.remove("changed");
    void card.offsetWidth; // restart the highlight
    card.classList.add("changed");
  }
  if (awaited) {
    const missing = !latest.some((e) => e.hash === awaited);
    awaited = "";
    if (missing) changed(); // the node may list it a moment later (once more; not every transaction is a payment)
  }
  const fresh = known.size || before !== undefined ? latest.filter((e) => !known.has(e.hash) && e.direction === "in" && e.result === "tesSUCCESS" && e.amount) : [];
  if (!fresh.length) return;
  $("w-received").textContent = `Received ${fresh.map((e) => `+${e.amount.value} ${e.amount.currency}`).join(", ")}`;
  show("w-received", true);
  clearTimeout(receivedTimer);
  receivedTimer = setTimeout(() => show("w-received", false), 15000);
}

function changed() {
  if (!liveTimer) liveTimer = setTimeout(refreshLive, Math.max(0, lastRefresh + LIVE_GAP_MS - Date.now()));
}

function startLive() {
  if (live || document.hidden) return;
  live = new EventSource("/api/v1/wallet/events");
  live.addEventListener("ready", () => { $("w-live").hidden = false; });
  live.addEventListener("changed", (m) => {
    awaited = JSON.parse(m.data).hash || "";
    changed();
  });
  live.onerror = () => {
    $("w-live").hidden = true;
    if (live?.readyState === EventSource.CLOSED) live = null; // refused: the timer below tries again
  };
}

function stopLive() {
  live?.close();
  live = null;
  $("w-live").hidden = true;
}

document.addEventListener("account:changed", changed); // something was signed on this page
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return stopLive();
  startLive();
  changed();
});
window.addEventListener("pagehide", stopLive);
window.addEventListener("pageshow", (e) => { if (e.persisted) { startLive(); changed(); } });
setInterval(() => {
  if (document.hidden) return;
  if (live?.readyState !== EventSource.OPEN) changed();
  startLive();
}, 60000);

// Wiring --------------------------------------------------------------------------------
$("send-form").addEventListener("submit", review);
$("send-max").addEventListener("click", fillMax);
$("r-edit").addEventListener("click", backToForm);
$("r-confirm").addEventListener("click", confirmSend);
$("p-cancel").addEventListener("click", cancelPending);
$("p-new").addEventListener("click", () => { setStatus("send-status", ""); backToForm(); });
$("rcv-copy").addEventListener("click", copyAddress);
$("rcv-tag").addEventListener("input", () => { clearTimeout(qrTimer); qrTimer = setTimeout(loadReceiveQr, 350); });
$("h-refresh").addEventListener("click", () => loadHistory(true));
$("h-more").addEventListener("click", () => loadHistory(false));

loadReceiveQr();
Promise.allSettled([loadSummary(), loadHistory(true)]).then(startLive);
