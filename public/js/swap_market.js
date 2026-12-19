// Swap tab, next to the card: price chart (TradingView Lightweight Charts, candles from the module hub through this
// server) and the order book of this network. Loads when the tab is opened, refreshes only while it is visible.
import { api, el, loadScript } from "./api.js";

const $ = (id) => document.getElementById(id);
const panel = $("panel-swap");
const CHART_EVERY_MS = 60_000;
const BOOK_EVERY_MS = 6_000;

let chart = null;
let series = null;
let interval = "15m";
let chartTimer = null;
let bookTimer = null;
let started = false;

const visible = () => !panel.hidden && !document.hidden;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const fmt = (n, d) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const compact = (n) => Number(n).toLocaleString("en-US", { notation: n >= 100_000 ? "compact" : "standard", maximumFractionDigits: n >= 100_000 ? 2 : n >= 100 ? 0 : 2 });

// Chart ------------------------------------------------------------------------------------
async function makeChart() {
  if (!window.LightweightCharts) await loadScript("/vendor/lightweight-charts.standalone.production.js");
  const LC = window.LightweightCharts;
  const box = $("swap-chart");
  chart = LC.createChart(box, {
    autoSize: true,
    layout: { background: { type: "solid", color: "transparent" }, textColor: css("--muted") || "#8c9bb0", fontSize: 11, attributionLogo: false }, // its logo needs an inline <style>, which this site blocks: the credit line below names and links TradingView
    grid: { vertLines: { color: css("--line") || "#243041" }, horzLines: { color: css("--line") || "#243041" } },
    rightPriceScale: { borderColor: css("--line") || "#243041" },
    timeScale: { borderColor: css("--line") || "#243041", timeVisible: true, secondsVisible: false },
    crosshair: { mode: LC.CrosshairMode.Normal }
  });
  const up = css("--ok") || "#37c88a";
  const down = css("--bad") || "#ff6b6b";
  series = chart.addSeries(LC.CandlestickSeries, {
    upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false,
    priceFormat: { type: "price", precision: 4, minMove: 0.0001 }
  });
}

function note(id, text) {
  $(id).textContent = text || "";
  $(id).classList.toggle("hidden", !text);
}

async function loadChart(fit = false) {
  clearTimeout(chartTimer);
  if (!visible()) return;
  const res = await api(`/swap/chart?interval=${interval}`);
  if (res.ok) {
    if (!chart) await makeChart();
    const data = res.candles.map(([time, open, high, low, close]) => ({ time, open, high, low, close }));
    series.setData(data);
    if (fit) chart.timeScale().fitContent();
    note("ch-note", data.length ? "" : res.reason || "No price history yet.");
    const last = data.at(-1);
    const first = data[0];
    $("ch-last").textContent = last ? `${fmt(last.close, 4)} RLUSD` : "";
    const change = last && first ? (last.close / first.open - 1) * 100 : null;
    $("ch-change").textContent = change === null ? "" : `${change >= 0 ? "+" : ""}${fmt(change, 2)} % in view`;
    $("ch-change").className = `small ${change === null ? "" : change >= 0 ? "ok" : "bad"}`;
  } else {
    note("ch-note", res.error || "The chart is not available right now.");
  }
  chartTimer = setTimeout(() => loadChart(false), CHART_EVERY_MS);
}

function setInterval_(iv) {
  interval = iv;
  $("ob-group").addEventListener("change", () => loadBook());
for (const b of document.querySelectorAll(".chart-intervals .btn")) b.setAttribute("aria-pressed", String(b.dataset.iv === iv));
  loadChart(true);
}

// Order book -------------------------------------------------------------------------------
function rows(levels, side, maxXrp, places) {
  return levels.map(([price, xrp, rlusd]) => {
    const depth = el("i", { class: "depth" });
    depth.style.width = `${Math.max(2, Math.round((xrp / maxXrp) * 100))}%`;
    return el("div", { class: "book-row", title: `${side === "ask" ? "XRP offered" : "XRP asked for"} at ${price} RLUSD` },
      depth, el("span", { text: fmt(price, places) }), el("span", { text: compact(xrp) }), el("span", { text: compact(rlusd) }));
  });
}

async function loadBook() {
  clearTimeout(bookTimer);
  if (!visible()) return;
  const res = await api(`/swap/market?group=${encodeURIComponent($("ob-group").value)}`);
  if (res.ok) {
    const asks = res.asks || [];
    const bids = res.bids || [];
    const places = (String(res.group || "0.0001").split(".")[1] || "").length;
    $("ob-group").options[0].textContent = res.group_auto ? `Auto (${res.group_auto})` : "Auto";
    const maxXrp = Math.max(1, ...asks.map((l) => l[1]), ...bids.map((l) => l[1]));
    $("ob-asks").replaceChildren(...rows(asks, "ask", maxXrp, places)); // best price on top, like the bids next to it
    $("ob-bids").replaceChildren(...rows(bids, "bid", maxXrp, places));
    showRatio(bids, asks);
    const bestAsk = asks[0]?.[0];
    const bestBid = bids[0]?.[0];
    const mid = bestAsk && bestBid ? (bestAsk + bestBid) / 2 : bestAsk || bestBid || res.pool?.price || null;
    $("ob-mid").textContent = mid ? fmt(mid, 4) : "–";
    $("ob-spread").textContent = bestAsk && bestBid ? `spread ${fmt(((bestAsk - bestBid) / mid) * 100, 2)} %` : "";
    $("ob-pool").textContent = res.pool
      ? `AMM pool: ${compact(res.pool.xrp)} XRP / ${compact(res.pool.rlusd)} RLUSD at ${fmt(res.pool.price, 4)}${res.pool.fee_pct !== null ? `, pool fee ${fmt(res.pool.fee_pct, 2)} %` : ""}. Swaps use the pool and the book, whichever is better.`
      : "";
    note("ob-note", !asks.length && !bids.length && !res.pool ? `No offers for RLUSD on ${res.network} right now.` : res.network !== "mainnet" ? `Order book of ${res.network}. The chart shows the mainnet price.` : "");
  } else {
    note("ob-note", res.error || "The order book is not available right now.");
  }
  bookTimer = setTimeout(loadBook, BOOK_EVERY_MS);
}

// Bids against asks: the share of the XRP in the levels shown.
function showRatio(bids, asks) {
  const b = bids.reduce((t, l) => t + l[1], 0);
  const a = asks.reduce((t, l) => t + l[1], 0);
  const on = b + a > 0;
  $("ob-ratio").classList.toggle("hidden", !on);
  if (!on) return;
  const bp = Math.round((b / (a + b)) * 100);
  $("ob-ratio-bids").textContent = `Bids ${bp}%`;
  $("ob-ratio-asks").textContent = `${100 - bp}% Asks`;
  $("ob-ratio-fill").style.width = `${bp}%`;
  $("ob-ratio-bar").setAttribute("aria-label", `Bids ${bp} %, asks ${100 - bp} %`);
}

// Wiring -----------------------------------------------------------------------------------
function onShown() {
  if (!visible()) { clearTimeout(chartTimer); clearTimeout(bookTimer); return; }
  loadChart(!started);
  loadBook();
  started = true;
}

$("ob-group").addEventListener("change", () => loadBook());
for (const b of document.querySelectorAll(".chart-intervals .btn")) b.addEventListener("click", () => setInterval_(b.dataset.iv));
new MutationObserver(onShown).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
document.addEventListener("visibilitychange", onShown);
onShown();
