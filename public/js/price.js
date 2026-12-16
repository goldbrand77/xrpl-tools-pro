// Fills every [data-price] on the page and tells others about the price. One request a minute, only while the page is visible.
const EVERY_MS = 60_000;
const cards = [...document.querySelectorAll("[data-price]")];
const listeners = new Set();
let price = null;
let got = 0; // when it arrived, in this browser's time: its clock may differ from the server's
let asked = 0;
let timer = 0;

const part = (card, name) => card.querySelector(`[data-p="${name}"]`);
export const priceText = (n) => n.toLocaleString("en-US", { minimumFractionDigits: n < 10 ? 4 : 2, maximumFractionDigits: n < 10 ? 4 : 2 });
export const supplyText = (n) => (n >= 1e6 ? `${(n / 1e6).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M` : n.toLocaleString("en-US"));
function ageText() {
  const s = price.age_s + Math.round((Date.now() - got) / 1000);
  return s < 90 ? "Updated just now" : s < 5400 ? `Updated ${Math.round(s / 60)} minutes ago` : `Updated ${Math.round(s / 3600)} hours ago`;
}
function show() {
  for (const card of cards) {
    part(card, "rlusd").textContent = price ? priceText(price.rlusd) : "–";
    part(card, "supply").textContent = price?.supply ? supplyText(price.supply) : "–";
    part(card, "supply").title = price?.supply ? price.supply.toLocaleString("en-US") : "";
    const c = part(card, "change");
    c.hidden = typeof price?.change_24h !== "number";
    if (!c.hidden) {
      c.textContent = `${price.change_24h > 0 ? "+" : ""}${price.change_24h.toFixed(2)} % in 24 h`;
      c.className = `badge ${price.change_24h < 0 ? "bad" : price.change_24h > 0 ? "ok" : ""}`;
    }
    part(card, "age").textContent = price ? ageText() : "The price is not available at the moment.";
  }
  for (const fn of listeners) fn(price);
}
async function load() {
  clearTimeout(timer);
  if (document.hidden) return;
  if (Date.now() - asked >= EVERY_MS - 1000) {
    asked = Date.now();
    try {
      const res = await fetch("/api/v1/price", { headers: { Accept: "application/json" } });
      const json = await res.json();
      if (json.ok) { price = json; got = Date.now(); } else if (res.status !== 429) price = null;
    } catch { /* offline: the last price stays, with its age */ }
  }
  show();
  timer = setTimeout(load, EVERY_MS);
}
/** fn(price or null) now and after every update. */
export function onPrice(fn) { listeners.add(fn); if (asked) fn(price); }

if (cards.length) {
  document.addEventListener("visibilitychange", load);
  load();
}
