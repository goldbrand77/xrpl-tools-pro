// My Account → Swap → Place order: an order (offer) that waits on the XRP Ledger's exchange at the user's price,
// and the list of open orders with Cancel. The server builds and checks every transaction; signing as for Swap:
// Xaman, WalletConnect, the passkey wallet, or by QR code on the device that holds the passkey. See /help/swap.
import { api, apiOk, el, sleep, loadSeedVault, passkeyErrorMessage } from "./api.js";
import { signPrepared } from "./signer.js";

const $ = (id) => document.getElementById(id);
const wallet = $("account-page").dataset.wallet;
const METHOD_LABEL = { XAMAN: "Xaman (on your phone)", WALLETCONNECT: "Your WalletConnect wallet", WEBAUTHN: "Passkey wallet on this device" };
const show = (id, on) => $(id).classList.toggle("hidden", !on);
const visible = () => !$("panel-swap").hidden && !$("order-mode").hidden && !document.hidden;

let info = null; // /swap/info: sign method, balances, availability
let vaultMeta = null;
let direction = "XRP_RLUSD";
let best = { bid: null, ask: null, pool: null };
let orderType = "market"; // market: the price follows the best price now; limit: the user's own price
let request = null; // what is being reviewed: the form's order or { cancel: sequence }
let pending = null; // { order_id } while a request waits
let listTimer = null;

function setStatus(text, kind = "") {
  $("order-status").textContent = text || "";
  $("order-status").className = `status ${kind}`;
}

function fieldErrors(errors = {}) {
  for (const node of document.querySelectorAll("#order-form .err")) node.textContent = errors[node.dataset.for] || "";
}

// Mode switch: Swap (default) | Place order ---------------------------------------------------
function setMode(mode) {
  for (const b of document.querySelectorAll("#swap-mode-switch .btn")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  $("swap-mode").hidden = mode !== "swap";
  $("order-mode").hidden = mode !== "order";
  onShown();
}

// Availability ---------------------------------------------------------------------------------
async function loadInfo() {
  const res = await api("/swap/info");
  if (!res.ok) return setOff(res.error || "Orders are not available right now.");
  info = res;
  let reason = res.enabled ? "" : (res.reason || "Orders are not available right now.").replace(/swapping/i, "trading");
  if (res.admin_reason) reason += ` (Admin: ${res.admin_reason})`;
  if (!reason && res.method === "WEBAUTHN") {
    try { vaultMeta = await (await loadSeedVault()).getVaultMeta({ walletAddress: wallet }); } catch { vaultMeta = null; }
    if (!vaultMeta?.found || !vaultMeta.vault_ready) reason = "The key of this passkey wallet is stored in the browser where you created it. Open this site in that browser to place orders.";
  }
  if (!reason && res.activated === false) reason = "Activate the wallet first: receive at least the base reserve.";
  if (!reason && res.rlusd_frozen) reason = "Your RLUSD is frozen by its issuer. Orders are not possible at the moment.";
  showHave();
  setOff(reason);
  return undefined;
}

function setOff(reason) {
  $("order-off").textContent = reason;
  show("order-off", !!reason);
  for (const id of ["order-amount", "order-max", "order-price", "order-expiry"]) $(id).disabled = !!reason;
  for (const b of document.querySelectorAll("#order-form .seg .btn")) b.disabled = !!reason;
  updateGet();
}

function showHave() {
  if (!info) return;
  $("order-have").textContent = direction === "XRP_RLUSD"
    ? `Available: ${info.xrp_available ?? "–"} XRP (0.2 XRP of it stay locked while the order is open)`
    : `You have ${info.rlusd_balance ?? "0"} RLUSD`;
}

// The form ---------------------------------------------------------------------------------------
const num = (id) => {
  const v = $(id).value.trim().replace(",", ".");
  return /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
};
const fmt = (n) => n.toLocaleString("en-US", { maximumFractionDigits: 6 });

function updateGet() {
  const amount = num("order-amount");
  const price = num("order-price");
  const ok = amount > 0 && price > 0;
  const out = ok ? (direction === "XRP_RLUSD" ? amount * price : amount / price) : 0;
  $("order-get").textContent = ok ? `${fmt(out)} ${direction === "XRP_RLUSD" ? "RLUSD" : "XRP"}` : "–";
  $("order-review-btn").disabled = !ok || !$("order-off").classList.contains("hidden");
  showPriceHelp();
}

/** The price now for this direction: the best offer on the book, else the AMM pool. { price, source } or null. */
function priceNow() {
  const b = direction === "XRP_RLUSD" ? best.bid : best.ask; // selling XRP meets the bids, buying meets the asks
  if (b) return { price: b, source: "book" };
  if (best.pool) return { price: best.pool, source: "pool" };
  return null;
}

function showPriceHelp() {
  const now = priceNow();
  const nowText = now ? `${now.price} RLUSD per XRP (${now.source === "book" ? "best offer on the book" : "AMM pool, no offer on the book"})` : "";
  let text;
  if (orderType === "market") {
    text = now ? `Price now: ${nowText}. Your order fills at once as far as the market has offers at this price.` : "No price right now: the book and the pool have nothing for this direction. Choose Limit and enter your own price.";
  } else {
    const p = num("order-price");
    const better = now && p > 0 && (direction === "XRP_RLUSD" ? p > now.price : p < now.price);
    text = `Limit order: it fills only at your price or better${better ? ", so it waits on the book until the market reaches it" : ""}.${now ? ` Price now: ${nowText}.` : ""}`;
  }
  $("order-price-help").textContent = text;
}

function setType(type, { fill = true } = {}) {
  orderType = type;
  for (const b of document.querySelectorAll("#order-type .btn")) b.setAttribute("aria-pressed", String(b.dataset.type === type));
  if (type === "market" && fill) {
    const now = priceNow();
    $("order-price").value = now ? String(now.price) : "";
  }
  updateGet();
}

async function loadBest() {
  const res = await api("/swap/market?group=0.0001"); // the finest step: the price now, exactly
  if (!res.ok) return;
  best = { bid: res.bids?.[0]?.[0] ?? null, ask: res.asks?.[0]?.[0] ?? null, pool: res.pool?.price ?? null };
  if (orderType === "market") setType("market"); // the price follows the market
  else updateGet();
}

function setDirection(dir) {
  direction = dir;
  for (const b of document.querySelectorAll("#order-dir .btn")) b.setAttribute("aria-pressed", String(b.dataset.dir === dir));
  $("order-in-name").textContent = dir === "XRP_RLUSD" ? "XRP" : "RLUSD";
  $("order-amount").value = "";
  fieldErrors();
  setStatus("");
  showHave();
  if (orderType === "market") setType("market");
  else updateGet();
}

const formRequest = () => ({ direction, amount: $("order-amount").value.trim().replace(",", "."), price: $("order-price").value.trim().replace(",", "."), expiry: $("order-expiry").value });

// Review, for a new order and for a cancel ---------------------------------------------------------
async function review(req) {
  fieldErrors();
  setStatus("Checking…");
  const res = await api("/order/check", { method: "POST", body: req });
  if (!res.ok) {
    if (res.field && !req.cancel) fieldErrors({ [res.field]: res.error });
    return setStatus(res.error || "The order could not be checked.", "bad");
  }
  setStatus("");
  request = req;
  $("or-title").textContent = res.title;
  $("or-lines").replaceChildren(...res.lines.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })]));
  $("or-method").textContent = METHOD_LABEL[info?.method] || "–";
  // A price far worse than the market: sign only after the tick (the server checks it too).
  $("or-far-text").textContent = res.price_warning || "";
  $("or-far-ok").checked = false;
  show("or-far", !!res.price_warning);
  $("or-confirm").disabled = !!res.price_warning;
  show("or-pin-box", info?.method === "WEBAUTHN" && vaultMeta?.vault_strategy === "PIN_VAULT");
  show("order-form", false);
  show("order-progress", false);
  show("order-review", true);
  return undefined;
}

function backToForm() {
  request = null;
  show("order-review", false);
  show("order-progress", false);
  show("order-form", true);
}

function resetProgress() {
  for (const id of ["op-qr", "op-open", "op-cancel", "op-new"]) show(id, false);
}

function progress() {
  show("order-review", false);
  show("order-form", false);
  show("order-progress", true);
  resetProgress();
}

async function confirm() {
  if (!request) return;
  const btn = $("or-confirm");
  btn.disabled = true;
  const req = { ...request, price_confirmed: $("or-far-ok").checked };
  try {
    if (info.method === "WEBAUTHN") await withPasskey(req);
    else await withWallet(req);
  } finally {
    btn.disabled = false;
  }
}

function startFailed(err, req) {
  backToForm();
  if (err.data?.field && !req.cancel) fieldErrors({ [err.data.field]: err.message });
  setStatus(err.message || "Could not start.", "bad");
}

async function withWallet(req) {
  setStatus("Creating the request…");
  let start;
  try {
    start = await apiOk("/order/start", { method: "POST", body: req });
  } catch (err) {
    return startFailed(err, req);
  }
  pending = { order_id: start.order_id };
  progress();
  if (start.provider === "XAMAN") {
    $("op-qr").src = start.qr;
    show("op-qr", true);
    if (start.open_url) { $("op-open").href = start.open_url; show("op-open", true); }
    show("op-cancel", true);
    setStatus("Scan the QR code with Xaman or open the request on your phone.");
  } else {
    setStatus("Confirm in your wallet app…");
  }
  return poll(start.order_id);
}

async function withPasskey(req) {
  let orderId = "";
  const post = (path, body) => apiOk(`/order/passkey/${path}`, { method: "POST", body });
  try {
    await signPrepared({
      account: wallet,
      source: "wallet_order",
      getPin: async () => {
        const pin = $("or-pin").value;
        if (!pin) throw Object.assign(new Error("PIN required"), { code: "VAULT_PIN_REQUIRED" });
        return pin;
      },
      onStatus: (t) => setStatus(t),
      start: async (credentialId) => {
        const s = await post("start", { ...req, credential_id: credentialId });
        orderId = s.order_id;
        return s;
      },
      finish: (body) => post("finish", body)
    });
  } catch (err) {
    $("or-pin").value = "";
    if (!orderId) return startFailed(err, req);
    setStatus(passkeyErrorMessage(err, "The order failed."), "bad");
  }
  $("or-pin").value = "";
  if (!orderId) return undefined;
  pending = { order_id: orderId };
  progress();
  return poll(orderId);
}

async function poll(orderId) {
  const started = Date.now();
  let first = true;
  while (pending?.order_id === orderId && Date.now() - started < 25 * 60 * 1000) {
    if (!first) await sleep(2500);
    first = false;
    if (pending?.order_id !== orderId) return;
    const res = await api(`/order/status/${orderId}`);
    if (!res.ok) {
      if (res.status === 404) return done({ status: "failed", message: "The request is no longer known. Check your open orders before retrying." });
      continue;
    }
    if (res.status === "submitted") { show("op-qr", false); show("op-open", false); show("op-cancel", false); }
    if (res.final) return done(res);
    if (res.late) { show("op-qr", false); show("op-open", false); }
    setStatus(res.message);
  }
  if (pending?.order_id === orderId) done({ status: "expired", message: "No answer from the wallet. Check your open orders before retrying." });
}

function done(res) {
  pending = null;
  request = null;
  progress();
  show("op-new", true);
  const ok = res.status === "success";
  const node = $("order-status");
  node.className = `status ${ok ? "ok" : "bad"}`;
  node.replaceChildren(res.message || (ok ? "Done." : "It failed."));
  if (res.explorer_url) node.append(" ", el("a", { href: res.explorer_url, target: "_blank", rel: "noopener noreferrer", text: "View transaction" }));
  if (ok && res.kind !== "cancel") $("order-amount").value = "";
  document.dispatchEvent(new Event("account:changed")); // balance and history load again
  loadInfo();
  refreshPane();
}

async function cancelPending() {
  if (!pending) return;
  const res = await api(`/order/withdraw/${pending.order_id}`, { method: "POST" });
  if (res.ok && res.canceled) return done({ status: "rejected", message: "Withdrawn. Nothing changed." });
  return setStatus(res.ok ? "Already opened in Xaman: decline it there to withdraw." : res.error, "bad");
}

// Open orders --------------------------------------------------------------------------------------
function orderItem(o) {
  const side = o.direction === "XRP_RLUSD" ? "Sell" : "Buy";
  const what = `${side} · ${o.give.amount} ${o.give.currency} → ${o.get.amount} ${o.get.currency}`;
  const until = o.expires_at ? `until ${new Date(o.expires_at).toLocaleString()}` : "until canceled";
  const btn = el("button", { class: "btn small", type: "button", text: "Cancel", "aria-label": `Cancel order: ${what}` });
  btn.addEventListener("click", async () => {
    if (pending) return;
    setMode("order"); // the review and signing happen in the swap card
    if (!info) await loadInfo();
    review({ cancel: o.sequence });
  });
  return el("li", {},
    el("div", {}, el("strong", { text: what }), el("div", { class: "muted small", text: `${o.price ?? "–"} RLUSD per XRP · ${until}` })),
    btn);
}

async function loadOrders() {
  const res = await api("/order/open");
  if (!res.ok) { $("order-none").textContent = res.error || "Your open orders could not be loaded."; show("order-none", true); return; }
  $("order-list").replaceChildren(...res.orders.map(orderItem));
  $("order-none").textContent = "No open orders.";
  show("order-none", res.orders.length === 0);
}

function fillItem(f) {
  const side = f.direction === "XRP_RLUSD" ? "Sold" : "Bought";
  const what = `${side} · ${f.gave.amount} ${f.gave.currency} → ${f.got.amount} ${f.got.currency}`;
  const when = f.date ? new Date(f.date).toLocaleString() : "";
  const how = f.when === "placed" ? "filled when placed" : "taken by another trader";
  const meta = el("div", { class: "muted small", text: `${f.price ?? "–"} RLUSD per XRP · ${how}${when ? ` · ${when}` : ""}` });
  const link = f.explorer_url ? el("a", { href: f.explorer_url, target: "_blank", rel: "noopener noreferrer", class: "small", text: "View" }) : null;
  return el("li", {}, el("div", {}, el("strong", { text: what }), meta), link);
}

async function loadFills() {
  const res = await api("/order/filled");
  if (!res.ok) { $("fill-none").textContent = res.error || "Your filled orders could not be loaded."; show("fill-none", true); return; }
  $("fill-list").replaceChildren(...res.fills.map(fillItem));
  $("fill-none").textContent = "No filled orders yet.";
  show("fill-none", res.fills.length === 0);
}

// The book card: Order book | Open | Filled
let pane = "book";
function setPane(next) {
  pane = next;
  for (const b of document.querySelectorAll(".book-tabs .btn")) {
    const on = b.dataset.pane === next;
    b.setAttribute("aria-selected", String(on));
    b.setAttribute("aria-pressed", String(on));
  }
  for (const p of ["book", "open", "filled"]) $(`bp-${p}`).hidden = p !== next;
  show("ob-midline", next === "book");
  show("ob-group", next === "book");
  show("order-refresh", next !== "book");
  refreshPane();
}
const refreshPane = () => (pane === "open" ? loadOrders() : pane === "filled" ? loadFills() : undefined);

// Wiring -------------------------------------------------------------------------------------------
for (const b of document.querySelectorAll("#swap-mode-switch .btn")) b.addEventListener("click", () => setMode(b.dataset.mode));
for (const b of document.querySelectorAll("#order-dir .btn")) b.addEventListener("click", () => setDirection(b.dataset.dir));
$("order-amount").addEventListener("input", updateGet);
$("order-price").addEventListener("input", () => (orderType === "market" ? setType("limit", { fill: false }) : updateGet())); // an own price is a limit order
for (const b of document.querySelectorAll("#order-type .btn")) b.addEventListener("click", () => setType(b.dataset.type));
$("order-max").addEventListener("click", () => {
  if (!info) return;
  if (direction === "RLUSD_XRP") $("order-amount").value = info.rlusd_balance || "";
  else {
    const x = Number(info.xrp_available || 0) - 0.2; // xrp_available already keeps the reserve of a new trust line
    $("order-amount").value = x > 0 ? String(Number(x.toFixed(6))) : "";
  }
  updateGet();
});
$("order-form").addEventListener("submit", (e) => { e.preventDefault(); review(formRequest()); });
$("or-edit").addEventListener("click", () => { setStatus(""); backToForm(); });
$("or-confirm").addEventListener("click", confirm);
$("or-far-ok").addEventListener("change", () => { $("or-confirm").disabled = !$("or-far-ok").checked; });
$("op-cancel").addEventListener("click", cancelPending);
$("op-new").addEventListener("click", () => { setStatus(""); backToForm(); });
$("order-refresh").addEventListener("click", refreshPane);
for (const b of document.querySelectorAll(".book-tabs .btn")) b.addEventListener("click", () => setPane(b.dataset.pane));
document.addEventListener("orders:show-open", () => setPane("open")); // from the "Open offers" link on top of the page

// The order form loads when Place order is shown; the Open and Filled tabs refresh while the Swap tab is visible.
let loaded = false;
const tabVisible = () => !$("panel-swap").hidden && !document.hidden;
function onShown() {
  clearInterval(listTimer);
  if (!tabVisible()) return;
  if (visible()) {
    if (!loaded) { loaded = true; loadInfo(); }
    loadBest();
  }
  refreshPane();
  listTimer = setInterval(() => {
    if (!tabVisible() || pending) return;
    if (visible()) loadBest();
    refreshPane();
  }, 15_000);
}
new MutationObserver(onShown).observe($("panel-swap"), { attributes: true, attributeFilter: ["hidden"] });
document.addEventListener("visibilitychange", onShown);
document.addEventListener("account:updated", () => { if (loaded && !pending) loadInfo(); });
