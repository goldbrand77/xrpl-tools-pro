// My Account → Swap: XRP <-> RLUSD. The quote comes from the server (the node's dry run) and refreshes while the card is
// open and visible. Signing: Xaman, WalletConnect or the passkey wallet, like Send. See /help/swap.
import { api, apiOk, el, sleep, loadSeedVault, passkeyErrorMessage } from "./api.js";
import { signPrepared } from "./signer.js";

const $ = (id) => document.getElementById(id);
const page = $("account-page");
const wallet = page.dataset.wallet;
const METHOD_LABEL = { XAMAN: "Xaman (on your phone)", WALLETCONNECT: "Your WalletConnect wallet", WEBAUTHN: "Passkey wallet on this device" };
const REFRESH_MS = 10_000;

let info = null;
let vaultMeta = null;
let direction = "XRP_RLUSD";
let current = null; // { id, quote, at, valid_for_sec }
let asking = 0; // number of the newest quote request
let typingTimer = null;
let refreshTimer = null;
let reviewTimer = null;
let pending = null; // { swap_id } while a request waits in the wallet

const names = () => (direction === "XRP_RLUSD" ? ["XRP", "RLUSD"] : ["RLUSD", "XRP"]);
const show = (id, on) => $(id).classList.toggle("hidden", !on);
const panelVisible = () => !$("panel-swap").hidden && !$("swap-mode").hidden && !document.hidden;
const fmtPct = (bps) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })} %`;
const showSlippage = () => { $("swap-limit-out").textContent = fmtPct(Number($("swap-limit").value)); };

function setStatus(text, kind = "") {
  $("swap-status").textContent = text || "";
  $("swap-status").className = `status ${kind}`;
}

function fieldErrors(errors = {}) {
  for (const node of document.querySelectorAll("#swap-form .err")) node.textContent = errors[node.dataset.for] || "";
}

// Availability ---------------------------------------------------------------------------
async function loadInfo() {
  const res = await api("/swap/info");
  if (!res.ok) { setOff(res.error || "Swap is not available right now."); return; }
  info = res;
  const slider = $("swap-limit");
  const s = res.slippage_bps;
  if (!slider.dataset.ready) { // first load: the site's default; later loads keep the user's choice
    Object.assign(slider, { min: s.min, max: s.max, step: s.step, value: s.default });
    slider.dataset.ready = "1";
  }
  showSlippage();
  showHave();
  let reason = res.enabled ? "" : res.reason || "Swap is not available right now.";
  if (res.admin_reason) reason += ` (Admin: ${res.admin_reason})`;
  if (!reason && res.method === "WEBAUTHN") {
    try {
      vaultMeta = await (await loadSeedVault()).getVaultMeta({ walletAddress: wallet });
    } catch {
      vaultMeta = null;
    }
    if (!vaultMeta?.found || !vaultMeta.vault_ready) reason = "The key of this passkey wallet is stored in the browser where you created it. Open this site in that browser to swap.";
  }
  if (!reason && res.activated === false) reason = "Activate the wallet first: receive at least the base reserve.";
  if (!reason && res.rlusd_frozen) reason = "Your RLUSD is frozen by its issuer. Swaps are not possible at the moment.";
  setOff(reason);
}

function setOff(reason) {
  $("swap-off").textContent = reason;
  show("swap-off", !!reason);
  for (const id of ["swap-amount", "swap-max", "swap-limit"]) $(id).disabled = !!reason;
  for (const b of document.querySelectorAll("#swap-form .seg .btn")) b.disabled = !!reason;
  if (reason) { clearQuote(); $("swap-review-btn").disabled = true; }
}

function showHave() {
  if (!info) return;
  $("swap-have").textContent = direction === "XRP_RLUSD"
    ? `Available: ${info.xrp_available ?? "–"} XRP${info.rlusd_trustline ? "" : " (0.2 XRP stay locked for your first RLUSD)"}`
    : `You have ${info.rlusd_balance ?? "0"} RLUSD`;
}

// Quote ----------------------------------------------------------------------------------
function clearQuote() {
  current = null;
  clearTimeout(refreshTimer);
  show("swap-quote", false);
  $("swap-review-btn").disabled = true;
}

function amount() {
  return $("swap-amount").value.trim().replace(",", ".");
}

function scheduleQuote(delay = 450) {
  clearTimeout(typingTimer);
  typingTimer = setTimeout(getQuote, delay);
}

async function getQuote() {
  clearTimeout(refreshTimer);
  fieldErrors();
  const value = amount();
  if (!value || Number(value) <= 0 || !info?.enabled) { clearQuote(); setStatus(""); return; }
  const mine = ++asking;
  setStatus("Getting the price…");
  const res = await api("/swap/quote", { method: "POST", body: { direction, amount: value, limit_bps: Number($("swap-limit").value), impact_confirmed: $("q-impact-ok").checked } });
  if (mine !== asking) return; // a newer request is on its way
  if (!res.ok) {
    clearQuote();
    if (res.field) fieldErrors({ [res.field]: res.error });
    setStatus(res.field ? "" : res.error || "No price right now.", res.field ? "" : "bad");
    return;
  }
  current = { id: res.quote_id, quote: res.quote, at: Date.now(), valid_for_sec: res.valid_for_sec, memo: res.memo, can_swap: res.can_swap, errors: res.errors };
  renderQuote(res);
  setStatus(res.can_swap ? "" : res.errors.filter((e) => e.code !== "IMPACT_CONFIRM").map((e) => e.message).join(" "), res.can_swap ? "" : "bad");
  if (panelVisible() && !pending && !$("swap-form").classList.contains("hidden")) refreshTimer = setTimeout(getQuote, REFRESH_MS);
}

function renderQuote(res) {
  const q = res.quote;
  $("q-get").textContent = `${q.get.expected} ${q.get.currency}`;
  $("q-min").textContent = `${q.get.minimum} ${q.get.currency}`;
  $("q-price").textContent = `1 XRP = ${q.price_rlusd_per_xrp.toLocaleString("en-US", { maximumFractionDigits: 6 })} RLUSD`;
  const impact = q.impact_bps;
  $("q-impact").textContent = impact === null ? "not known" : fmtPct(impact);
  $("q-impact").className = impact === null ? "muted" : impact > 500 ? "bad" : impact > 100 ? "warn" : "";
  $("q-fee").textContent = q.platform_fee ? `${fmtPct(q.platform_fee.bps)} = ${q.platform_fee.xrp} XRP` : "none";
  $("q-age").textContent = "";
  $("q-warnings").replaceChildren(...res.warnings.map((w) => el("li", { class: "warn", text: w.message })));
  const needsTick = res.errors.some((e) => e.code === "IMPACT_CONFIRM") || $("q-impact-ok").checked;
  show("q-impact-box", needsTick && impact > 500);
  show("swap-quote", true);
  $("swap-review-btn").disabled = !res.can_swap;
}

// Review ---------------------------------------------------------------------------------
function secondsLeft() {
  return current ? Math.max(0, Math.floor(current.valid_for_sec - (Date.now() - current.at) / 1000) - 2) : 0;
}

function review(e) {
  e.preventDefault();
  if (!current?.can_swap) return;
  clearTimeout(refreshTimer);
  const q = current.quote;
  $("sr-give").textContent = `${q.give.amount} ${q.give.currency}`;
  $("sr-min").textContent = `${q.get.minimum} ${q.get.currency}`;
  $("sr-expected").textContent = `${q.get.expected} ${q.get.currency}`;
  $("sr-fee").textContent = q.platform_fee ? `${fmtPct(q.platform_fee.bps)} = ${q.platform_fee.xrp} XRP (in the same transaction, paid only if the swap goes through)` : "none";
  $("sr-memo").textContent = current.memo || "";
  $("sr-method").textContent = METHOD_LABEL[info.method] || info.method;
  show("sr-pin-box", info.method === "WEBAUTHN" && vaultMeta?.vault_strategy === "PIN_VAULT");
  show("swap-form", false);
  show("swap-review", true);
  $("sr-confirm").focus();
  tickReview();
}

function tickReview() {
  clearTimeout(reviewTimer);
  const left = secondsLeft();
  $("sr-valid").textContent = String(left);
  if (left <= 0) {
    backToForm();
    setStatus("The price was valid for 30 seconds. Here is a new one.", "warn");
    getQuote();
    return;
  }
  reviewTimer = setTimeout(tickReview, 1000);
}

function backToForm() {
  clearTimeout(reviewTimer);
  show("swap-review", false);
  show("swap-progress", false);
  show("swap-form", true);
  $("sr-pin").value = "";
}

// Sign -----------------------------------------------------------------------------------
function resetProgress() {
  for (const id of ["sp-qr", "sp-open", "sp-cancel", "sp-new", "sp-result", "sp-fee-dt", "sp-fee"]) show(id, false);
}

async function confirm() {
  if (!current) return;
  clearTimeout(reviewTimer);
  const btn = $("sr-confirm");
  btn.disabled = true;
  const quoteId = current.id;
  const impactOk = $("q-impact-ok").checked;
  current = null; // a quote is used once
  try {
    if (info.method === "WEBAUTHN") return await withPasskey(quoteId, impactOk);
    return await withWallet(quoteId, impactOk);
  } finally {
    btn.disabled = false;
  }
}

function startFailed(err) {
  backToForm();
  if (err.data?.field) fieldErrors({ [err.data.field]: err.message });
  setStatus(err.message || "Could not start the swap.", "bad");
  scheduleQuote(0);
}

async function withWallet(quoteId, impactOk) {
  setStatus("Creating the request…");
  let start;
  try {
    start = await apiOk("/swap/start", { method: "POST", body: { quote_id: quoteId, impact_confirmed: impactOk } });
  } catch (err) {
    return startFailed(err);
  }
  pending = { swap_id: start.swap_id };
  show("swap-review", false);
  show("swap-progress", true);
  resetProgress();
  if (start.provider === "XAMAN") {
    $("sp-qr").src = start.qr;
    show("sp-qr", true);
    if (start.open_url) { $("sp-open").href = start.open_url; show("sp-open", true); }
    show("sp-cancel", true);
    setStatus("Scan the QR code with Xaman or open the request on your phone.");
  } else {
    setStatus("Confirm the swap in your wallet app…");
  }
  await poll(start.swap_id);
}

async function withPasskey(quoteId, impactOk) {
  let swapId = "";
  const post = (path, body) => apiOk(`/swap/passkey/${path}`, { method: "POST", body });
  try {
    await signPrepared({
      account: wallet,
      source: "wallet_swap",
      getPin: async () => {
        const pin = $("sr-pin").value;
        if (!pin) throw Object.assign(new Error("PIN required"), { code: "VAULT_PIN_REQUIRED" });
        return pin;
      },
      onStatus: (t) => setStatus(t),
      start: async (credentialId) => {
        const s = await post("start", { quote_id: quoteId, impact_confirmed: impactOk, credential_id: credentialId });
        swapId = s.swap_id;
        return s;
      },
      finish: (body) => post("finish", body)
    });
  } catch (err) {
    $("sr-pin").value = "";
    if (!swapId) return startFailed(err);
    // Signed, but the answer was not good: the status below says what the ledger did.
    if (err.data?.code !== "tecKILLED") setStatus(passkeyErrorMessage(err, "Swap failed."), "bad");
  }
  $("sr-pin").value = "";
  if (!swapId) return undefined;
  pending = { swap_id: swapId };
  show("swap-review", false);
  show("swap-progress", true);
  resetProgress();
  return poll(swapId);
}

async function poll(swapId) {
  const started = Date.now();
  let first = true;
  while (pending?.swap_id === swapId && Date.now() - started < 25 * 60 * 1000) {
    if (!first) await sleep(2500);
    first = false;
    if (pending?.swap_id !== swapId) return;
    const res = await api(`/swap/status/${swapId}`);
    if (!res.ok) {
      if (res.status === 404) return done({ status: "failed", message: "The swap request is no longer known. Check your history before retrying." });
      continue;
    }
    if (res.status === "submitted") { show("sp-qr", false); show("sp-open", false); show("sp-cancel", false); }
    if (res.final) return done(res);
    if (res.late) { show("sp-qr", false); show("sp-open", false); }
    setStatus(res.message);
  }
  if (pending?.swap_id === swapId) done({ status: "expired", message: "No answer from the wallet. Check your history before retrying." });
}

function done(res) {
  pending = null;
  resetProgress();
  show("swap-review", false);
  show("swap-progress", true);
  show("sp-new", true);
  const ok = res.status === "success";
  if (ok && res.gave && res.got) {
    $("sp-gave").textContent = `${res.gave.amount} ${res.gave.currency}`;
    $("sp-got").textContent = `${res.got.amount} ${res.got.currency}`;
    show("sp-result", true);
    showFee(res.fee);
  }
  const node = $("swap-status");
  node.className = `status ${ok ? "ok" : res.killed ? "warn" : "bad"}`;
  node.replaceChildren(res.message || (ok ? "Swapped." : "The swap failed."));
  if (res.explorer_url) node.append(" ", el("a", { href: res.explorer_url, target: "_blank", rel: "noopener noreferrer", text: "View transaction" }));
  if (ok) $("swap-amount").value = "";
  document.dispatchEvent(new Event("account:changed")); // balance and history load again
  loadInfo();
}

// The platform fee travels in the same transaction as the swap (all or nothing).
const FEE_TEXT = { PAID: "paid with the swap", UNCONFIRMED: "with the swap" };

function showFee(fee) {
  const on = !!fee && !!FEE_TEXT[fee.status];
  show("sp-fee-dt", on);
  show("sp-fee", on);
  if (on) $("sp-fee").textContent = `${fee.xrp} XRP (${FEE_TEXT[fee.status]})`;
}

async function cancelPending() {
  if (!pending) return;
  const res = await api(`/swap/cancel/${pending.swap_id}`, { method: "POST" });
  if (res.ok && res.canceled) done({ status: "rejected", message: "Canceled. Nothing was swapped." });
  else setStatus(res.ok ? "Already opened in Xaman: decline it there to cancel." : res.error, "bad");
}

// Wiring ---------------------------------------------------------------------------------
function setDirection(dir) {
  direction = dir;
  for (const b of document.querySelectorAll("#swap-form .seg .btn")) b.setAttribute("aria-pressed", String(b.dataset.dir === dir));
  $("swap-in-name").textContent = names()[0];
  $("swap-amount").value = "";
  $("q-impact-ok").checked = false;
  clearQuote();
  fieldErrors();
  setStatus("");
  showHave();
}

for (const b of document.querySelectorAll("#swap-form .seg .btn")) b.addEventListener("click", () => setDirection(b.dataset.dir));
$("swap-amount").addEventListener("input", () => { $("q-impact-ok").checked = false; scheduleQuote(); });
$("swap-limit").addEventListener("input", showSlippage);
$("swap-limit").addEventListener("change", () => scheduleQuote(0));
$("q-impact-ok").addEventListener("change", () => scheduleQuote(0));
$("swap-max").addEventListener("click", () => {
  if (!info) return;
  $("swap-amount").value = direction === "XRP_RLUSD" ? info.xrp_available || "" : info.rlusd_balance || "";
  scheduleQuote(0);
});
$("swap-form").addEventListener("submit", review);
$("sr-edit").addEventListener("click", () => { backToForm(); scheduleQuote(0); });
$("sr-confirm").addEventListener("click", confirm);
$("sp-cancel").addEventListener("click", cancelPending);
$("sp-new").addEventListener("click", () => { setStatus(""); backToForm(); clearQuote(); });

// Load only when the tab is opened, and refresh quotes only while it is visible.
let loaded = false;
function onShown() {
  if (!panelVisible()) { clearTimeout(refreshTimer); return; }
  if (!loaded) { loaded = true; loadInfo(); return; }
  if (current && !pending && !$("swap-form").classList.contains("hidden")) scheduleQuote(0);
}
new MutationObserver(onShown).observe($("panel-swap"), { attributes: true, attributeFilter: ["hidden"] });
new MutationObserver(onShown).observe($("swap-mode"), { attributes: true, attributeFilter: ["hidden"] }); // Swap | Place order
document.addEventListener("visibilitychange", onShown);
document.addEventListener("account:updated", () => { if (loaded && !pending) loadInfo(); });
onShown();
