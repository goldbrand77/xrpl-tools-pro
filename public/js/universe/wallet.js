// AMM universe: the wallet button. Grey: connect dialog (connect.js, data-action="open-connect").
// Green: this panel with the address (short, copy), XRP balance, how the wallet is connected and Disconnect.
// Read only: the balance comes from this app (/api/v1/wallet/summary), the price from /api/v1/price.
const btn = document.querySelector("#wallet-btn.on");
const panel = document.getElementById("wallet-panel");
const $ = (id) => document.getElementById(id);
const REFRESH_MS = 30_000;
let loadedAt = 0;

const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const fmt = (v, d = 2) => (v === null || !Number.isFinite(v) ? "–" : v.toLocaleString("en-US", { maximumFractionDigits: d }));

async function getJson(url) {
  const r = await fetch(url, { headers: { Accept: "application/json" }, credentials: "same-origin" });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.ok === false) throw new Error(body.error || `answer ${r.status}`);
  return body;
}

async function load() {
  if (Date.now() - loadedAt < REFRESH_MS) return;
  loadedAt = Date.now();
  const note = $("wp-note");
  note.hidden = true;
  try {
    const [s, price] = await Promise.all([getJson("/api/v1/wallet/summary"), getJson("/api/v1/price").catch(() => null)]);
    const xrp = num(s.balance_xrp);
    $("wp-xrp").textContent = fmt(xrp, 6);
    $("wp-available").textContent = s.activated ? `${fmt(num(s.available_xrp), 6)} XRP` : "–";
    const rl = s.holdings?.rlusd;
    $("wp-rlusd").textContent = !rl ? "–" : rl.trustline ? `${fmt(num(rl.balance), 2)}${rl.frozen ? " (frozen)" : ""}` : "no trust line";
    $("wp-usd").textContent = price?.rlusd && xrp !== null && s.network === "mainnet" ? `≈ $${fmt(xrp * price.rlusd, 2)}` : "";
    $("wp-network").textContent = s.network || $("wp-network").textContent;
    if (s.explorer && s.address) {
      $("wp-explorer").href = `${s.explorer}/accounts/${encodeURIComponent(s.address)}`;
      $("wp-explorer").hidden = false;
    }
    if (!s.activated) {
      note.textContent = `This account is not activated yet: it needs at least ${s.reserve_base_xrp ?? 1} XRP sent to it.`;
      note.hidden = false;
    }
  } catch (e) {
    loadedAt = 0;
    $("wp-xrp").textContent = "–";
    note.textContent = `Balance not available right now (${e.message}).`;
    note.hidden = false;
  }
}

function set(open) {
  panel.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  if (open) load();
}

if (btn && panel) {
  btn.addEventListener("click", (e) => { e.stopPropagation(); set(panel.hidden); });
  $("wallet-close").addEventListener("click", () => { set(false); btn.focus(); });
  // My XRPL: fly to the wallet's own planet and open its card (public/js/universe/app.js).
  $("wp-my")?.addEventListener("click", () => { set(false); document.dispatchEvent(new CustomEvent("myxrpl:open")); });
  document.addEventListener("click", (e) => { if (!panel.hidden && !panel.contains(e.target)) set(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !panel.hidden) { set(false); btn.focus(); } });
  // The menu and the wallet panel never cover each other.
  document.querySelector(".uni .menu-toggle")?.addEventListener("click", () => set(false));
}

// After a trade in a pool card: the next look at the panel reads the balance again.
document.addEventListener("wallet:changed", () => { loadedAt = 0; if (panel && !panel.hidden) load(); });
