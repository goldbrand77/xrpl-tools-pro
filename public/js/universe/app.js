// AMM universe: the home page of XRPL TOOLS (read only). All data comes from this app (/api/amm), which asks the
// module hub; the hub reads the XRP Ledger and its analytics.
// Universe: XRP is the sun, every XRP/token pool a planet (size = XRP in the pool); token/token pools sit between
// the two tokens' XRP pools. Fee voters link pools. Pool view: the pool, its LP holders and the pools they also hold
// (strongest connections first). Account view: LP positions, holdings, issued tokens, counterparties.
// Every pool and account opens its own view; Back walks the path. Left: the short memory of the ledger.
/* global ForceGraph3D */
import { tradePanel, stopTrading } from "./trade.js";
import { featureCta } from "./feature.js";
const HUB = "/api/amm";
const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const iconFile = (f) => `${HUB}/icons/${encodeURIComponent(f)}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const isAddress = (s) => /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(s);
const pairName = (p) => (p.iou ? `${p.code}/${p.code2}` : `XRP/${p.code}`);

// --- number formats -------------------------------------------------------------------------------------------
const fmt = (n, d = 0) => (n === null || n === undefined || Number.isNaN(Number(n)) ? "–" : Number(n).toLocaleString("en-US", { maximumFractionDigits: d }));
const big = (n, unit = "") => {
  if (n === null || n === undefined) return "–";
  const a = Math.abs(n), u = unit ? ` ${unit}` : "";
  if (a >= 1e9) return `${fmt(n / 1e9, 2)} B${u}`;
  if (a >= 1e6) return `${fmt(n / 1e6, 2)} M${u}`;
  if (a >= 1e4) return `${fmt(n / 1e3, 1)} k${u}`;
  return `${fmt(n, a < 10 ? 2 : 0)}${u}`;
};
const usd = (n) => (n === null || n === undefined ? "–" : `$${big(n)}`);
const price = (n) => (n === null || n === undefined ? "–" : n >= 1 ? fmt(n, 4) : n >= 0.0001 ? fmt(n, 8) : Number(n).toPrecision(4));
const pct = (f, d = 1) => (f === null || f === undefined ? "–" : `${fmt(f * 100, f < 0.001 && f > 0 ? 3 : d)} %`);
const signed = (v, d = 2) => (v === null || v === undefined ? "–" : `${v > 0 ? "+" : ""}${fmt(v, d)} %`);
const cls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
const ago = (iso) => {
  if (!iso) return "–";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 90) return `${Math.max(1, Math.round(s))} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};

// --- small DOM builder (text only, never HTML from data) -----------------------------------------------------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const svgNS = "http://www.w3.org/2000/svg";
function svg(tag, attrs, ...kids) { const el = document.createElementNS(svgNS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids); return el; }
const XRP_MARK = "M40 0H100L165 65A50 50 0 0 0 235 65L300 0H360L262 98A88 88 0 0 1 138 98Z M40 360H100L165 295A50 50 0 0 1 235 295L300 360H360L262 262A88 88 0 0 0 138 262Z";
const LOCK = "M7 10V7a5 5 0 0 1 10 0v3h1.5A1.5 1.5 0 0 1 20 11.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 20.5v-9A1.5 1.5 0 0 1 5.5 10H7Zm2.5 0h5V7a2.5 2.5 0 0 0-5 0v3Z";
// Risk shield (hub: issuer settings from the ledger, LP structure from the hub's analytics). rk 0 low, 1 medium, 2 high.
const RISK = [{ name: "low", color: "#34d399", chip: "ok" }, { name: "medium", color: "#fbbf24", chip: "mid" }, { name: "high", color: "#f87171", chip: "bad" }];
// Stablecoins and bridged assets (the hub's token category): run by their issuer on purpose, marked as such instead of a risk colour.
const KIND = {
  stable: { name: "Stablecoin", plural: "Stablecoins", color: "#38bdf8", glyph: "$" },
  bridged: { name: "Bridged asset", plural: "Bridged assets", color: "#818cf8", glyph: "⇄" },
  currency: { name: "Gateway currency", plural: "Gateway currencies", color: "#22d3ee", glyph: "¤" }
};
const MANAGED_TEXT = {
  issuer_keys: "The issuer holds its keys and runs the token, as expected for this kind of asset.",
  clawback: "The issuer can claw back tokens (used for compliance, for example).",
  freeze: "The issuer can freeze trust lines."
};
const RISK_TEXT = {
  reported: "Reported as a scam in the xrpl.to token database. Xaman refuses to sign for tokens on its scam list.",
  lookalike: "Uses the code of a listed stablecoin, but comes from a different issuer than the listed one.",
  frozen: "The issuer has frozen all trust lines of this token (global freeze).",
  clawback: "The issuer can claw back tokens from holders.",
  issuer_keys: "The issuer still holds its keys: it can change its settings and issue more tokens.",
  freeze: "The issuer can freeze trust lines.",
  lp_pull_high: "The 5 largest LP holders could withdraw most of the liquidity: 80 % or more of the LP tokens are with them and not locked.",
  lp_pull: "The 5 largest LP holders could withdraw half or more of the liquidity.",
  issuer_lp: "The issuer holds half or more of the LP tokens.",
  blackholed: "The issuer is blackholed: its keys are given up, so its settings and supply can't change.",
  no_freeze: "The issuer has given up the right to freeze.",
  lp_locked: "Half or more of the LP tokens are locked (held by blackholed accounts)."
};
const SHIELD = "M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3Z";
function shieldIcon(level, size, kind) {
  if (kind && KIND[kind]) {
    const k = KIND[kind];
    return svg("svg", { viewBox: "0 0 24 24", width: size, height: size, class: "shield", "aria-label": k.name },
      svg("path", { d: SHIELD, fill: k.color, stroke: "#05070d", "stroke-width": "1.5" }),
      svg("text", { x: "12", y: "16", "text-anchor": "middle", "font-size": kind === "stable" ? "11" : "10", "font-weight": "800", fill: "#05070d" }, k.glyph));
  }
  const r = RISK[level];
  return svg("svg", { viewBox: "0 0 24 24", width: size, height: size, class: "shield", "aria-label": `${r.name} risk` },
    svg("path", { d: SHIELD, fill: r.color, stroke: "#05070d", "stroke-width": "1.5" }),
    level === 0 ? svg("path", { d: "m8.5 12 2.5 2.5 4.5-5", fill: "none", stroke: "#05070d", "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round" })
      : svg("path", { d: level === 2 ? "M12 7v6M12 16.2v.3" : "M8.5 12h7", fill: "none", stroke: "#05070d", "stroke-width": "2.4", "stroke-linecap": "round" }));
}

/**
 * The AMM vs order book gap in words. pct: gap in percent outside the book's spread (+: the pool is cheaper,
 * the book's best bid is above the pool price; −: the book's best ask is below it). fee: the pool's trading fee in %.
 */
function gapWords(pct, fee) {
  const g = Math.abs(pct), f = Number(fee) || 0, net = g - f;
  return {
    lead: pct > 0 ? `Pool ${fmt(g, 2)} % cheaper than the order book` : `Order book ${fmt(g, 2)} % cheaper than the pool`,
    how: pct > 0 ? "buy in the pool, sell on the book" : "buy on the book, sell into the pool",
    after: net > 0 ? `${fmt(net, 2)} % left after the pool's ${fmt(f, 3)} % trading fee` : `nothing left after the pool's ${fmt(f, 3)} % trading fee`,
    net
  };
}

/** Icon(s) of a pool: one for XRP pools, both tokens overlapped for token/token pools. */
function pairIcons(p, size = 20) {
  const ph = () => h("span", { class: "ph", style: `width:${size}px;height:${size}px` });
  const one = (f) => (f ? h("img", { src: iconFile(f), alt: "", loading: "lazy", style: `width:${size}px;height:${size}px`, onerror: (e) => e.target.replaceWith(ph()) }) : ph());
  if (!p) return h("span", { class: "pair" }, one(null));
  return p.iou ? h("span", { class: "pair two" }, one(p.icon), one(p.icon2)) : h("span", { class: "pair" }, one(p.icon));
}

// --- state ----------------------------------------------------------------------------------------------------
let pools = [], iouPools = [];      // universe pools (from the hub, by min. liquidity)
const known = new Map();            // every pool seen, by pool account
const byToken = new Map();          // issuer:currency → XRP pool
let universe = null, view = null;   // view: { mode, pools, nodeOf, linkOf, key, sun, adj }
const history = [];                 // path of views: { type: "pool" | "account", id }
let replayOn = false;
// My XRPL (phase 4): the connected wallet as its own planet; its pools wear a gold ring.
const WALLET = $("uni").dataset.wallet || "", NETWORK = $("uni").dataset.network || "mainnet";
let mine = null, mineError = null, onlyMine = false; // mine: { a (the hub's account view), ids (its pools), usd (USD per XRP) }
const isMine = (p) => !!mine && !!p && mine.ids.has(p.id);
// Pools of xrpl.army itself (hub setting): a ring and a label so they are easy to find; size, score and risk as for any pool.
const FEATURED_TEXT = "Featured: this is the pool of xrpl.army, the team behind XRPL TOOLS. It gets a ring and its name so it is easy to find; its size, score and risk shield are worked out exactly like every other pool's.";
const dayText = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "");
/** The featured note of a pool: xrpl.army's own (ft 1) or a paid feature (ft 2, fu: until). */
const featuredText = (p) => (p.ft === 2
  ? `Featured, paid${p.fl > 1 ? `, level ${p.fl} (bought ${p.fl} times in a row)` : ""}: someone paid xrpl.army to feature this pool${p.fu ? ` until ${dayText(p.fu)}` : ""}. Promotion, not a recommendation: its size, score and risk shield are worked out exactly like every other pool's.`
  : FEATURED_TEXT);
/** The mark of a featured pool: a crown from level 2 of a paid feature, else the star. */
const featMark = (p) => (p.ft === 2 && p.fl > 1 ? "♛" : "★");
const featChip = (p) => (p.ft === 2 ? (p.fl > 1 ? `♛ featured · level ${p.fl}` : "★ featured · paid") : "★ featured");
let showLp = true, colorBy = "size", minLog = 0, maxLog = 1, fitted = false, seq = 0;
// A link that opens a view directly: /?pool=<AMM account>&view=pool (or /?account=<address>). Taken once, after the first load.
let link = readLink(), drawn = false; // drawn: the whole universe has been on the map
if (!link && window.history.state) window.history.replaceState(null, ""); // a reload starts on the main universe
let picked = null, pickFly = false; // a pool picked by a link (/?pool=…): ringed on the main universe while its card is open
const norm = (xrp) => Math.max(0, Math.min(1, (Math.log10(Math.max(xrp, 1)) - minLog) / (maxLog - minLog || 1)));
const healthColor = (s) => (s === undefined || s === null ? "#475569" : `hsl(${Math.round(1.2 * s)}, 75%, 52%)`);
const poolColor = (p) => (colorBy === "health" ? healthColor(p.h) : colorBy === "score" ? healthColor(p.sc) : colorBy === "risk" ? (p.rt && KIND[p.rt] ? KIND[p.rt].color : p.rk === undefined ? "#475569" : RISK[p.rk].color) : p.iou ? `hsl(${300 - 40 * norm(p.xrp)}, 70%, 62%)` : `hsl(${190 - 150 * norm(p.xrp)}, 85%, ${55 + 10 * norm(p.xrp)}%)`);
const poolSize = (p) => 0.4 + 18 * norm(p.xrp) ** 2.2;
function remember(list) {
  for (const p of list) {
    const q = Object.assign(known.get(p.id) || {}, p);
    known.set(p.id, q);
    if (!q.iou) byToken.set(`${q.issuer}:${q.cur}`, q);
  }
}
const poolOf = (id) => known.get(id) || null;

// --- graph ----------------------------------------------------------------------------------------------------
const REL = 3;
function valOf(n) {
  switch (n.kind) {
    case "sun": return view?.mode === "universe" ? 600 : 60;
    case "voter": return 0.25 + n.count * 0.06;
    case "acct": return 0.6 + 40 * Math.min(1, n.share || 0.01);
    case "peer": return 0.5 + Math.min(4, n.n * 0.4);
    case "me": return 10;
    case "mine": return 14;
    case "center": return Math.max(6, poolSize(n.pool));
    default: return poolSize(replayOn && n.rx !== undefined ? { xrp: n.rx } : n.pool);
  }
}
const nodeColor = (n) => (n.pool?.isNew ? "#fde68a" : n.kind === "sun" ? "#0b1026" : n.kind === "voter" ? "#a78bfa" : n.kind === "me" || n.kind === "mine" ? "#f472b6" : n.kind === "peer" ? "#2dd4bf"
  : n.kind === "acct" ? (n.locked ? "#fbbf24" : "#a78bfa") : poolColor(n.pool));
const LINK_COLORS = { cluster: "#fb923c", vote: "#7c6fd6", lp: "#8b7cf6", own: "#38bdf8", issue: "#fbbf24", pair: "#e879f9", tx: "#2dd4bf" };

// The 3D library (1.6 MB) loads after the page: menus, cookie notice and text never wait for it (SEO-106).
await new Promise((ok, fail) => {
  if (window.ForceGraph3D) return ok();
  const s = document.createElement("script");
  s.src = $("uni").dataset.graphLib;
  s.onload = ok;
  s.onerror = () => fail(new Error("the 3D map could not be loaded"));
  document.head.append(s);
});
const graph = new ForceGraph3D($("graph"), { controlType: "orbit" })
  .backgroundColor("#05070d")
  .showNavInfo(false)
  .nodeRelSize(REL)
  .nodeResolution(12)
  .nodeOpacity(0.95)
  .nodeVal(valOf)
  .nodeColor(nodeColor)
  .nodeLabel((n) => (n.kind === "sun" ? "XRP · the centre of every pool"
    : n.kind === "mine" ? `<b>My XRPL</b> · ${short(n.account)}<br>${mine ? `${mine.a.positions.length} LP positions · ${mine.a.holdings_count} tokens` : ""}<br>click to open`
    : n.kind === "voter" ? `Fee voter ${short(n.account)}<br>voted on ${n.count} pools · click for the account`
    : n.kind === "acct" ? `${n.locked ? "🔒 Locked LP (blackholed) " : "LP holder "}${short(n.account)}<br>${pct(n.share, 2)} of this pool${n.others ? `<br>in ${n.others} other pools here` : ""}${n.cluster ? `<br>likely the same owner as ${n.cluster.accounts.length - 1} other holder${n.cluster.accounts.length > 2 ? "s" : ""} (${n.cluster.why.map((w) => CLUSTER_WHY[w]).join(", ")})` : ""}<br>click for the account`
    : n.kind === "peer" ? `Counterparty ${short(n.account)}<br>${n.n} recent transactions · click for the account`
    : n.kind === "me" ? `Account ${short(n.account)}`
    : `<b>${esc(pairName(n.pool))}</b>${n.pool.name ? ` · ${esc(n.pool.name)}` : ""}<br>${n.pool.iou ? `TVL ${big(n.pool.xrp * 2, "XRP")}` : big(n.pool.xrp, "XRP")}${n.pool.sc !== undefined ? ` · score ${fmt(n.pool.sc)}` : ""}${n.pool.h !== undefined ? ` · health ${fmt(n.pool.h)}` : ""}${n.pool.gap !== undefined ? (() => { const w = gapWords(n.pool.gap, n.pool.fee); return `<br>${w.lead}<br>(${w.how}); ${w.after}`; })() : ""}${n.pool.rk !== undefined ? `<br>${n.pool.rt && KIND[n.pool.rt] ? `${KIND[n.pool.rt].name} · ` : ""}${RISK[n.pool.rk].name} risk${n.pool.rf ? `: ${n.pool.rf.length} point${n.pool.rf.length > 1 ? "s" : ""}` : ""}` : ""}`))
  .nodeVisibility((n) => (n.kind !== "voter" || (showLp && !replayOn && !onlyMine)) && !(replayOn && n.kind === "pool" && n.rx === 0) && !(onlyMine && view?.mode === "universe" && n.kind === "pool" && !isMine(n.pool)))
  .linkVisibility((l) => (l.kind !== "vote" || (showLp && !replayOn && !onlyMine)) && !(replayOn && l.kind === "liq" && (typeof l.target === "object" ? l.target.rx : 1) === 0)
    && !(onlyMine && view?.mode === "universe" && (l.kind === "liq" ? !isMine(l.pool) : l.kind === "pair" && !(typeof l.source === "object" && isMine(l.source.pool)))))
  .linkColor((l) => (l.kind === "liq" ? (view?.mode === "universe" ? poolColor(l.pool) : "#334155") : LINK_COLORS[l.kind] || "#7c6fd6"))
  .linkOpacity(0.24)
  .linkWidth((l) => (l.kind === "cluster" ? 1.4 : l.kind === "lp" ? 0.25 + 3 * Math.sqrt(l.share || 0) : l.kind === "own" || l.kind === "issue" || l.kind === "pair" ? 0.3 : l.kind === "tx" ? 0.2 + Math.min(1.5, l.n * 0.15) : 0))
  .linkDirectionalParticleSpeed((l) => l._ps || 0.03)
  .linkDirectionalParticleResolution(6)
  .linkDirectionalParticleWidth((l) => l._pw || 2)
  .linkDirectionalParticleColor((l) => l._pc || "#ffffff")
  .warmupTicks(reduceMotion ? 300 : 40)
  .cooldownTime(reduceMotion ? 0 : 9000)
  .onNodeClick((n) => {
    if (n.kind === "pool" || n.kind === "center") go({ type: "pool", id: n.pool.id });
    else if (n.kind === "acct" || n.kind === "voter" || n.kind === "peer") go({ type: "account", id: n.account });
    else if (n.kind === "me") showAccountCard(n.account, n.data);
    else if (n.kind === "mine") showMyCard();
  })
  .onNodeDrag(dragFollow)
  .onNodeDragEnd(dragEnd)
  .onNodeRightClick(unpin)
  .onBackgroundClick(() => { if (view?.mode === "universe") $("card").hidden = true; })
  .onEngineStop(() => {
    if (pickFly && picked && view?.mode === "universe") { pickFly = false; flyTo(universe.nodeOf.get(picked), 1200); } // once more, now the layout has settled
    else if (!fitted) { fitted = true; graph.zoomToFit(1200, 40); }
  });
graph.d3Force("charge").strength(-22);
graph.d3Force("center", null); // the fixed sun / centre node anchor the picture; a centring force would push free nodes away
graph.cameraPosition({ x: 0, y: 0, z: 900 });
// The graph's tooltip lives inside #graph, which is its own stacking layer below the planet labels (#tags), so the
// labels covered it. Move it into a full-screen layer above the labels; it is placed from mouse coordinates relative
// to #graph, which also covers the whole screen, so the position stays the same.
{
  const tips = document.createElement("div");
  tips.id = "tips";
  tips.setAttribute("aria-hidden", "true");
  $("tags").after(tips);
  for (const el of $("graph").querySelectorAll(".float-tooltip-kap")) tips.append(el);
}
addEventListener("resize", () => graph.width(innerWidth).height(innerHeight));
const inFocus = () => view && view.mode !== "universe";
graph.d3Force("link")
  .distance((l) => (l.kind === "liq" ? (inFocus() ? 170 + 120 * (1 - norm(l.pool.xrp)) : 60 + 340 * (1 - norm(l.pool.xrp)))
    : l.kind === "cluster" ? 45 : l.kind === "lp" ? 70 - 30 * Math.min(1, (l.share || 0) * 4) : l.kind === "own" || l.kind === "issue" || l.kind === "tx" ? 110 : l.kind === "pair" ? 50 : 30))
  .strength((l) => (l.kind === "cluster" ? 0.3 : l.kind === "liq" ? (inFocus() ? 0.03 : 0.6) : l.kind === "lp" ? 0.5 : l.kind === "pair" ? 0.4 : l.kind === "own" || l.kind === "issue" || l.kind === "tx" ? 0.25 : 0.08));

// --- dragging: the dragged node takes its connections along, and they stay where they are dropped -------------
// Direct neighbours follow fully, their neighbours (pools behind a holder or voter) by half: pulling one pool out
// of the crowd brings its own little cluster with it. Right-click releases the node and the ones it brought.
const MAX_FOLLOW = 60;
function followersOf(n) {
  if (!view) return [];
  view.adj ||= adjacency(graph.graphData().links); // built on the first drag: links hold node objects by then
  const adj = view.adj;
  const out = new Map();
  for (const a of adj.get(n) || []) if (!a.fixedForever) out.set(a, 1);
  for (const a of [...out.keys()]) for (const b of adj.get(a) || []) if (b !== n && !b.fixedForever && !out.has(b)) out.set(b, 0.5);
  return [...out].slice(0, MAX_FOLLOW);
}
// Only on the main universe: inside one pool's or one account's universe a planet is dragged on its own
// (it still stays where it is dropped), which keeps the focused picture calm.
function dragFollow(n, d) {
  if (!d || inFocus()) return;
  n._followers ||= followersOf(n);
  for (const [m, k] of n._followers) {
    m.fx = (m.fx ?? m.x) + d.x * k; m.fy = (m.fy ?? m.y) + d.y * k; m.fz = (m.fz ?? m.z) + d.z * k;
  }
}
function dragEnd(n) {
  n.fx = n.x; n.fy = n.y; n.fz = n.z; n.pinned = true;
  n.group = (n.group || []).concat((n._followers || []).map(([m]) => m));
  for (const m of n.group) m.pinned = true;
  n._followers = null;
}
function unpin(n) {
  if (!n.pinned) return;
  for (const m of [n, ...(n.group || [])]) { if (m.fixedForever) continue; m.fx = m.fy = m.fz = undefined; m.pinned = false; }
  n.group = [];
  graph.d3ReheatSimulation();
}
function adjacency(links) {
  const adj = new Map();
  const add = (a, b) => (adj.get(a) || adj.set(a, new Set()).get(a)).add(b);
  for (const l of links) {
    if (l.kind === "liq") continue; // everything links to XRP: no followers through the sun
    const s = typeof l.source === "object" ? l.source : null, t = typeof l.target === "object" ? l.target : null;
    if (s && t) { add(s, t); add(t, s); }
  }
  return adj;
}

// --- universe -------------------------------------------------------------------------------------------------
async function loadUniverse(minXrp) {
  const r = await fetch(`${HUB}/pools?min_xrp=${minXrp}`);
  if (r.status === 404) throw new Error("the hub at the address in the settings has no AMM data");
  if (!r.ok) throw new Error(`hub answered ${r.status}`);
  const data = await r.json();
  remember(data.pools); remember(data.iou || []);
  pools = data.pools.map((p) => known.get(p.id));
  iouPools = (data.iou || []).map((p) => known.get(p.id));
  const logs = pools.map((p) => Math.log10(Math.max(p.xrp, 1)));
  minLog = Math.min(...logs); maxLog = Math.max(...logs);
  $("st-src").textContent = `${fmt(data.count)} XRP pools of ${fmt(data.total)} and ${fmt(iouPools.length)} token/token pools of ${fmt(data.iou_total || 0)} (as of ${new Date(data.at).toLocaleTimeString()})`;
  const sun = { id: "XRP", kind: "sun", fx: 0, fy: 0, fz: 0, fixedForever: true };
  const nodes = [sun], links = [];
  const nodeOf = new Map(), linkOf = new Map();
  for (const p of pools) {
    const node = { id: p.id, kind: "pool", pool: p };
    nodes.push(node); nodeOf.set(p.id, node);
    const link = { source: "XRP", target: p.id, kind: "liq", pool: p };
    links.push(link); linkOf.set(p.id, link);
  }
  // Token/token pools hang between the XRP pools of their two tokens.
  for (const p of iouPools) {
    const a = byToken.get(`${p.issuer}:${p.cur}`), b = byToken.get(`${p.issuer2}:${p.cur2}`);
    const ends = [a, b].filter((x) => x && nodeOf.has(x.id));
    if (!ends.length) continue;
    const node = { id: p.id, kind: "pool", pool: p };
    nodes.push(node); nodeOf.set(p.id, node);
    for (const e of ends) links.push({ source: p.id, target: e.id, kind: "pair" });
  }
  const voterPools = new Map();
  for (const p of pools) for (const v of p.voters || []) (voterPools.get(v) || voterPools.set(v, []).get(v)).push(p);
  for (const [account, list] of voterPools) {
    if (list.length < 2) continue;
    nodes.push({ id: `v:${account}`, kind: "voter", account, count: list.length });
    for (const p of list) links.push({ source: `v:${account}`, target: p.id, kind: "vote" });
  }
  universe = { nodes, links, nodeOf, linkOf, sun, pools: [...nodeOf.values()].map((n) => n.pool) };
  placeMine();
  if (link) openLink(); else showUniverse(false);
}
function setView(v, data) {
  view = v;
  document.body.classList.toggle("focus", v.mode !== "universe");
  clearTags();
  graph.graphData(data);
  stats();
}
function showUniverse(fly) {
  history.length = 0;
  syncAddress(true);
  if (!drawn) { drawn = true; fitted = false; } // first time on the map: fit it once the layout has settled
  setView({ mode: "universe", pools: universe.pools, nodeOf: universe.nodeOf, linkOf: universe.linkOf, sun: universe.sun }, { nodes: universe.nodes, links: universe.links });
  $("focus-bar").hidden = true;
  $("card").hidden = true;
  if (fly) graph.zoomToFit(1200, 40);
}

// --- navigation -----------------------------------------------------------------------------------------------
function go(step, { push = true } = {}) {
  const top = history[history.length - 1];
  if (replayOn) tmLive(); // a pool or account view always shows the present
  if (push && !(top && top.type === step.type && top.id === step.id)) { history.push(step); syncAddress(true); }
  if (step.type === "route") return openRoute(step);
  if (step.type === "pool" && !poolOf(step.id)) return openUnknownPool(step.id);
  return step.type === "pool" ? openPool(poolOf(step.id)) : openAccount(step.id);
}
// A pool below the size filter (from the memory or a trade row): ask the hub for it first.
async function openUnknownPool(id) {
  try { const d = await getJson(`${HUB}/pools/${encodeURIComponent(id)}`); remember([d.pool]); return openPool(poolOf(id)); } catch { return openAccount(id); }
}
function back() {
  seq++;
  if (window.history.state?.n > 0) return window.history.back(); // the browser's way back is the same path (popstate below)
  history.pop();
  const prev = history[history.length - 1];
  if (prev) { syncAddress(false); go(prev, { push: false }); } else showUniverse(true);
}

// --- address bar: every pool and account view has its own address, and the browser's back button follows ----------
const addressOf = (step) => (step?.type === "pool" ? `/?pool=${step.id}&view=pool` : step?.type === "account" ? `/?account=${step.id}` : "/");
/** The view a link asks for: { step, tab } opens that view, { pick, tab } rings the pool on the main universe. */
function readLink() {
  const q = new URLSearchParams(location.search), addr = (k) => (/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(q.get(k) || "") ? q.get(k) : null);
  const pool = addr("pool"), account = addr("account"), tab = ["swap", "order", "liquidity"].includes(q.get("tab")) ? q.get("tab") : null;
  if (pool) return q.get("view") === "pool" ? { step: { type: "pool", id: pool }, tab } : { pick: pool, tab };
  return account ? { step: { type: "account", id: account }, tab: null } : null;
}
/** Opens the link once. A direct view never draws the whole universe first: the map stays empty until the view is ready. */
function openLink() {
  const l = link; link = null;
  if (l.pick && universe.nodeOf.has(l.pick)) { showUniverse(false); return pickPool(poolOf(l.pick), l.tab); }
  const step = l.step || { type: "pool", id: l.pick }; // a pool below the size filter is no planet here: its own view
  view = { mode: "link", pools: [], nodeOf: new Map(), linkOf: new Map(), sun: null };
  document.body.classList.add("focus");
  fitted = true; // the view sets its own camera
  wantTab = l.tab;
  history.push(step);
  window.history.replaceState({ steps: [step], n: 0 }, ""); // keeps the address the visitor came with
  syncAddress(false); // shows "Copy link"
  go(step, { push: false });
}
/** Writes the current view into the address bar: a new entry (push) or in place of the current one. */
function syncAddress(push) {
  const now = window.history.state, steps = history.map((s) => ({ type: s.type, id: s.id })), top = steps[steps.length - 1];
  const share = $("copy-link");
  if (share) share.hidden = !top || top.type === "route";
  if (JSON.stringify(now?.steps || []) === JSON.stringify(steps)) return;
  const n = now?.n || 0;
  if (push) window.history.pushState({ steps, n: n + 1 }, "", addressOf(top)); else window.history.replaceState({ steps, n }, "", addressOf(top));
}
addEventListener("popstate", (e) => {
  if (!universe || (!e.state && location.hash)) return; // a jump inside the page
  seq++;
  const steps = e.state?.steps || [];
  if (!steps.length) return showUniverse(true);
  history.length = 0; history.push(...steps);
  syncAddress(false);
  go(steps[steps.length - 1], { push: false });
});
$("copy-link").addEventListener("click", async () => {
  const b = $("copy-link"), t = b.querySelector(".t"), url = location.origin + addressOf(history[history.length - 1]);
  let done = true;
  try { await navigator.clipboard.writeText(url); } catch { done = false; }
  if (!done) { window.prompt("Copy this link:", url); return; } // the browser refused the clipboard
  t.textContent = " Copied ✓";
  setTimeout(() => { t.textContent = " Copy link"; }, 1500);
});
$("back").addEventListener("click", back);
$("home").addEventListener("click", () => { seq++; showUniverse(true); });
$("card-close").addEventListener("click", () => { $("card").hidden = true; });
addEventListener("keydown", (e) => { if (e.key === "Escape" && inFocus()) back(); });
function focusBar(title, note) {
  $("focus-bar").hidden = false;
  $("focus-title").textContent = title;
  $("focus-note").textContent = note;
}
async function getJson(url) {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.error || `hub answered ${r.status}`);
  return j;
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function flyTo(node, ms = 900) {
  if (!node || node.x === undefined) return false;
  const d = 90 + 30 * norm(node.pool?.xrp || 1000), r = Math.hypot(node.x, node.y, node.z) || 1, k = 1 + d / r;
  graph.cameraPosition({ x: node.x * k, y: node.y * k, z: node.z * k }, node, reduceMotion ? 0 : ms);
  return true;
}
// A focus graph: centre node fixed in the middle, XRP below, every pool linked to XRP for live sparks.
function focusGraph(center, extraNodes, extraLinks) {
  const sun = { id: "XRP", kind: "sun", fx: 0, fy: -340, fz: 0, fixedForever: true };
  center.fixedForever = true;
  const nodes = [center, sun, ...extraNodes];
  const nodeOf = new Map(), linkOf = new Map(), links = [...extraLinks];
  for (const n of nodes) if (n.pool) nodeOf.set(n.pool.id, n);
  for (const [id, n] of nodeOf) { const l = { source: "XRP", target: n.id, kind: "liq", pool: n.pool }; links.push(l); linkOf.set(id, l); }
  return { nodes, links, nodeOf, linkOf, sun, pools: [...nodeOf.values()].map((n) => n.pool) };
}

// --- route view (Sprint 13): any token for any other token, the XRP Ledger finds the route -----------------------
function openRoute(step) {
  const [a, b] = String(step.id).split(">").map(poolOf);
  if (!a || !b) return showUniverse(true);
  seq++;
  const both = view.nodeOf.get(a.id) && view.nodeOf.get(b.id);
  if (both) graph.zoomToFit(900, 60, (n) => n.pool?.id === a.id || n.pool?.id === b.id || n.kind === "sun");
  focusBar(`${a.code} → ${b.code}`, "route swap · no pool holds both tokens");
  // The swap view's token/token mode, without a pool: give a, get b.
  const rp = { route: true, iou: true, id: step.id, code: a.code, code2: b.code, cur: a.cur, issuer: a.issuer, cur2: b.cur, issuer2: b.issuer, icon: a.icon, icon2: b.icon };
  // Risk: the bought token's notice; Xaman refuses both ways when either token is reported as a scam.
  const ra = tradeRisk(a), rb = tradeRisk(b);
  const risk = { ...rb, reported: !!(ra.reported || rb.reported) };
  if (ra.reported && !rb.reported) risk.reasons = [...(rb.reasons || []), `${a.code}: ${RISK_TEXT.reported}`];
  card(h("div", { class: "c-head" }, h("h2", {}, pairIcons(rp, 34), `${a.code} → ${b.code}`, h("span", { class: "chip" }, "route")),
    h("p", { class: "c-sub" }, "No pool holds both tokens. The XRP Ledger finds the best route: through XRP, other currencies, AMM pools and order books.")),
  tradePanel(rp, risk, { tab: "swap", picker: PICKER }),
  sec("The two tokens", null, rows([[`${a.code} in XRP`, poolLink(a, `XRP/${a.code}`)], [`${b.code} in XRP`, poolLink(b, `XRP/${b.code}`)]])),
  h("p", { class: "note" }, "Route and amounts: the XRP Ledger's path finding and dry run. For information only, not financial advice."));
}

// --- pool view ------------------------------------------------------------------------------------------------
async function openPool(p) {
  if (!p) return;
  const my = ++seq;
  const moved = flyTo(view.nodeOf.get(p.id));
  focusBar(`${pairName(p)}`, "loading…");
  showPoolCard(p);
  let f;
  try { f = await getJson(`${HUB}/pools/${encodeURIComponent(p.id)}/focus`); } catch (e) {
    if (my !== seq) return;
    if (view.mode === "link" && universe.nodeOf.has(p.id)) { showUniverse(false); pickPool(p, null); return; } // a direct link: better the main map than an empty one
    $("focus-note").textContent = `could not load: ${e.message}`;
    return;
  }
  if (my !== seq) return;
  if (moved && !reduceMotion) { await pause(450); if (my !== seq) return; }
  remember(f.pools || []);
  fillHolders(f);
  const others = new Map();
  for (const l of f.links) others.set(l.a, (others.get(l.a) || 0) + 1);
  const nodes = [], links = [], added = new Set();
  for (const x of f.holders) {
    nodes.push({ id: `a:${x.a}`, kind: "acct", account: x.a, share: x.share, locked: !!x.locked, others: others.get(x.a) || 0 });
    links.push({ source: `a:${x.a}`, target: p.id, kind: "lp", share: x.share });
  }
  for (const l of f.links) {
    const q = poolOf(l.p);
    if (!q) continue;
    if (!added.has(q.id) && q.id !== p.id) { added.add(q.id); nodes.push({ id: q.id, kind: "pool", pool: q }); }
    links.push({ source: `a:${l.a}`, target: q.id, kind: "lp", share: Math.max(l.share, 0.002) });
  }
  const g = focusGraph({ id: p.id, kind: "center", pool: p, fx: 0, fy: 0, fz: 0 }, nodes, links);
  setView({ mode: "pool", pools: g.pools, nodeOf: g.nodeOf, linkOf: g.linkOf, key: p.id, sun: g.sun }, { nodes: g.nodes, links: g.links });
  graph.cameraPosition({ x: 0, y: 60, z: 430 }, { x: 0, y: 0, z: 0 }, reduceMotion ? 0 : 1200);
  const shown = g.pools.length - 1;
  focusBar(`${pairName(p)} universe`, `${fmt(f.holder_count)} LP holders${f.locked_share ? ` (${pct(f.locked_share)} locked)` : ""} · ${shown} of ${fmt(f.connected)} connected pools, strongest first`);
  loadClusters(p, my);
}

// --- wallet clusters: holders that are likely run by the same owner (hub, from the ledger) --------------------------
const CLUSTER_WHY = { key: "same signing key", funder: "same activator", moved: "transfers between them" };
const CLUSTER_STRENGTH = { certain: "ok", likely: "mid", possible: "info" };
async function loadClusters(p, my) {
  const box = $("c-clusters");
  let c;
  try { c = await getJson(`${HUB}/pools/${encodeURIComponent(p.id)}/clusters`); } catch (e) {
    if (box?.isConnected) box.replaceChildren(h("p", { class: "loading" }, `Wallet clusters not available: ${e.message}`));
    return;
  }
  if (my !== seq || view?.key !== p.id) return;
  // links in the picture: between holders that are both shown
  const data = graph.graphData(), byId = new Map(data.nodes.map((n) => [n.id, n]));
  c.clusters.forEach((cl, i) => { cl.n = i + 1; for (const a of cl.accounts) { const n = byId.get(`a:${a}`); if (n) n.cluster = cl; } });
  const extra = c.links.filter((l) => byId.has(`a:${l.a}`) && byId.has(`a:${l.b}`)).map((l) => ({ source: byId.get(`a:${l.a}`), target: byId.get(`a:${l.b}`), kind: "cluster", why: l.why }));
  if (extra.length) graph.graphData({ nodes: data.nodes, links: [...data.links, ...extra] });
  if (box?.isConnected) box.replaceWith(clusterSection(c));
  for (const cl of c.clusters) for (const a of cl.accounts) {
    const li = document.querySelector(`#c-holders li[title="${a}"] > span:nth-child(2)`);
    if (li && !li.querySelector(".grp")) li.append(h("span", { class: `chip grp ${CLUSTER_STRENGTH[cl.strength]}`, style: "margin-left:6px", title: cl.why.map((w) => CLUSTER_WHY[w]).join(", ") }, `group ${cl.n}`));
  }
}
function clusterSection(c) {
  const sum = c.clusters.length
    ? h("ul", { class: "list" }, ...c.clusters.map((cl) => h("li", { class: "static cluster-row" },
      h("span", { class: `chip ${CLUSTER_STRENGTH[cl.strength]}` }, `${cl.n} · ${cl.strength}`),
      h("span", {}, `${cl.accounts.length} wallets · `, cl.why.map((w) => CLUSTER_WHY[w]).join(", "), h("br", {}),
        ...cl.accounts.map((a) => h("button", { class: "linkish", style: "margin-right:6px", onclick: () => go({ type: "account", id: a }) }, short(a)))),
      h("span", { class: "k" }, pct(cl.share, 1)))))
    : h("p", { class: "loading" }, `No linked wallets among the ${fmt(c.checked)} largest holders.`);
  const from = c.history ? c.history.split("-")[0] : null;
  return h("div", { id: "c-clusters" }, sec("Wallet clusters", c.clusters.length ? `largest owner ${pct(c.largest_owner_share)}` : null, sum,
    h("p", { class: "note" }, `Holders that are likely run by the same owner: a shared signing key (certain), the same activator (likely), transfers between them (possible). ${fmt(c.seen?.activators ?? 0)} of ${fmt(c.checked)} activators found: our node's history starts at ledger ${from ? fmt(Number(from)) : "–"}, older accounts can't be traced yet. Links on the ledger, not proof of ownership.`)));
}

// --- account view ---------------------------------------------------------------------------------------------
async function openAccount(account) {
  const my = ++seq;
  const asPool = (id) => { if (history.length) history[history.length - 1] = { type: "pool", id }; syncAddress(false); return openPool(poolOf(id)); };
  if (poolOf(account)) return asPool(account);
  focusBar(`Account ${short(account)}`, "loading from the ledger…");
  showLoadingCard(`Account ${short(account)}`);
  let a;
  try { a = await getJson(`${HUB}/accounts/${encodeURIComponent(account)}`); } catch (e) {
    if (my === seq) { $("focus-note").textContent = `could not load: ${e.message}`; showErrorCard(`Account ${short(account)}`, e.message); }
    return;
  }
  if (my !== seq) return;
  remember(a.pools || []);
  if (a.pool) return asPool(a.pool);
  showAccountCard(account, a);
  const nodes = [], links = [], seen = new Set();
  const me = `m:${account}`;
  const add = (q) => { if (!seen.has(q.id)) { seen.add(q.id); nodes.push({ id: q.id, kind: "pool", pool: q }); } };
  for (const x of a.positions) { const q = poolOf(x.p); if (q) { add(q); links.push({ source: me, target: q.id, kind: "lp", share: Math.max(x.share, 0.002) }); } }
  for (const x of a.holdings) { const q = x.p && poolOf(x.p); if (q) { add(q); if (!a.positions.some((y) => y.p === q.id)) links.push({ source: me, target: q.id, kind: "own" }); } }
  for (const x of a.issued) { const q = x.p && poolOf(x.p); if (q) { add(q); links.push({ source: me, target: q.id, kind: "issue" }); } }
  for (const x of a.activity?.peers || []) {
    if (poolOf(x.a)) continue;
    nodes.push({ id: `p:${x.a}`, kind: "peer", account: x.a, n: x.n });
    links.push({ source: me, target: `p:${x.a}`, kind: "tx", n: x.n });
  }
  const g = focusGraph({ id: me, kind: "me", account, data: a, locked: a.blackholed, fx: 0, fy: 0, fz: 0 }, nodes, links);
  setView({ mode: "account", pools: g.pools, nodeOf: g.nodeOf, linkOf: g.linkOf, key: account, sun: g.sun }, { nodes: g.nodes, links: g.links });
  graph.cameraPosition({ x: 0, y: 60, z: 430 }, { x: 0, y: 0, z: 0 }, reduceMotion ? 0 : 1200);
  focusBar(`Account ${short(account)}`, `${a.positions.length} LP positions · ${a.holdings_count} tokens held · ${a.issued.length} issued · ${(a.activity?.peers || []).length} counterparties`);
}

// --- My XRPL ---------------------------------------------------------------------------------------------------
// Read when the page opens (and again after a trade) from the hub's account view, through this app; nothing about the
// wallet is stored on the server. The hub shows XRPL mainnet, so on a testnet site it is the same address on mainnet.
/** fresh: read the wallet from the ledger again (after its own swap, order, trust line or liquidity change). */
async function loadMine(fresh = false) {
  if (!WALLET) return;
  try {
    const [a, price] = await Promise.all([getJson(`${HUB}/accounts/${encodeURIComponent(WALLET)}${fresh ? "?fresh=1" : ""}`), getJson("/api/v1/price").catch(() => null)]);
    remember(a.pools || []);
    mine = { a, chances: null, usd: Number(price?.rlusd) > 0 ? Number(price.rlusd) : null, ids: new Set([...a.positions.map((x) => x.p), ...a.holdings.map((x) => x.p), ...a.issued.map((x) => x.p)].filter(Boolean)), change: null };
    mineError = null;
    mine.change = await myChange(a).catch(() => null);
  } catch (e) {
    mine = null;
    mineError = e.message;
  }
  placeMine();
  if (universe && view?.mode === "universe") { clearTags(); graph.graphData({ nodes: universe.nodes, links: universe.links }); }
  if ($("card").dataset.my === "1" && !$("card").hidden) showMyCard();
}
/** Put the wallet's planet into the universe, linked to its pools (LP: violet by share, held: blue, issued: gold). */
function placeMine() {
  if (!universe) return;
  universe.nodes = universe.nodes.filter((n) => n.kind !== "mine");
  universe.links = universe.links.filter((l) => !l.mine);
  universe.mine = null;
  if (!WALLET) return;
  const old = universe.mineNode;
  const node = { id: `my:${WALLET}`, kind: "mine", account: WALLET, x: old?.x ?? 0, y: old?.y ?? -140, z: old?.z ?? 60 };
  universe.nodes.push(node);
  universe.mine = universe.mineNode = node;
  if (!mine) return;
  const linked = new Set();
  // node objects, not ids: a line added after the graph read its data must never need a lookup (see addNewPool)
  const link = (id, kind, share) => { if (!universe.nodeOf.has(id) || linked.has(id)) return; linked.add(id); universe.links.push({ source: node, target: universe.nodeOf.get(id), kind, share, mine: true }); };
  for (const x of mine.a.positions) link(x.p, "lp", Math.max(x.share, 0.002));
  for (const x of mine.a.holdings) if (x.p) link(x.p, "own");
  for (const x of mine.a.issued) if (x.p) link(x.p, "issue");
}
/**
 * How the user's LP tokens and tokens changed in value (XRP) over the hub's frames (up to 24 h), at today's amounts:
 * LP tokens × XRP per LP token, tokens × price, first frame against the latest. Deposits or sales in between are not
 * counted as change. Returns { since, items: Map(pool → { then, now }), then, now } or null without frames.
 */
async function myChange(a) {
  const pos = a.positions.filter((x) => x.p && x.lp > 0), held = a.holdings.filter((x) => x.p && x.xrp !== null && x.value > 0).sort((x, y) => y.xrp - x.xrp);
  const ids = [...new Set([...pos.map((x) => x.p), ...held.map((x) => x.p)])].slice(0, 60);
  if (!ids.length) return null;
  const f = await getJson(`${HUB}/history?min_xrp=100&step=60&pools=${ids.join(",")}`);
  const items = new Map();
  let since = Infinity, then = 0, now = 0;
  const add = (key, amount, row) => {
    if (!row) return;
    const first = row.findIndex((v) => v > 0), last = row.length - 1 - [...row].reverse().findIndex((v) => v > 0);
    if (first < 0 || last <= first) return;
    const it = { then: amount * row[first], now: amount * row[last], since: f.t[first] };
    items.set(key, it);
    then += it.then; now += it.now; since = Math.min(since, it.since);
  };
  for (const x of pos) add(`lp:${x.p}`, x.lp, f.lp_value?.[x.p]);
  for (const x of held) add(`tok:${x.p}`, x.value, f.price?.[x.p]);
  return items.size ? { since, items, then, now } : null;
}
const changeText = (it) => { const d = it.now - it.then, p = it.then > 0 ? d / it.then : 0; return { cls: cls(d), text: `${d >= 0 ? "+" : "−"}${big(Math.abs(d))} XRP (${p >= 0 ? "+" : "−"}${fmt(Math.abs(p) * 100, 2)} %)`, pctText: `${p >= 0 ? "+" : "−"}${fmt(Math.abs(p) * 100, 2)} %` }; };
const sinceText = (t) => (Date.now() - t > 23 * 3600_000 ? "24 h" : `since ${new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);

/** Open a pool on a tab of its trading panel (Liquidity for votes and the auction slot). */
let wantTab = null, wantSide = null;
function openPoolTab(id, tab) { wantTab = tab; go({ type: "pool", id }); }

// --- token picker (RS-108): "you pay" / "you get" in the swap card ---------------------------------------------------
const XRP_ICON = "/assets/tokens/xrp.svg";
const RLUSD_KEY = "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De:524C555344000000000000000000000000000000";
const tokenKey = (t) => `${t.issuer}:${t.cur}`;
const choiceOf = (q, bal) => ({ key: tokenKey(q), code: q.code, name: q.name || "", issuer: q.issuer, icon: q.icon ? iconFile(q.icon) : "", xrp: q.xrp, bal, rk: q.rk });
/** Tokens to pick: XRP, the wallet's own tokens (with balance), then every token with an XRP pool, deepest first. */
function tokenChoices() {
  const seen = new Set();
  const out = [{ key: "XRP", code: "XRP", name: "XRP Ledger", issuer: "", icon: XRP_ICON, xrp: null, bal: mine ? mine.a.xrp : null }];
  for (const x of mine?.a.holdings || []) {
    const q = byToken.get(`${x.issuer}:${x.cur}`);
    if (q && !seen.has(q.id)) { seen.add(q.id); out.push(choiceOf(q, x.value)); }
  }
  for (const q of [...byToken.values()].sort((a, b) => b.xrp - a.xrp)) if (!seen.has(q.id)) { seen.add(q.id); out.push(choiceOf(q, null)); }
  return out;
}
/** Opens the swap for give → get: the token's XRP pool, the pool that holds both, or a route. Keys: "XRP" or issuer:currency. */
function openSwap(give, get) {
  if (!give || !get || give === get) return;
  if (give === "XRP" || get === "XRP") {
    const q = byToken.get(give === "XRP" ? get : give);
    if (!q) return;
    wantTab = "swap"; wantSide = give === "XRP" ? "buy" : "sell";
    $("search").value = pairName(q);
    go({ type: "pool", id: q.id });
    return;
  }
  const a = byToken.get(give), b = byToken.get(get);
  if (!a || !b) return;
  const d = directPool(a, b);
  if (d) {
    // In a token/token pool "buy" gives the second token for the first one.
    wantTab = "swap"; wantSide = d.issuer === b.issuer && d.cur === b.cur ? "buy" : "sell";
    $("search").value = pairName(d);
    go({ type: "pool", id: d.id });
    return;
  }
  $("search").value = `${a.code} → ${b.code}`;
  go({ type: "route", id: routeId(a, b) });
}
const PICKER = { choices: tokenChoices, open: openSwap };
$("swap-open")?.addEventListener("click", () => {
  const to = byToken.has(RLUSD_KEY) ? RLUSD_KEY : [...byToken.values()].sort((a, b) => b.xrp - a.xrp).map(tokenKey)[0];
  openSwap("XRP", to);
});
/** A pool picked by a link, on the main universe: ringed, the camera flies to it (and again once the layout settles), its card opens with the tab. */
function pickPool(p, tab) {
  picked = p.id; wantTab = tab;
  fitted = true; // no zoom to the whole universe over it
  pickFly = true;
  flyTo(universe.nodeOf.get(p.id), 1400);
  showPoolCard(p);
}

/**
 * Chances for the user: gaps between pool and order book in their pools (after the fee), their fee votes and the
 * auction slots of their largest LP positions (read from this site's node through /api/v1/liquidity/info).
 */
async function myChances() {
  if (mine.chances) return mine.chances;
  const out = [];
  for (const id of mine.ids) {
    const q = poolOf(id);
    if (!q || q.iou || q.gap === undefined) continue;
    const w = gapWords(q.gap, q.fee);
    if (w.net > 0) out.push({ kind: "gap", q, rank: w.net, text: `${w.lead}; ${w.after}`, tab: "swap" });
  }
  const lps = [...mine.a.positions].filter((x) => poolOf(x.p) && !poolOf(x.p).iou).sort((x, y) => (y.xrp || 0) - (x.xrp || 0)).slice(0, 6);
  let unreadable = null;
  for (const x of lps) {
    let i;
    try { i = await getJson(`/api/v1/liquidity/info?pool=${encodeURIComponent(x.p)}`); } catch (e) { unreadable = e.message; continue; }
    const q = poolOf(x.p), name = pairName(q);
    if (i.votes.mine === null && i.votes.counts) out.push({ kind: "vote", q, rank: 0.5, text: `Vote on the fee of ${name}: your ${fmt(i.votes.weight_pct, 2)} % of its LP tokens count (pool fee ${fmt(i.trading_fee_pct, 3)} %).`, tab: "liquidity" });
    else if (i.votes.mine !== null) out.push({ kind: "vote", q, rank: 0.1, text: `Your fee vote in ${name}: ${fmt(i.votes.mine, 3)} % (pool fee ${fmt(i.trading_fee_pct, 3)} %).`, tab: "liquidity" });
    const sl = i.slot;
    if (sl.yours) out.push({ kind: "slot", q, rank: 0.2, text: `You hold the auction slot of ${name} until ${new Date(sl.expires).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}: you trade there at ${fmt(sl.discounted_fee_pct, 3)} %.`, tab: "liquidity" });
    else if (sl.pays_off_from_xrp) out.push({ kind: "slot", q, rank: sl.free ? 0.4 : 0.15, text: `Auction slot of ${name}${sl.free ? " is free" : ""}: about ${big(sl.price_xrp)} XRP for 24 h at ${fmt(sl.discounted_fee_pct, 3)} % fee; pays off from about ${big(sl.pays_off_from_xrp)} XRP of your own trades there.`, tab: "liquidity" });
  }
  mine.chances = { list: out.sort((a, b) => b.rank - a.rank), unreadable };
  return mine.chances;
}
const CHANCE_ICON = { gap: "⇄", vote: "⚖", slot: "⏱" };
async function fillChances(box) {
  let c;
  try { c = await myChances(); } catch { box.replaceChildren(h("p", { class: "verdict" }, "Chances can't be read right now.")); return; }
  if (!box.isConnected) return;
  const rows = c.list.slice(0, 8).map((x) => h("li", { onclick: () => openPoolTab(x.q.id, x.tab), title: "Open the pool" },
    h("span", { class: `chance-ico ${x.kind}`, "aria-hidden": "true" }, CHANCE_ICON[x.kind]), h("span", {}, x.text), h("span", { class: "k" }, pairIcons(x.q, 16))));
  box.replaceChildren(
    rows.length ? h("ul", { class: "list chances" }, ...rows) : h("p", { class: "verdict" }, "Nothing stands out in your pools right now."),
    c.unreadable && !c.list.some((x) => x.kind !== "gap") ? h("p", { class: "note" }, `Fee votes and auction slots are read from the network this site uses: ${c.unreadable}`) : null);
}

function myTotals(a) {
  const lp = a.positions.reduce((t, x) => t + (x.xrp || 0), 0), held = a.holdings.reduce((t, x) => t + (x.xrp || 0), 0);
  return { lp, held, total: (a.xrp || 0) + lp + held };
}
function showMyCard() {
  const head = (sub) => h("div", { class: "c-head" }, h("h2", {}, h("span", { class: "my-dot", "aria-hidden": "true" }), "My XRPL"), h("p", { class: "c-sub" }, h("span", { class: "addr" }, WALLET), sub || null));
  if (!mine) {
    card(head(), h("p", { class: "loading" }, mineError ? `Your account could not be read right now (${mineError}). It is read again after your next trade, or when you reload the page.` : "Loading your account…"));
    $("card").dataset.my = "1";
    return;
  }
  const a = mine.a, t = myTotals(a);
  const usd = (x) => (mine.usd ? `≈ $${fmt(x * mine.usd, 2)}` : null);
  const copy = h("button", { class: "copy", type: "button", onclick: () => navigator.clipboard?.writeText(WALLET).then(() => { copy.textContent = "copied"; }) }, "copy");
  const poolRow = (q, label, right, sub, extra) => h("li", { class: q ? "" : "static", onclick: q ? () => go({ type: "pool", id: q.id }) : null, title: q ? pairName(q) : "" },
    pairIcons(q), h("span", {}, label, extra || null), h("span", { class: "k" }, right, sub ? h("small", {}, sub) : null));
  const shield = (q) => (q && q.rk !== undefined ? h("span", { class: `chip ${RISK[q.rk].chip}`, title: (q.rf || []).join(" · ") }, shieldIcon(q.rk, 12, q.rt), ` ${RISK[q.rk].name} risk`) : null);
  const kids = [
    head(copy),
    h("div", { class: "tiles" },
      tile("Total ≈", big(t.total, "XRP"), usd(t.total) ? h("i", {}, usd(t.total)) : null),
      tile("XRP", big(a.xrp)), tile("In pools ≈", big(t.lp, "XRP")), tile("Tokens ≈", big(t.held, "XRP")),
      mine.change ? tile(`Change ${sinceText(mine.change.since)}`, h("span", { class: changeText(mine.change).cls }, changeText(mine.change).text), h("i", {}, "LP tokens and tokens, at today's amounts")) : tile("LP positions", fmt(a.positions.length)),
      tile("Tokens held", `${fmt(a.holdings_count)}`)),
    h("div", { class: "my-actions" },
      h("button", { type: "button", class: "ubtn", onclick: () => go({ type: "account", id: WALLET }) }, "My map"),
      h("button", { type: "button", class: "ubtn", "aria-pressed": String(onlyMine), onclick: (e) => { setOnlyMine(!onlyMine); e.currentTarget.setAttribute("aria-pressed", String(onlyMine)); } }, "Only my pools"))
  ];
  const chanceBox = h("div", {}, h("p", { class: "loading" }, "Looking for chances…"));
  kids.push(sec("Chances", "gaps, fee votes, auction slots", chanceBox));
  if (a.positions.length) {
    kids.push(sec("My liquidity", `${a.positions.length} pools · you earn their trading fees`, h("ul", { class: "list" }, ...[...a.positions].sort((x, y) => (y.xrp || 0) - (x.xrp || 0)).map((x) => {
      const q = poolOf(x.p);
      const c = mine.change?.items.get(`lp:${x.p}`);
      return poolRow(q, q ? pairName(q) : short(x.p), `≈ ${big(x.xrp)} XRP`, h("span", {}, `${pct(x.share, 2)} of the pool${q?.fee !== undefined ? ` · fee ${fmt(q.fee, 3)} %` : ""}`, c ? h("span", { class: changeText(c).cls }, ` · ${changeText(c).pctText}`) : null));
    }))));
  } else {
    kids.push(sec("My liquidity", null, h("p", { class: "verdict" }, "No liquidity yet. Open a pool and use the Liquidity tab to add XRP and its token, and earn a share of every trade's fee.")));
  }
  if (a.holdings.length) {
    // Tokens with a pool price first (by value); tokens without one (often unasked airdrops) folded away.
    const row = (x) => {
      const q = x.p && poolOf(x.p), c = x.p && mine.change?.items.get(`tok:${x.p}`);
      return poolRow(q, x.code, big(x.value), x.xrp !== null ? h("span", {}, `≈ ${big(x.xrp)} XRP`, c ? h("span", { class: changeText(c).cls }, ` · ${changeText(c).pctText}`) : null) : "no pool price", q ? h("span", { class: "my-risk" }, " ", shield(q)) : null);
    };
    const priced = a.holdings.filter((x) => x.xrp !== null).sort((x, y) => y.xrp - x.xrp), unpriced = a.holdings.filter((x) => x.xrp === null);
    kids.push(sec("My tokens", `${a.holdings_count} tokens${a.holdings_count > a.holdings.length ? `, largest ${a.holdings.length}` : ""}`,
      priced.length ? h("ul", { class: "list" }, ...priced.map(row)) : null,
      unpriced.length ? h("details", { class: "my-more" }, h("summary", {}, `${unpriced.length} without a pool price`), h("ul", { class: "list" }, ...unpriced.map(row))) : null));
  }
  if (a.issued.length) kids.push(sec("Issued by me", null, h("ul", { class: "list" }, ...a.issued.map((x) => poolRow(x.p && poolOf(x.p), x.code, `${fmt(x.holders)} lines`, `${big(x.supply)} out`)))));
  kids.push(h("p", { class: "note" }, `Read from the XRP Ledger mainnet (ledger ${fmt(a.ledger)}) when you open this site; nothing about your wallet is kept on its server. Values in XRP at the pools' prices${mine.usd ? ", USD at the RLUSD price" : ""}.${mine.change ? ` The change compares your current LP tokens and tokens with their value ${sinceText(mine.change.since) === "24 h" ? "24 hours ago" : sinceText(mine.change.since)} (the hub keeps a frame every 10 minutes); what you added or sold in between is not counted.` : ""}${NETWORK !== "mainnet" ? ` This site runs on ${NETWORK}: these are the same address's mainnet figures.` : ""} For information only, not financial advice.`));
  card(...kids);
  $("card").dataset.my = "1";
  fillChances(chanceBox);
}
function setOnlyMine(on) {
  onlyMine = !!on && !!mine;
  const box = $("only-mine");
  if (box) box.checked = onlyMine;
  clearTags();
  graph.nodeVisibility(graph.nodeVisibility()).linkVisibility(graph.linkVisibility());
}
/** Fly to the wallet's planet (from the wallet panel). */
function flyToMine() {
  if (view?.mode !== "universe") showUniverse(false);
  const n = universe?.mineNode;
  showMyCard();
  if (n?.x === undefined) return;
  const d = 260, len = Math.hypot(n.x, n.y, n.z) || 1;
  graph.cameraPosition({ x: n.x + (n.x / len) * d, y: n.y + (n.y / len) * d, z: n.z + (n.z / len) * d + 60 }, n, reduceMotion ? 0 : 1200);
}
$("only-mine")?.addEventListener("change", (e) => setOnlyMine(e.target.checked));
document.addEventListener("myxrpl:open", flyToMine);
let mineTimer = null;
let mineLater = null;
/** After the wallet's own transaction: read it again in 6 s (next validated ledger) and once more in 25 s. */
function refreshMineSoon() {
  clearTimeout(mineTimer); clearTimeout(mineLater);
  mineTimer = setTimeout(() => loadMine(true), 6000);
  mineLater = setTimeout(() => loadMine(true), 25000);
}
document.addEventListener("wallet:changed", refreshMineSoon);
// In the background: My XRPL every 2 minutes while the page is visible, so amounts and values stay current.
setInterval(() => { if (WALLET && document.visibilityState === "visible") loadMine(); }, 120_000);

// --- cards ----------------------------------------------------------------------------------------------------
function card(...kids) { if (!kids.some((k) => k?.classList?.contains("trade"))) stopTrading(); $("card").dataset.my = ""; $("card-body").replaceChildren(...kids.filter(Boolean)); $("card").hidden = false; $("card").scrollTop = 0; }
function showLoadingCard(title) { card(h("h2", {}, title), h("p", { class: "loading" }, "Loading…")); }
function showErrorCard(title, msg) { card(h("h2", {}, title), h("p", { class: "loading" }, `Could not load: ${msg}`)); }
const tile = (label, value, extra) => h("div", { class: "tile" }, h("small", {}, label), h("b", {}, value), extra || null);
// --- the token's own links (from its issuer's xrpl.toml, read by the hub): an icon each, a warning before leaving ---
// Fixed icon drawings (24 x 24, stroke), never built from link data.
const LINK_SVG = {
  website: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.8 3.9 5.8 3.9 9s-1.3 6.2-3.9 9c-2.6-2.8-3.9-5.8-3.9-9S9.4 5.8 12 3z"/>',
  x: '<path d="M4 4l16 16M20 4L4 20"/>',
  telegram: '<path d="M21 4L3 11l6 2 2 6 3-4 5 4z"/><path d="M9 13l12-9"/>',
  discord: '<path d="M7 7c3-1.5 7-1.5 10 0 1.5 2.5 2.5 5.5 2.5 9-1.5 1.3-3 2-4.5 2.5l-1-2M7 7C5.5 9.5 4.5 12.5 4.5 16c1.5 1.3 3 2 4.5 2.5l1-2"/><circle cx="9.5" cy="12.5" r="1"/><circle cx="14.5" cy="12.5" r="1"/>',
  github: '<path d="M9 19c-4 1.3-4-2-6-2.5M15 21v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1-.3-3.4 1.3a11.5 11.5 0 0 0-6 0C6.8 2.8 5.8 3.1 5.8 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4.4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
  youtube: '<rect x="3" y="6" width="18" height="12" rx="3"/><path d="M10 9.5v5l4.5-2.5z"/>',
  doc: '<path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'
};
function linkKind(l) {
  const host = l.host || "";
  if (/(^|\.)(x|twitter)\.com$/.test(host)) return ["x", "X"];
  if (/(^|\.)(t\.me|telegram\.(me|org))$/.test(host)) return ["telegram", "Telegram"];
  if (/(^|\.)discord\.(gg|com)$/.test(host)) return ["discord", "Discord"];
  if (/(^|\.)github\.com$/.test(host)) return ["github", "GitHub"];
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return ["youtube", "YouTube"];
  if (["whitepaper", "docs", "documentation", "document"].includes(l.type)) return ["doc", l.title || "Documents"];
  if (l.type === "website") return ["website", l.title || "Website"];
  return ["link", l.title || host];
}
function linkIcon(kind) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
  s.innerHTML = LINK_SVG[kind] || LINK_SVG.link; // constant markup from LINK_SVG only
  return s;
}
function tokenLinks(links) {
  return h("div", { class: "tok-links" }, ...links.map((l) => {
    const [kind, label] = linkKind(l);
    return h("button", { type: "button", class: `tok-link ${kind}`, title: `${label} · ${l.host}`, "aria-label": `${label}: ${l.host}`, onclick: () => leaveTo(l, label) }, linkIcon(kind));
  }), h("small", { class: "note" }, "Set by the issuer: xrpl.toml or its account domain"));
}
/** A small window before a link leaves XRPL TOOLS: where it goes, who says so, a reminder about seeds. */
function leaveTo(l, label) {
  document.querySelector(".leave-bg")?.remove();
  const close = () => { bg.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const go2 = h("a", { class: "leave-go", href: l.url, target: "_blank", rel: "noopener noreferrer nofollow", onclick: () => setTimeout(close, 0) }, "Open the site");
  const box = h("div", { class: "leave-box", role: "dialog", "aria-modal": "true", "aria-labelledby": "leave-t" },
    h("h3", { id: "leave-t" }, "You are leaving XRPL TOOLS"),
    h("p", {}, `${label} opens in a new tab: `, h("b", {}, l.host)),
    h("p", { class: "leave-url" }, l.url),
    h("p", { class: "note" }, "This link was set by the token's issuer (its xrpl.toml file or its account domain on the ledger). XRPL TOOLS doesn't check the sites it leads to. Never type your secret key or recovery words into a website."),
    h("div", { class: "leave-actions" }, h("button", { type: "button", class: "leave-stay", onclick: close }, "Stay here"), go2));
  const bg = h("div", { class: "leave-bg", onclick: (e) => { if (e.target === bg) close(); } }, box);
  ($("uni") || document.body).append(bg);
  document.addEventListener("keydown", onKey);
  go2.focus();
}

const sec = (title, note, ...kids) => h("section", { class: "sec" }, h("h3", {}, title, note ? h("span", {}, note) : null), ...kids);
const rows = (pairs) => h("dl", { class: "rows" }, pairs.filter(Boolean).flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
const scoreChip = (s, label) => h("span", { class: `chip ${s >= 70 ? "ok" : s >= 40 ? "mid" : "bad"}` }, `${label ? `${label} ` : ""}${fmt(s)}`);
const has = (v) => v !== null && v !== undefined;
function meter(label, value, max = 100, text, color) {
  const f = Math.max(0, Math.min(1, (value ?? 0) / max));
  return h("div", { class: "meter" }, h("span", {}, label), h("div", { class: "track" }, h("div", { class: "fill", style: `width:${f * 100}%;background:${color || healthColor(f * 100)}` })), h("em", {}, text ?? fmt(value)));
}
function diverging(label, v) { // −1 … +1
  const x = Math.max(-1, Math.min(1, v ?? 0)), left = x < 0 ? 50 + x * 50 : 50, w = Math.abs(x) * 50;
  return h("div", { class: "meter" }, h("span", {}, label), h("div", { class: "track" }, h("div", { class: "mid" }), h("div", { class: "fill", style: `left:${left}%;width:${w}%;background:${x >= 0 ? "#34d399" : "#f87171"}` })), h("em", { class: cls(x) }, fmt(x, 2)));
}
function lineChart(points) {
  const W = 320, H = 86, el = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", preserveAspectRatio: "none", role: "img", "aria-label": "price in XRP" });
  const ys = points.map((p) => p[1]), lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || hi || 1;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * W, H - 6 - ((p[1] - lo) / span) * (H - 14)]);
  const c = ys[ys.length - 1] >= ys[0] ? "#34d399" : "#f87171";
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  el.append(svg("path", { d: `${line}L${W},${H}L0,${H}Z`, fill: c, "fill-opacity": 0.08 }), svg("path", { d: line, fill: "none", stroke: c, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke" }));
  return el;
}
function holdersList(list) {
  const ul = h("ul", { class: "list", id: "c-holders" });
  if (!list) { ul.append(h("li", { class: "static loading" }, "Loading…")); return ul; }
  if (!list.length) { ul.append(h("li", { class: "static loading" }, "No LP holders")); return ul; }
  for (const x of list) {
    ul.append(h("li", { title: x.a, onclick: () => go({ type: "account", id: x.a }) },
      x.locked ? lockIcon(16) : h("span", { class: "ph", style: "background:#a78bfa" }),
      h("span", {}, h("code", {}, short(x.a)), x.locked ? h("span", { class: "chip gold", style: "margin-left:6px" }, "locked") : null),
      h("span", { class: "k" }, pct(x.share, 2))));
  }
  return ul;
}
function lockIcon(size) { return svg("svg", { viewBox: "0 0 24 24", width: size, height: size, class: "lock", "aria-label": "locked" }, svg("path", { d: LOCK, fill: "#fbbf24" })); }
function fillHolders(f) {
  const ul = $("c-holders");
  if (!ul) return;
  ul.replaceWith(holdersList(f.holders.slice(0, 20)));
  const n = $("c-holders-note"); if (n) n.textContent = `${fmt(f.holder_count)} holders${f.complete ? "" : "+"}${f.locked_share ? ` · ${pct(f.locked_share)} of the LP tokens locked` : ""}`;
  const t = $("c-providers"); if (t) t.textContent = fmt(f.holder_count);
}
// Copy icon after an address: copies the full address, shows a tick for a moment.
const COPY_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
function copyBtn(addr, what) {
  const b = h("button", { class: "copy-ico", type: "button", title: `Copy ${what} ${addr}`, "aria-label": `Copy ${what} ${addr}` });
  b.innerHTML = COPY_SVG;
  b.onclick = (e) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(addr).then(() => {
      b.textContent = "✓"; b.classList.add("done");
      setTimeout(() => { b.innerHTML = COPY_SVG; b.classList.remove("done"); }, 1200);
    }, () => { b.textContent = "✗"; });
  };
  return b;
}
// A short address that opens its place in the universe (the account's or the pool's), with a copy icon behind it.
const addrLink = (addr, step, what) => h("span", { class: "addr-link" },
  h("button", { class: "linkish", type: "button", title: `${addr}\nopen in the universe`, onclick: () => go(step) }, short(addr)), copyBtn(addr, what));
const issuerLink = (addr) => addrLink(addr, { type: "account", id: addr }, "address");
const poolAddr = (id) => addrLink(id, { type: "pool", id }, "pool address");
const poolLink = (q, label) => (q ? h("button", { class: "linkish", onclick: () => go({ type: "pool", id: q.id }) }, label || pairName(q)) : label || "–");

async function showPoolCard(p) {
  if (p.isNew) {
    const r = radar.find((x) => x.id === p.id);
    card(h("div", { class: "c-head" }, h("h2", {}, pairIcons(p, 34), pairName(p), h("span", { class: "chip gold" }, "new pool")),
      h("p", { class: "c-sub" }, "issuer ", issuerLink(p.issuer), " · pool ", poolAddr(p.id))),
    h("div", { class: "tiles" }, tile("Created", ago(p.createdAt)), tile("XRP now", big(r && r.xrp !== null ? r.xrp : p.xrp)),
      tile("Start", r && r.xrp0 !== null ? `${big(r.xrp0)} XRP` : "–"), tile("Depositors", fmt(r?.depositors ?? null)),
      tile("Trades, first hour", fmt(r?.trades ?? null)), tile("Analytics", !r || r.listed_after_min === null ? "not listed yet" : `listed after ${fmt(r.listed_after_min)} min`)),
    r && r.points.length > 1 ? sec("XRP in the pool, first hour", null, lineChart(r.points.map(([t, v]) => [t, v, 0]))) : null,
    r ? h("p", { class: "note" }, "Created by ", issuerLink(r.creator), ". Analytics follow once the hub lists the pool.") : null);
    return;
  }

  const head = h("div", { class: "c-head" },
    h("h2", {}, pairIcons(p, 34), pairName(p), p.ft ? h("span", { class: `chip featured${p.fl > 1 ? " crown" : ""}`, title: featuredText(p) }, featChip(p)) : null, p.sc !== undefined ? scoreChip(p.sc, "score") : null, p.h !== undefined ? scoreChip(p.h, "health") : null),
    p.iou
      ? h("p", { class: "c-sub" }, "token/token pool · ", p.code, " by ", issuerLink(p.issuer), " · ", p.code2, " by ", issuerLink(p.issuer2), " · pool ", poolAddr(p.id))
      : h("p", { class: "c-sub" }, p.name ? `${p.name}${p.verified ? " ✓" : ""} · ` : "", p.cat ? `${p.cat.toLowerCase()} · ` : "", "issuer ", issuerLink(p.issuer), " · pool ", poolAddr(p.id)));
  const tiles = p.iou
    ? h("div", { class: "tiles" }, tile("TVL", `${big(p.xrp * 2)} XRP`), tile("TVL USD", usd(p.usd ?? null)), tile("Trading fee", `${fmt(p.fee, 3)} %`), h("div", { class: "tile" }, h("small", {}, "LP providers"), h("b", { id: "c-providers" }, "…")))
    : h("div", { class: "tiles" },
      tile("XRP in the pool", big(p.xrp)), tile("TVL", usd(p.usd ?? null)),
      tile("Market cap", usd(p.mc ?? null)), tile("Holders", fmt(p.holders ?? null)),
      tile("Trading fee", `${fmt(p.fee, 3)} %`), h("div", { class: "tile" }, h("small", {}, "LP providers"), h("b", { id: "c-providers" }, "…")));
  const body = h("div", { id: "c-detail" }, p.iou ? null : h("p", { class: "loading" }, "Loading analytics…"));
  const iouLinks = p.iou ? sec("The two tokens", null, rows([
    [`${p.code} in XRP`, poolLink(byToken.get(`${p.issuer}:${p.cur}`), `XRP/${p.code}`)], [`${p.code2} in XRP`, poolLink(byToken.get(`${p.issuer2}:${p.cur2}`), `XRP/${p.code2}`)]])) : null;
  const tab = wantTab, side = wantSide; wantTab = null; wantSide = null;
  card(head, p.ft ? h("p", { class: "note featured-note" }, featuredText(p)) : null, tradePanel(p, tradeRisk(p), { tab: tab || "swap", side, picker: PICKER }), featureCta(p), tiles, riskSection(p), iouLinks, body,
    h("div", { id: "c-clusters" }, sec("Wallet clusters", null, h("p", { class: "loading" }, "Checking the largest holders…"))),
    sec("Largest LP holders", null, h("span", { id: "c-holders-note", class: "note" }), holdersList(null)),
    h("p", { class: "note" }, "Ledger data: the XRP Ledger. Analytics: XRPL TOOLS hub. For information only, not financial advice."));
  if (p.iou) return;
  let d;
  try { d = await getJson(`${HUB}/pools/${encodeURIComponent(p.id)}`); } catch (e) {
    if (body.isConnected) body.replaceChildren(h("p", { class: "loading" }, `Analytics not available: ${e.message}`));
    return;
  }
  remember([d.pool]);
  if (!body.isConnected) return; // the card shows another pool by now
  if (d.detail_error) body.replaceChildren(h("p", { class: "loading" }, `${d.detail_error}. Try again in a moment.`));
  else body.replaceWith(poolDetail(d.pool, d.detail));
}

/** What the trading panel shows before a buy: the shield's red facts; high risk and lookalikes need a tick. */
function tradeRisk(p) {
  // Stablecoins, bridged assets and gateway currencies are run by their issuer on purpose: no notice before a buy.
  if (p.rk === undefined || (p.rt && KIND[p.rt])) return {};
  const reasons = (p.rf || []).map((c) => RISK_TEXT[c] || human(c));
  return { level: p.rk, reasons, confirm: p.rk === 2 || (p.rf || []).includes("lookalike"), reported: (p.rf || []).includes("reported") };
}

/** The credit xrpl.to asks for wherever its scam reports are shown. */
function xrplTo() {
  return h("p", { class: "note" }, "Scam reports: ", h("a", { href: "https://xrpl.to", target: "_blank", rel: "noopener noreferrer" }, "Data by xrpl.to"));
}

function riskSection(p) {
  if (p.rk === undefined) return null;
  const r = RISK[p.rk];
  const k = p.rt && KIND[p.rt];
  const line = (code, good) => h("li", {}, h("span", { class: `chip ${good ? "ok" : "bad"}` }, good ? "+" : "−"), " ", RISK_TEXT[code] || human(code));
  const managed = (code) => h("li", {}, h("span", { class: "chip info" }, "i"), " ", MANAGED_TEXT[code] || human(code));
  return sec("Risk shield", null,
    h("div", { class: "shield-head" }, shieldIcon(p.rk, 22, p.rt), k ? h("span", { class: "chip info" }, k.name) : null, h("span", { class: `chip ${r.chip}` }, `${r.name} risk`)),
    k ? h("p", { class: "note" }, `${k.plural} are run by their issuer on purpose, so the issuer's controls are listed here, not counted as risk.`) : null,
    h("ul", { class: "reasons" }, ...(p.rf || []).map((c) => line(c, false)), ...(p.rm || []).map(managed), ...(p.rg || []).map((c) => line(c, true))),
    h("p", { class: "note" }, p.iou ? "From both issuers' settings on the ledger." : "From the issuer's settings on the ledger and the LP structure. Facts about settings and holdings, not a judgement of the project."),
    (p.rf || []).includes("reported") ? xrplTo() : null);
}

function poolDetail(p, d) {
  const out = h("div", { id: "c-detail" });
  if (!d) { out.append(h("p", { class: "loading" }, "No analytics for this pool yet.")); return out; }
  const pxXrp = p.token ? p.xrp / p.token : null;
  const ch = d.changes || {};
  const d1 = ch["1d"] || {};
  out.append(h("div", { class: "tiles" },
    tile("Price", `${price(pxXrp)} XRP`, has(d1.price_pct) ? h("i", { class: cls(d1.price_pct) }, signed(d1.price_pct)) : null),
    has(d1.holders) ? tile("Holders 24 h", `${d1.holders > 0 ? "+" : ""}${fmt(d1.holders)}`) : null));

  // price chart, only with price history; change figures only where they exist
  const candles = d.candles || {};
  if ((candles["1h"]?.length || 0) > 1 || (candles["1d"]?.length || 0) > 1) {
    const tabs = h("span", { class: "chart-tabs" });
    const holder = h("div", {});
    const show = (tf) => { holder.replaceChildren(lineChart(candles[tf])); for (const b of tabs.children) b.setAttribute("aria-pressed", String(b.dataset.tf === tf)); };
    for (const [tf, label] of [["1h", "3 days"], ["1d", "90 days"]]) if ((candles[tf]?.length || 0) > 1) tabs.append(h("button", { type: "button", "data-tf": tf, onclick: () => show(tf) }, label));
    const chg = ["1h", "1d", "7d"].filter((tf) => has(ch[tf]?.price_pct)).map((tf) => h("span", {}, `${tf} `, h("span", { class: cls(ch[tf].price_pct) }, signed(ch[tf].price_pct))));
    out.append(sec("Price in XRP", null, h("div", { style: "display:flex;justify-content:space-between;align-items:center" }, h("div", { class: "legend" }, ...chg), tabs), holder));
    show((candles["1h"]?.length || 0) > 1 ? "1h" : "1d");
  }

  if (d.health || d.liquidity || d.capital) {
    const hs = d.health || {};
    out.append(sec("Pool health", hs.pool_type ? hs.pool_type.replace(/_/g, " ").toLowerCase() : null,
      has(hs.health_score) ? meter("Health", hs.health_score) : null,
      d.liquidity ? meter("Liquidity", d.liquidity.score) : null,
      d.capital ? meter("Capital", d.capital.score) : null,
      has(hs.confidence) ? meter("Confidence", hs.confidence, 100, null, "#64748b") : null,
      hs.verdict ? h("p", { class: "verdict" }, hs.verdict) : null,
      d.liquidity?.verdict ? h("p", { class: "verdict" }, d.liquidity.verdict) : null,
      d.capital?.verdict ? h("p", { class: "verdict" }, d.capital.verdict) : null,
      hs.risk_flags?.length ? h("div", { class: "legend" }, ...hs.risk_flags.map((f) => h("span", { class: "chip bad" }, f.replace(/_/g, " ").toLowerCase()))) : null));
    const c = d.capital || hs;
    out.append(sec("LP structure", null, rows([
      has(c.lp_locked_pct) && ["LP locked (blackholed)", pct(c.lp_locked_pct)], has(c.top5_lp_pct) && ["Top 5 LP holders", pct(c.top5_lp_pct)],
      has(c.issuer_lp_pct) && ["Issuer's LP share", pct(c.issuer_lp_pct)], has(hs.tvl_to_mc_usd) && ["TVL / market cap", pct(hs.tvl_to_mc_usd)]])));
  }
  if (d.health || d.slippage) {
    const hs = d.health || {};
    const curve = d.slippage ? [["100", d.slippage.slip_100], ["500", d.slippage.slip_500], ["1k", d.slippage.slip_1000], ["5k", d.slippage.slip_5000], ["10k", d.slippage.slip_10000]].filter(([, v]) => has(v)) : [];
    out.append(sec("Trade size", "XRP",
      rows([has(hs.safe_trade_xrp) && ["Safe up to", big(hs.safe_trade_xrp)], has(hs.max_efficient_trade_xrp) && ["Efficient up to", big(hs.max_efficient_trade_xrp)],
        has(hs.high_impact_trade_xrp) && ["High impact from", big(hs.high_impact_trade_xrp)], has(hs.danger_trade_xrp) && ["Danger from", big(hs.danger_trade_xrp)]]),
      curve.length ? h("div", { style: "margin-top:6px" }, ...curve.map(([k, v]) => meter(`Slippage ${k}`, v * 100, 10, `${fmt(v * 100, 2)} %`, v < 0.01 ? "#34d399" : v < 0.05 ? "#fbbf24" : "#f87171"))) : null));
  }
  if (d.book?.mid_price && pxXrp) {
    const b = d.book, half = (b.spread_bps || 0) / 2e4, bid = b.mid_price * (1 - half), ask = b.mid_price * (1 + half);
    const gap = pxXrp < bid ? bid / pxXrp - 1 : pxXrp > ask ? ask / pxXrp - 1 : 0;
    out.append(sec("AMM vs order book", "XRP per token",
      rows([["AMM price", price(pxXrp)], ["Best bid", price(bid)], ["Best ask", price(ask)], ["Spread", `${fmt(b.spread_bps / 100, 2)} %`]]),
      gap ? (() => { const w = gapWords(gap * 100, p.fee); return h("div", { class: "gap-words" }, h("b", { class: w.net > 0 ? "up" : "" }, w.lead), h("span", {}, `${w.how[0].toUpperCase()}${w.how.slice(1)}; ${w.after}.`)); })()
        : h("div", { class: "gap-words" }, h("b", {}, "No gap"), h("span", {}, "The pool price lies inside the book's spread.")),
      h("p", { class: "note" }, "Bid and ask from the latest order book snapshot. Slippage and transfer fees are not included.")));
  }
  if (d.depth) out.append(sec("Depth", "XRP to move the price", rows([["0.1 %", big(d.depth.depth_0_1)], ["0.5 %", big(d.depth.depth_0_5)], ["1 %", big(d.depth.depth_1)], ["5 %", big(d.depth.depth_5)]])));
  if (d.book) {
    const b = d.book, tot = (b.bid_depth_1pct || 0) + (b.ask_depth_1pct || 0) || 1;
    out.append(sec("Order book (DEX)", `${fmt(b.bid_levels)} / ${fmt(b.ask_levels)} levels`,
      rows([["Spread", `${fmt(b.spread_bps, 1)} bps`], ["Bids within 1 %", big(b.bid_depth_1pct, "XRP")], ["Asks within 1 %", big(b.ask_depth_1pct, "XRP")], ["Book liquidity score", fmt(b.liquidity_score, 1)]]),
      h("div", { class: "stack" }, h("span", { style: `width:${(100 * (b.bid_depth_1pct || 0)) / tot}%;background:#34d399` }), h("span", { style: `width:${(100 * (b.ask_depth_1pct || 0)) / tot}%;background:#f87171` })),
      h("div", { class: "legend" }, h("span", {}, h("b", { style: "background:#34d399" }), "bids"), h("span", {}, h("b", { style: "background:#f87171" }), "asks"))));
  }
  if (d.flow && Object.keys(d.flow).length) {
    const last = Object.entries(d.flow).slice(-1)[0];
    out.append(sec("Flow", "flow model, −1 … +1",
      ...Object.entries(d.flow).map(([tf, f]) => diverging(`Pressure ${tf}`, f.pressure)),
      diverging(`Drift ${last[0]}`, last[1].drift),
      meter(`Activity ${last[0]}`, (last[1].activity ?? 0) * 100, 100, fmt(last[1].activity, 2), "#38bdf8")));
  }
  if (d.volume && Object.keys(d.volume).length) {
    const v1 = d.volume["1d"] || Object.values(d.volume)[0];
    const t = h("table", { class: "mini" }, h("tr", {}, h("th", {}, ""), h("th", {}, "XRP"), h("th", {}, "USD"), h("th", {}, "Trades"), h("th", {}, "Traders")),
      ...Object.entries(d.volume).map(([tf, v]) => h("tr", {}, h("td", {}, tf), h("td", {}, big(v.xrp)), h("td", {}, usd(v.usd)), h("td", {}, fmt(v.trades)), h("td", {}, fmt(v.takers)))));
    out.append(sec("Volume", null, t,
      v1 ? h("div", { class: "stack" }, h("span", { style: `width:${v1.amm_pct || 0}%;background:#38bdf8` }), h("span", { style: `width:${v1.dex_pct || 0}%;background:#a78bfa` }), h("span", { style: `width:${v1.bot_pct || 0}%;background:#fbbf24` })) : null,
      v1 ? h("div", { class: "legend" }, h("span", {}, h("b", { style: "background:#38bdf8" }), `AMM ${fmt(v1.amm_pct)} %`), h("span", {}, h("b", { style: "background:#a78bfa" }), `DEX ${fmt(v1.dex_pct)} %`), h("span", {}, h("b", { style: "background:#fbbf24" }), `bots ${fmt(v1.bot_pct)} %`), h("span", {}, "24 h")) : null));
  }
  const chRows = Object.entries(ch).filter(([, c]) => [c.tvl_pct, c.price_pct, c.holders, c.trades].some(has));
  if (chRows.length) {
    out.append(sec("Changes", null, h("table", { class: "mini" }, h("tr", {}, h("th", {}, ""), h("th", {}, "TVL"), h("th", {}, "Price"), h("th", {}, "Holders"), h("th", {}, "Trades")),
      ...chRows.map(([tf, c]) => h("tr", {}, h("td", {}, tf), h("td", { class: cls(c.tvl_pct) }, signed(c.tvl_pct)), h("td", { class: cls(c.price_pct) }, signed(c.price_pct)),
        h("td", { class: cls(c.holders) }, has(c.holders) ? `${c.holders > 0 ? "+" : ""}${fmt(c.holders)}` : "–"), h("td", {}, fmt(c.trades)))))));
  }
  if (!d.market && d.links?.length) out.append(sec("Token", null, tokenLinks(d.links)));
  if (d.market) out.append(sec("Token", null, d.links?.length ? tokenLinks(d.links) : null, rows([["Holders", fmt(d.market.holders)], ["Trust lines", fmt(d.market.trustlines)], ["Supply", big(d.market.supply)], ["Market cap", `${big(d.market.mc_xrp, "XRP")} · ${usd(d.market.mc_usd)}`]]),
    d.description ? h("p", { class: "desc" }, d.description) : null));
  return out;
}

const ROLE_NAMES = { token_issuer: "Issuer", lp_provider: "LP provider", amm_account: "AMM account", regular_wallet: "Wallet" };
const OBJECT_NAMES = { Offer: "Open DEX offers", Escrow: "Escrows", Check: "Checks", PayChannel: "Payment channels", NFTokenOffer: "NFT offers", NFTokenPage: "NFT pages", SignerList: "Multi-signing", Ticket: "Tickets", DepositPreauth: "Deposit pre-auths", DID: "DID", Oracle: "Oracles" };
const human = (s) => String(s).replace(/_/g, " ").toLowerCase();
function showAccountCard(account, a) {
  if (!a) return;
  const copy = h("button", { class: "copy", type: "button", onclick: () => navigator.clipboard?.writeText(account).then(() => { copy.textContent = "copied"; }) }, "copy");
  const roles = a.intel ? Object.entries(a.intel.roles).filter(([, v]) => v >= 0.5).map(([k]) => ROLE_NAMES[k] || human(k)) : [];
  const lpXrp = a.positions.reduce((s, x) => s + (x.xrp || 0), 0), heldXrp = a.holdings.reduce((s, x) => s + (x.xrp || 0), 0);
  const act = a.activity;
  const kids = [
    h("div", { class: "c-head" }, h("h2", {}, a.blackholed ? lockIcon(20) : null, "Account", ...roles.map((r) => h("span", { class: "chip info" }, r)), a.blackholed ? h("span", { class: "chip gold" }, "blackholed") : null),
      h("p", { class: "c-sub" }, h("span", { class: "addr" }, account), copy), a.domain ? h("p", { class: "c-sub" }, `domain ${a.domain}`) : null),
    h("div", { class: "tiles" }, tile("XRP balance", big(a.xrp)), tile("LP value ≈", big(lpXrp, "XRP")), tile("Tokens value ≈", big(heldXrp, "XRP")), tile("Trust lines", `${fmt(a.lines)}${a.complete ? "" : "+"}`),
      tile("Last change", a.last_change ? ago(a.last_change.approx) : "–"), tile("NFTs", a.nfts ? `${fmt(a.nfts.count)}${a.nfts.more ? "+" : ""}` : "–"))
  ];
  const poolRow = (q, right, sub, onclick) => h("li", { onclick, title: q ? pairName(q) : "" }, pairIcons(q), h("span", {}, q ? pairName(q) : "?", q?.name ? h("small", { class: "muted" }, ` ${q.name}`) : null), h("span", { class: "k" }, right, sub ? h("small", {}, sub) : null));
  if (a.positions.length) kids.push(sec("LP positions", `${a.positions.length}`, h("ul", { class: "list" }, ...a.positions.map((x) => poolRow(poolOf(x.p), pct(x.share, 2), `≈ ${big(x.xrp)} XRP`, () => go({ type: "pool", id: x.p }))))));
  if (a.issued.length) kids.push(sec("Issued tokens", null, h("ul", { class: "list" }, ...a.issued.map((x) => { const q = x.p && poolOf(x.p); return h("li", { class: q ? "" : "static", onclick: q ? () => go({ type: "pool", id: q.id }) : null }, pairIcons(q), h("span", {}, x.code), h("span", { class: "k" }, `${fmt(x.holders)} lines`, h("small", {}, `${big(x.supply)} out`))); }))));
  if (a.holdings.length) kids.push(sec("Holdings", `${a.holdings_count} tokens${a.holdings_count > a.holdings.length ? `, largest ${a.holdings.length}` : ""}`, h("ul", { class: "list" }, ...a.holdings.map((x) => { const q = x.p && poolOf(x.p); return h("li", { class: q ? "" : "static", onclick: q ? () => go({ type: "pool", id: q.id }) : null }, pairIcons(q), h("span", {}, x.code), h("span", { class: "k" }, big(x.value), h("small", {}, x.xrp !== null ? `≈ ${big(x.xrp)} XRP` : "no pool price"))); }))));
  if (act) {
    if (act.txs.length) {
      kids.push(sec("Recent activity", `${act.txs.length} latest · ${Object.entries(act.types).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([t, n]) => `${n} ${t}`).join(", ")}`,
        h("ul", { class: "list" }, ...act.txs.slice(0, 12).map((t) => h("li", { class: t.peer ? "" : "static", onclick: t.peer ? () => go({ type: "account", id: t.peer }) : null, title: t.peer || "" },
          h("span", { class: "ph", style: `background:${t.ok ? "#2dd4bf" : "#f87171"}` }),
          h("span", {}, t.t, t.peer ? h("small", { class: "muted" }, ` ${short(t.peer)}`) : null),
          h("span", { class: "k" }, t.x ? h("span", { class: cls(t.x) }, `${t.x > 0 ? "+" : ""}${big(t.x)} XRP`) : "", h("small", {}, ago(t.at))))))));
      if (act.peers.length) kids.push(sec("Counterparties", `${act.peers.length}`, h("ul", { class: "list" }, ...act.peers.map((x) => {
        const q = poolOf(x.a);
        return h("li", { onclick: () => go(q ? { type: "pool", id: q.id } : { type: "account", id: x.a }) }, q ? pairIcons(q) : h("span", { class: "ph", style: "background:#2dd4bf" }),
          h("span", {}, q ? pairName(q) : h("code", {}, short(x.a))), h("span", { class: "k" }, `${x.n} tx`, h("small", {}, x.x ? `${x.x > 0 ? "+" : ""}${big(x.x)} XRP` : "")));
      }))));
    } else {
      kids.push(sec("Recent activity", null, h("p", { class: "verdict" }, `No transactions since ledger ${fmt(act.history_from)} (the history our node keeps).${a.last_change ? ` Last change: ledger ${fmt(a.last_change.ledger)}, about ${new Date(a.last_change.approx).toLocaleDateString()}.` : ""}`)));
    }
  }
  const objs = a.objects ? Object.entries(a.objects).filter(([k, v]) => k !== "more" && v) : [];
  if (objs.length) kids.push(sec("On the ledger", null, rows(objs.map(([k, v]) => [OBJECT_NAMES[k] || k, fmt(v)]))));
  if (a.intel) {
    const st = a.intel.style || {};
    kids.push(sec("Profile", "trading profile",
      ...Object.entries(a.intel.roles).map(([k, v]) => meter(ROLE_NAMES[k] || human(k), (v || 0) * 100, 100, fmt(v, 2), "#38bdf8")),
      rows([st.trading_style && ["Trading style", human(st.trading_style)], st.side_bias && ["Side bias", human(st.side_bias)], st.activity_state && ["Activity", human(st.activity_state)],
        st.concentration && ["Concentration", human(st.concentration)], st.self_trading && ["Self-trading pattern", human(st.self_trading)], a.intel.updated && ["Profile from", new Date(a.intel.updated).toLocaleDateString()]])));
  }
  kids.push(h("p", { class: "note" }, `Ledger ${fmt(a.ledger)}, XRP Ledger${act?.history_from ? ` (history from ledger ${fmt(act.history_from)})` : ""}. Trading profile: XRPL TOOLS hub. For information only.`));
  card(...kids);
}

// --- stats, search, filters -----------------------------------------------------------------------------------
function stats() {
  const list = view?.pools || [];
  $("st-pools").textContent = fmt(list.length);
  $("st-xrp").textContent = fmt(list.reduce((s, p) => s + (p.iou ? 0 : p.xrp), 0));
}
// --- search: pools by pair ("ARMY/DROP", "ARMY DROP", "ARMY-DROP", either order; "XRP ARMY"), token, name,
// issuer or pool address; any other r-address opens the account. A list with icons, keyboard and touch.
const tvlOf = (p) => (p.iou ? p.xrp * 2 : p.xrp);
/** Pools matching a query, best first. Pure apart from the pool lists. */
function searchPools(query, limit = 12) {
  const raw = query.trim();
  if (!raw) return [];
  const toks = raw.toLowerCase().split(/[\s/\-,|:]+/).filter(Boolean);
  const hit = (x, t) => (x === t ? 3 : x.startsWith(t) ? 1 : 0);
  const out = [];
  for (const p of [...pools, ...iouPools]) {
    const a = p.code.toLowerCase(), b = p.iou ? p.code2.toLowerCase() : "xrp";
    let score = 0;
    if (p.id === raw || p.issuer === raw || p.issuer2 === raw) score = 50;
    else if (toks.length >= 2) {
      const [x, y] = toks;
      score = 10 * Math.max(Math.min(hit(a, x), hit(b, y)), Math.min(hit(a, y), hit(b, x)));
    } else {
      const t = toks[0];
      score = a === t ? 30 : p.iou && b === t ? 24 : a.startsWith(t) ? 18 : p.iou && b.startsWith(t) ? 14 : p.name?.toLowerCase().includes(t) ? 8 : 0;
    }
    if (score) out.push([score, p]);
  }
  out.sort((m, n) => n[0] - m[0] || tvlOf(n[1]) - tvlOf(m[1]));
  return out.slice(0, limit).map(([, p]) => p);
}
const ROUTE_MAX = 10;
/** Every token with an XRP pool whose code is t (all issuers: several tokens share a code), largest pool first. */
const tokensByCode = (t) => [...byToken.values()].filter((p) => p.code.toLowerCase() === t).sort((a, b) => b.xrp - a.xrp);
/** The token/token pool that holds both tokens, if one is known. */
const directPool = (a, b) => [...iouPools, ...[...known.values()].filter((p) => p.iou)].find((p) => (p.issuer === a.issuer && p.cur === a.cur && p.issuer2 === b.issuer && p.cur2 === b.cur) || (p.issuer === b.issuer && p.cur === b.cur && p.issuer2 === a.issuer && p.cur2 === a.cur)) || null;
/**
 * Route swaps (Sprint 13): "A/B" without a pool that holds both. A code can belong to several tokens (other issuers),
 * so every combination is offered, the pair with the deeper XRP pools first; the XRP Ledger finds the route.
 * Combinations with a pool of their own are left out (search lists that pool). [] when nothing fits.
 */
function routesFor(query) {
  const toks = query.trim().toLowerCase().split(/[\s/\-,|:>]+/).filter(Boolean);
  if (toks.length !== 2 || toks.includes("xrp")) return [];
  const as = tokensByCode(toks[0]).slice(0, 12), bs = tokensByCode(toks[1]).slice(0, 12);
  const many = as.length > 1 || bs.length > 1, out = [];
  for (const a of as) for (const b of bs) if (a.id !== b.id && !directPool(a, b)) out.push({ give: a, get: b, many, size: Math.min(a.xrp, b.xrp) });
  return out.sort((x, y) => y.size - x.size).slice(0, ROUTE_MAX);
}
const routeId = (a, b) => `${a.id}>${b.id}`;
/** A token in a list: code, its name when it says more, and the issuer (needed when tokens share a code). */
const tokenLabel = (t) => `${t.code}${t.name && t.name.toLowerCase() !== t.code.toLowerCase() ? ` (${t.name})` : ""} by ${short(t.issuer)}`;
const maxRisk = (a, b) => (a.rk === undefined && b.rk === undefined ? undefined : Math.max(a.rk ?? 0, b.rk ?? 0));
let found = [], active = -1;
function closeResults() { $("search-results").hidden = true; $("search").setAttribute("aria-expanded", "false"); $("search").removeAttribute("aria-activedescendant"); active = -1; }
function pick(i) {
  const r = found[i];
  if (!r) return;
  closeResults();
  $("search").blur();
  if (r.account) { go({ type: "account", id: r.account }); return; }
  if (r.route) { $("search").value = `${r.route.give.code} → ${r.route.get.code}`; go({ type: "route", id: routeId(r.route.give, r.route.get) }); return; }
  $("search").value = pairName(r);
  go({ type: "pool", id: r.id });
}
function showResults() {
  const raw = $("search").value.trim();
  const list = $("search-results");
  if (!raw) { closeResults(); return; }
  found = searchPools(raw);
  if (isAddress(raw) && !found.some((p) => p.id === raw)) found.push({ account: raw });
  // Pools of exactly this pair first, then the routes (every combination of same-code tokens), then the rest.
  const rts = routesFor(raw).map((route) => ({ route }));
  if (rts.length) {
    const toks = raw.toLowerCase().split(/[\s/\-,|:>]+/).filter(Boolean);
    const exact = (p) => p.iou && [p.code.toLowerCase(), p.code2.toLowerCase()].sort().join("|") === [...toks].sort().join("|");
    found = [...found.filter(exact), ...rts, ...found.filter((p) => !exact(p))];
  }
  active = found.length ? 0 : -1;
  list.replaceChildren(...(found.length ? found.map((r, i) => r.route ? h("li", { id: `sr-${i}`, role: "option", class: "route", "aria-selected": String(i === active), onmousedown: (e) => { e.preventDefault(); pick(i); } },
    pairIcons({ iou: true, icon: r.route.give.icon, icon2: r.route.get.icon }, 22),
    h("span", {}, `Swap ${r.route.give.code} → ${r.route.get.code}`, ...(r.route.many
      ? [h("small", { title: `${r.route.give.code} by ${r.route.give.issuer}` }, `pay ${tokenLabel(r.route.give)}`), h("small", { title: `${r.route.get.code} by ${r.route.get.issuer}` }, `get ${tokenLabel(r.route.get)}`)]
      : [h("small", {}, "no direct pool · best route by the XRP Ledger")])),
    h("span", { class: "k" }, r.route.many ? `${big(r.route.size)} XRP` : "route", maxRisk(r.route.give, r.route.get) !== undefined ? h("span", { style: "margin-left:6px" }, shieldIcon(maxRisk(r.route.give, r.route.get), 13, r.route.give.rt || r.route.get.rt)) : null)) : h("li", { id: `sr-${i}`, role: "option", "aria-selected": String(i === active), onmousedown: (e) => { e.preventDefault(); pick(i); } },
    r.account ? h("span", { class: "ph", style: "width:22px;height:22px;background:#f472b6" }) : pairIcons(r, 22),
    r.account ? h("span", {}, "Open account", h("small", {}, r.account))
      : h("span", {}, pairName(r), h("small", {}, [r.name, r.iou ? "token/token pool" : null, `issuer ${short(r.issuer)}`].filter(Boolean).join(" · "))),
    r.account ? h("span", {}) : h("span", { class: "k" }, `${big(tvlOf(r))} XRP`, r.rk !== undefined ? h("span", { style: "margin-left:6px" }, shieldIcon(r.rk, 13, r.rt)) : null)))
    : [h("li", { class: "empty" }, "No pool found. Try a pair like ARMY/DROP, a token or an r-address.")]));
  list.hidden = false;
  $("search").setAttribute("aria-expanded", "true");
  if (active >= 0) $("search").setAttribute("aria-activedescendant", "sr-0");
}
function moveActive(d) {
  if (!found.length) return;
  active = (active + d + found.length) % found.length;
  for (const [i, li] of [...$("search-results").children].entries()) li.setAttribute("aria-selected", String(i === active));
  $("search").setAttribute("aria-activedescendant", `sr-${active}`);
  $(`sr-${active}`)?.scrollIntoView({ block: "nearest" });
}
$("search").addEventListener("input", showResults);
$("search").addEventListener("focus", () => { if ($("search").value.trim()) showResults(); });
$("search").addEventListener("blur", () => setTimeout(closeResults, 120));
$("search").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); if ($("search-results").hidden) showResults(); else moveActive(1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); moveActive(-1); }
  else if (e.key === "Enter") { e.preventDefault(); if ($("search-results").hidden) showResults(); pick(Math.max(0, active)); }
  else if (e.key === "Escape") closeResults();
});
$("filters-toggle").addEventListener("click", () => {
  const open = $("filters").classList.toggle("open");
  $("filters-toggle").setAttribute("aria-expanded", String(open));
});
$("min-xrp").addEventListener("change", (e) => { seq++; fitted = false; loadUniverse(Number(e.target.value)).catch(showError); });
$("show-lp").addEventListener("change", (e) => { showLp = e.target.checked; graph.nodeVisibility(graph.nodeVisibility()).linkVisibility(graph.linkVisibility()); });
$("color-by").addEventListener("change", (e) => { colorBy = e.target.value; graph.nodeColor(graph.nodeColor()).linkColor(graph.linkColor()); });
// Not reachable: say so and try again by itself (the first load, or after a change of the filter).
let retryTimer = null;
function showError(e) {
  $("st-src").textContent = `not available right now (${e.message}), trying again…`;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => loadUniverse(Number($("min-xrp").value)).catch(showError), 10_000);
}

// --- the short memory: which pools moved in the last 5 / 15 / 30 / 60 minutes (kept by the hub) ----------------
let memWindow = "15m", memSort = "vol", memShow = "pools", memWhales = false, memTimer = null;
const MEM_SORTS = { vol: (a, b) => b.vol - a.vol, in: (a, b) => b.net - a.net, out: (a, b) => a.net - b.net, n: (a, b) => b.n - a.n };
async function loadMemory() {
  clearTimeout(memTimer);
  memTimer = setTimeout(loadMemory, 10_000);
  if (memShow === "new") { await loadRadar(); memNew(); return; }
  if (memShow === "mine") { memMine(); return; }
  let m;
  try { m = await getJson(`${HUB}/activity?window=${memWindow}${memWhales ? "&whales=1" : ""}`); } catch (e) { $("mem-list").replaceChildren(h("li", { class: "static loading" }, `Not available: ${e.message}`)); return; }
  $("mem-sum").textContent = `${fmt(m.trades)} trades in ${fmt(m.pools)} pools · ${big(m.volume, "XRP")}`;
  $("mem-note").textContent = `Kept by the hub since ${new Date(m.memory_since).toLocaleTimeString()}. Click a pool to open it.`;
  $("mem-sort").hidden = memShow === "flows";
  if (memShow === "flows") { memFlows(m); return; }
  if (memShow === "new") { memNew(); return; }
  if (memShow === "score") { memScore(); return; }
  if (memWhales) { memWhaleList(m); return; }
  const top = [...m.top].sort(MEM_SORTS[memSort]).slice(0, 14);
  const maxVol = Math.max(1, ...top.map((r) => r.vol));
  $("mem-list").replaceChildren(...(top.length ? top.map((r) => {
    const q = poolOf(r.p);
    return h("li", { onclick: () => go({ type: "pool", id: r.p }), title: `${r.n} trades · in ${big(r.in)} XRP · out ${big(r.out)} XRP · last ${ago(r.last)}` },
      pairIcons(q, 18),
      h("span", {}, r.c || (q ? pairName(q) : short(r.p)), h("small", { class: "muted" }, ` ${r.n}×`),
        h("span", { class: "bar-in" }, h("b", { style: `width:${(100 * r.in) / maxVol}%` }), h("i", { style: `width:${(100 * r.out) / maxVol}%` }))),
      h("span", { class: "k" }, h("span", { class: cls(r.net) }, `${r.net > 0 ? "+" : ""}${big(r.net)}`), h("small", {}, `${big(r.vol)} vol`)));
  }) : [h("li", { class: "static loading" }, "No trades in this window yet")]));
}
/** The token/token pool of the tokens of two XRP pools, or null. */
function iouBetween(a, b) {
  const k1 = `${a.issuer}:${a.cur}`, k2 = `${b.issuer}:${b.cur}`;
  return (iouPools || []).find((q) => q && ((`${q.issuer}:${q.cur}` === k1 && `${q.issuer2}:${q.cur2}` === k2) || (`${q.issuer}:${q.cur}` === k2 && `${q.issuer2}:${q.cur2}` === k1))) || null;
}
function memFlows(m) {
  const list = (m.flows || []).slice(0, 14);
  const maxX = Math.max(1, ...list.map((r) => r.x));
  $("mem-sum").textContent = `${fmt(list.length)} pool pair${list.length === 1 ? "" : "s"} · ${big(list.reduce((s, r) => s + r.x, 0), "XRP")} rotated`;
  $("mem-list").replaceChildren(...(list.length ? list.map((r) => {
    const a = poolOf(r.from), b = poolOf(r.to);
    // The icons open the token/token pool of the two tokens (when there is one), each name its own XRP pool.
    const pair = a && b ? iouBetween(a, b) : null;
    const open = (id) => (e) => { e.stopPropagation(); go({ type: "pool", id }); };
    const name = (text, id) => h("span", { class: "flow-name", role: "link", tabindex: "0", title: `XRP/${text} pool`, onclick: open(id), onkeydown: (e) => { if (e.key === "Enter") open(id)(e); } }, text);
    return h("li", { class: "flow-row", onclick: () => go({ type: "pool", id: pair?.id || r.to }), title: `${r.n} moves by ${r.accounts} account${r.accounts > 1 ? "s" : ""} · last ${ago(r.last)}` },
      h("span", { class: "flow-icons", title: pair ? `${pairName(pair)} pool` : `No ${r.cf}/${r.ct} pool: opens XRP/${r.ct}` }, pairIcons(a, 16), pairIcons(b, 16)),
      h("span", {}, name(r.cf, r.from), h("span", { class: "arrow" }, "→"), name(r.ct, r.to), h("small", { class: "muted" }, ` ${r.accounts} acc.`),
        h("span", { class: "bar-in" }, h("b", { style: `width:${(100 * r.x) / maxX}%;background:#fbbf24` }))),
      h("span", { class: "k" }, big(r.x), h("small", {}, `${r.n}×`)));
  }) : [h("li", { class: "static loading" }, "No rotation in this window yet")]));
  $("mem-note").textContent = "Money flow: an account sells one token and buys another within 10 minutes. Icons: the pool of both tokens (if there is one). Names: each token's XRP pool.";
}
$("mem-show").addEventListener("change", (e) => { memShow = e.target.value; loadMemory(); });

// My XRPL in the ledger brain: live trades in the user's pools and the user's own trades, since this page opened
// (the hello replays the last few). Kept in this page only.
const myFeed = [], mySeen = new Set();
let myRender = null;
function noteMine(t) {
  if (!WALLET || !(t.a === WALLET || (mine && mine.ids.has(t.p)))) return;
  const key = `${t.l || ""}|${t.p}|${t.x}|${t.t || ""}|${t.a || ""}`; // the hello replays recent trades after a reconnect
  if (mySeen.has(key)) return;
  mySeen.add(key);
  if (mySeen.size > 400) mySeen.delete(mySeen.values().next().value);
  myFeed.unshift({ ...t, at: t.at || Date.now() });
  if (myFeed.length > 40) myFeed.length = 40;
  if (t.a === WALLET) refreshMineSoon(); // a trade made elsewhere (Xaman, another app) also refreshes My XRPL
  if (memShow === "mine" && !myRender) myRender = setTimeout(() => { myRender = null; memMine(); }, 400);
}
function memMine() {
  $("mem-sort").hidden = true;
  if (!mine) { $("mem-sum").textContent = "My XRPL"; $("mem-list").replaceChildren(h("li", { class: "static loading" }, mineError ? `Your account could not be read (${mineError}).` : "Loading your account…")); return; }
  const own = myFeed.filter((t) => t.a === WALLET).length;
  $("mem-sum").textContent = `${fmt(mine.ids.size)} pools of yours · ${fmt(myFeed.length)} trades seen · ${fmt(own)} by you`;
  $("mem-list").replaceChildren(...(myFeed.length ? myFeed.map((t) => {
    const q = poolOf(t.p), you = t.a === WALLET;
    return h("li", { class: you ? "my-trade" : "", onclick: () => { if (q) go({ type: "pool", id: t.p }); }, title: `${t.t || "tx"} · ${ago(new Date(t.at).toISOString())}${t.a && !you ? ` · by ${short(t.a)}` : ""}` },
      pairIcons(q, 18),
      h("span", {}, t.c || (q ? pairName(q) : short(t.p)), h("small", { class: "muted" }, ` ${t.t || "tx"}`),
        you ? h("span", { class: "chip my" }, "you") : null, t.w ? h("span", { class: "chip whale" }, t.h ? "heavy trader" : "whale") : null),
      h("span", { class: "k" }, h("span", { class: cls(t.x) }, `${t.x > 0 ? "+" : "−"}${big(Math.abs(t.x))}`), h("small", {}, ago(new Date(t.at).toISOString()))));
  }) : [h("li", { class: "static loading" }, "No trades in your pools since this page opened. They appear here live.")]));
  $("mem-note").textContent = "My pools: every trade in a pool where you hold liquidity or tokens, and your own trades, live since this page opened. Kept in this page only.";
}

// --- new-pool radar: pools created on the ledger since the hub started, as new stars at the edge -----------------
let radar = [];
function addNewPool(r, live) {
  if (poolOf(r.id) && !poolOf(r.id).isNew) return; // already in the list (the hub has it)
  const p = Object.assign(poolOf(r.id) || {}, { id: r.id, cur: r.cur, issuer: r.issuer, code: r.code, xrp: r.xrp ?? r.xrp0 ?? 0, icon: null, isNew: true, createdAt: r.at,
    ...(r.iou ? { iou: true, cur2: r.cur2, issuer2: r.issuer2, code2: r.code2, icon2: null } : {}) });
  known.set(p.id, p);
  if (!universe || universe.nodeOf.has(p.id)) return;
  const u = Math.random() * 2 * Math.PI, v = Math.acos(2 * Math.random() - 1), R = 560;
  const node = { id: p.id, kind: "pool", pool: p, x: R * Math.sin(v) * Math.cos(u), y: R * Math.sin(v) * Math.sin(u), z: R * Math.cos(v) };
  // Node objects, not ids: the graph may still hold these arrays when the view changes (the ?pool= link opens a pool
  // right after the universe), and a line by id that it never resolved throws "node not found" and stops the layout.
  const link = { source: universe.sun, target: node, kind: "liq", pool: p };
  universe.nodes.push(node); universe.links.push(link); universe.nodeOf.set(p.id, node); universe.linkOf.set(p.id, link); universe.pools.push(p);
  if (view?.mode === "universe") { graph.graphData({ nodes: universe.nodes, links: universe.links }); view.pools = universe.pools; }
  if (live) setTimeout(() => addPulse({ p: p.id, x: 1 }), 600);
}
async function loadRadar() {
  try { radar = (await getJson(`${HUB}/radar`)).pools; } catch { return; }
  for (const r of radar) addNewPool(r, false);
}
function memScore() {
  $("mem-sort").hidden = true;
  const list = [...pools, ...iouPools].filter((p) => p.sc !== undefined).sort((a, b) => b.sc - a.sc || b.xrp - a.xrp);
  $("mem-sum").textContent = `${fmt(list.length)} pools with a score`;
  $("mem-list").replaceChildren(...list.slice(0, 40).map((p, i) => h("li", { onclick: () => go({ type: "pool", id: p.id }), title: `health ${fmt(p.h ?? null)} · ${p.rk !== undefined ? RISK[p.rk].name : "–"} risk · ${big(p.iou ? p.xrp * 2 : p.xrp)} XRP` },
    pairIcons(p, 18),
    h("span", {}, h("small", { class: "muted" }, `${i + 1}. `), pairName(p), h("span", { class: "bar-in" }, h("b", { style: `width:${p.sc}%;background:${healthColor(p.sc)}` }))),
    h("span", { class: "k" }, fmt(p.sc), h("small", {}, big(p.iou ? p.xrp * 2 : p.xrp))))));
  $("mem-note").textContent = "Pool score 0–100: health 40 %, risk shield 35 % (concentration, locked LP, issuer settings), liquidity 25 % (log scale, 100 XRP to 1 M XRP).";
}
function memNew() {
  $("mem-sort").hidden = true;
  const listed = radar.filter((r) => r.listed_after_min !== null);
  const avg = listed.length ? Math.round(listed.reduce((s, r) => s + r.listed_after_min, 0) / listed.length) : null;
  $("mem-sum").textContent = `${fmt(radar.length)} new pools · ${fmt(listed.length)} listed${avg !== null ? `, after ${fmt(avg)} min on average` : ""}`;
  $("mem-list").replaceChildren(...(radar.length ? radar.slice(0, 30).map((r) => h("li", { onclick: () => go({ type: "pool", id: r.id }), title: `created ${ago(r.at)} by ${short(r.creator)} · fee ${fmt(r.fee, 3)} % · ${r.trades} trades in the first hour` },
    h("span", { class: "ph", style: "background:#fde68a" }),
    h("span", {}, r.iou ? `${r.code}/${r.code2}` : `XRP/${r.code}`, h("small", { class: "muted" }, ` ${ago(r.at)}`), h("br", {}),
      h("small", { class: r.listed_after_min === null ? "down" : "muted" }, r.listed_after_min === null ? "not listed yet" : `listed after ${fmt(r.listed_after_min)} min`),
      h("small", { class: "muted" }, ` · ${fmt(r.depositors)} depositor${r.depositors === 1 ? "" : "s"}`)),
    h("span", { class: "k" }, r.xrp !== null ? `${big(r.xrp)} XRP` : "token/token", r.xrp0 !== null ? h("small", {}, `start ${big(r.xrp0)}`) : null)))
    : [h("li", { class: "static loading" }, "No new pools since the hub started")]));
  $("mem-note").textContent = "New pools: created on the ledger (live), followed for their first hour. \"Listed after\" shows how fast the hub's analytics picked them up.";
}

$("mem-whales").addEventListener("change", (e) => { memWhales = e.target.checked; loadMemory(); });
function memWhaleList(m) {
  $("mem-sort").hidden = true;
  const list = (m.whales || []).slice(0, 20);
  $("mem-sum").textContent = `${fmt(m.trades)} whale moves in ${fmt(m.pools)} pools · ${big(m.volume, "XRP")}`;
  $("mem-list").replaceChildren(...(list.length ? list.map((w) => {
    const q = poolOf(w.p);
    return h("li", { onclick: () => go({ type: "pool", id: w.p }), title: `${w.t} · ${ago(w.at)} · click for the pool` },
      pairIcons(q, 18),
      h("span", {}, w.c || short(w.p), h("small", { class: "muted" }, ` ${ago(w.at)}`), h("br", {}),
        w.a ? h("button", { class: "linkish", onclick: (e) => { e.stopPropagation(); go({ type: "account", id: w.a }); } }, short(w.a)) : null,
        w.h ? h("span", { class: "chip whale", style: "margin-left:5px", title: "The trading profile labels this account a heavy trader" }, "heavy trader") : null,
        w.s ? h("span", { class: "chip mid", style: "margin-left:5px", title: "Trading profile: this account likely trades with itself" }, "likely self-trading") : null),
      h("span", { class: "k" }, h("span", { class: cls(w.x) }, `${w.x > 0 ? "+" : "−"}${big(Math.abs(w.x))}`), h("small", {}, w.x > 0 ? "into pool" : "out of pool")));
  }) : [h("li", { class: "static loading" }, "No whale moves in this window yet")]));
  $("mem-note").textContent = "Whale moves: at least 5,000 XRP, or at least 10 % of the pool (from 100 XRP), or from 100 XRP by an account labelled a heavy trader. Labels come from the hub's trading profiles. Click the address for the account.";
}
for (const b of document.querySelectorAll("#mem-windows button")) b.addEventListener("click", () => {
  memWindow = b.dataset.w;
  for (const x of document.querySelectorAll("#mem-windows button")) x.setAttribute("aria-pressed", String(x === b));
  loadMemory();
});
$("mem-sort").addEventListener("change", (e) => { memSort = e.target.value; loadMemory(); });
$("mem-toggle").addEventListener("click", () => { const p = $("memory"); p.classList.toggle("closed"); $("mem-toggle").setAttribute("aria-expanded", String(!p.classList.contains("closed"))); });

// --- live trades (Server-Sent Events from the hub; the node sends whole ledgers, the sparks are spread out) ------
let txCount = 0, pace = 3500, lastBatch = 0, releaseTimer = null, flare = 0;
const queue = [];
function connect() {
  const es = new EventSource(`${HUB}/live`);
  es.onopen = () => $("st-live").classList.add("on");
  es.onerror = () => $("st-live").classList.remove("on");
  es.addEventListener("hello", (ev) => { for (const t of JSON.parse(ev.data).recent.slice(-8)) feedRow(t); });
  es.addEventListener("trades", (ev) => {
    const now = performance.now();
    if (lastBatch) pace = Math.min(6000, Math.max(1500, 0.7 * pace + 0.3 * (now - lastBatch)));
    lastBatch = now;
    queue.push(...JSON.parse(ev.data));
    if (queue.length > 400) queue.splice(0, queue.length - 400);
    if (!releaseTimer) release();
  });
  es.addEventListener("flows", (ev) => { for (const f of JSON.parse(ev.data)) addArc(f); });
  es.addEventListener("newpool", (ev) => { for (const p of JSON.parse(ev.data)) addNewPool(p, true); if (memShow === "new") loadMemory(); });
}
function release() {
  const t = queue.shift();
  if (!t) { releaseTimer = null; return; }
  onTrade(t);
  releaseTimer = setTimeout(release, Math.max(25, (pace * 0.85) / (queue.length + 1)));
}
function onTrade(t) {
  const p = poolOf(t.p);
  if (p && !p.iou) p.xrp = Math.max(0, p.xrp + t.x);
  txCount += 1;
  $("st-tx").textContent = fmt(txCount);
  feedRow(t);
  const size = Math.abs(t.x);
  flare = Math.min(1, flare + 0.15 + Math.min(0.6, Math.log10(1 + size) * 0.12)); // the sun lights up with every trade
  if (t.w) addPulse(t);
  const link = p && view?.linkOf.get(p.id);
  if (!link || reduceMotion) return;
  link._pw = Math.min(14, 1.5 + Math.log10(1 + size) * 2.6);
  link._pc = t.x > 0 ? "#6ee7b7" : "#fca5a5";
  link._ps = 0.025 + Math.min(0.02, Math.log10(1 + size) * 0.004);
  graph.emitParticle(link);
  if (size > 1000) setTimeout(() => graph.emitParticle(link), 90);
  if (size > 10000) setTimeout(() => graph.emitParticle(link), 180);
}
function feedRow(t) {
  noteMine(t);
  const feed = $("feed"), size = Math.abs(t.x);
  const row = h("li", { onclick: () => { if (poolOf(t.p)) go({ type: "pool", id: t.p }); } },
    h("span", {}, `${t.c || short(t.p)} · ${t.t || "tx"}`, t.w ? h("span", { class: "chip whale", style: "margin-left:5px" }, t.h ? "heavy trader" : "whale") : null),
    h("span", { class: t.x > 0 ? "in" : "out" }, `${t.x > 0 ? "+" : "−"}${size < 0.01 ? "<0.01" : fmt(size, size < 10 ? 2 : 0)} XRP`));
  feed.prepend(row);
  while (feed.children.length > 8) feed.lastChild.remove();
}

// --- overlays: the XRP sun, icons with pair labels, locks ---------------------------------------------------------
// Icons and the sun are drawn exactly over their sphere (same size on screen), so no sphere edge shows around them.
// Universe: icons on the 30 largest pools, icon + pair on pools near the camera. Focus: every pool.
const MAX_TAGS = 80, NEAR = 420;
const tagLayer = $("tags"), tagSpare = [], tagFor = new Map(), lockFor = new Map();
let top30 = new Set(), topFor = null;
const sunEl = h("div", { class: "sun" }, h("div", { class: "corona" }), h("div", { class: "ring" }), h("div", { class: "flare" }),
  svg("svg", { viewBox: "-20 -20 440 400", class: "mark", "aria-hidden": "true" }, svg("path", { d: XRP_MARK })));
tagLayer.append(sunEl);
const myEl = h("div", { class: "myplanet", style: "display:none" }, h("span", { class: "ring" }), h("span", { class: "lbl" }, "My XRPL"));
tagLayer.append(myEl);
const pickEl = h("div", { class: "pickplanet", style: "display:none" }, h("span", { class: "ring" }));
tagLayer.append(pickEl);
function tagEl(p) {
  let el = tagFor.get(p);
  if (el) return el;
  el = tagSpare.pop() || document.createElement("div");
  el.className = "tag";
  el.replaceChildren();
  el._icon = null;
  if (p.icon || p.icon2) {
    const box = document.createElement("span");
    box.className = p.iou ? "ico two" : "ico";
    for (const f of p.iou ? [p.icon, p.icon2] : [p.icon]) {
      const img = new Image(); img.decoding = "async"; img.alt = "";
      img.onerror = () => { img.removeAttribute("src"); img.className = "none"; }; // a missing icon: a plain disc, not a broken image
      if (f) img.src = iconFile(f); else img.className = "none";
      box.append(img);
    }
    el.append(box); el._icon = box;
  }
  // glow only when a gap is still there after the pool's trading fee
  if (p.gap !== undefined && gapWords(p.gap, p.fee).net > 0 && el._icon) el._icon.classList.add(p.gap > 0 ? "gap-up" : "gap-down");
  el._shield = null;
  if (p.rk !== undefined) {
    const b = document.createElement("span");
    b.className = "badge"; b.append(shieldIcon(p.rk, 14, p.rt));
    (el._icon || el).append(b); el._shield = b;
  }
  if (p.ft) {
    const ring = document.createElement("span"); ring.className = "ft-ring"; ring.setAttribute("aria-hidden", "true");
    (el._icon || el).append(ring);
    el.title = p.ft === 2 ? `Featured (paid promotion${p.fl > 1 ? `, level ${p.fl}` : ""})` : "Featured: the pool of xrpl.army";
  } else el.removeAttribute("title");
  const t = document.createElement("span"); t.className = "lbl"; t.textContent = `${p.isNew ? "NEW · " : ""}${p.ft ? `${featMark(p)} ` : ""}${pairName(p)}`; el.append(t);
  if (p.isNew) el.classList.add("new");
  el.classList.toggle("mine", isMine(p));
  el.classList.toggle("featured", !!p.ft);
  el.classList.toggle("crown", p.ft === 2 && p.fl > 1); // level 2 and up: gold ring, bigger, brighter
  el.classList.toggle("crown-hi", p.ft === 2 && p.fl > 2);
  tagLayer.append(el); tagFor.set(p, el);
  return el;
}
function clearTags() {
  for (const [p, el] of tagFor) { el.remove(); tagFor.delete(p); tagSpare.push(el); }
  for (const [n, el] of lockFor) { el.remove(); lockFor.delete(n); }
}
function screenOf(n, cam, fwd, rx, ry, rz) {
  if (n.x === undefined) return null;
  if ((n.x - cam.x) * fwd.x + (n.y - cam.y) * fwd.y + (n.z - cam.z) * fwd.z <= 0) return null; // behind the camera
  const s = graph.graph2ScreenCoords(n.x, n.y, n.z);
  const r = Math.cbrt(valOf(n)) * REL;
  const e = graph.graph2ScreenCoords(n.x + rx * r, n.y + ry * r, n.z + rz * r);
  return { s, rs: Math.hypot(e.x - s.x, e.y - s.y), d: Math.hypot(n.x - cam.x, n.y - cam.y, n.z - cam.z) };
}
function drawTags() {
  requestAnimationFrame(drawTags);
  if (!view) return;
  if (topFor !== view.pools) { topFor = view.pools; top30 = new Set([...view.pools].sort((a, b) => b.xrp - a.xrp).slice(0, 30)); }
  const focus = view.mode !== "universe";
  const camera = graph.camera(), cam = camera.position, w = innerWidth, hh = innerHeight;
  const fwd = camera.getWorldDirection(cam.clone());
  const m = camera.matrixWorld.elements, rx = m[0], ry = m[1], rz = m[2]; // camera's right vector: on-screen radius
  const onScreen = (s, pad = 60) => s.x > -pad && s.y > -pad && s.x < w + pad && s.y < hh + pad;

  // the sun
  flare *= 0.965;
  const sp = view.sun && screenOf(view.sun, cam, fwd, rx, ry, rz);
  if (sp && onScreen(sp.s, sp.rs * 3)) {
    const size = Math.max(14, 2 * sp.rs + 4);
    sunEl.style.display = "";
    sunEl.style.width = sunEl.style.height = `${size}px`;
    sunEl.style.transform = `translate(${(sp.s.x - size / 2).toFixed(1)}px, ${(sp.s.y - size / 2).toFixed(1)}px)`;
    sunEl.style.setProperty("--flare", flare.toFixed(3));
  } else sunEl.style.display = "none";

  // My XRPL: a ring and a label on the wallet's planet
  const mn = !focus && universe?.mineNode;
  const mp = mn && screenOf(mn, cam, fwd, rx, ry, rz);
  if (mp && onScreen(mp.s)) {
    const size = Math.max(18, 2 * mp.rs + 6);
    myEl.style.display = "";
    myEl.style.setProperty("--s", `${size}px`);
    myEl.style.transform = `translate(${(mp.s.x - size / 2).toFixed(1)}px, ${(mp.s.y - size / 2).toFixed(1)}px)`;
  } else myEl.style.display = "none";

  // the pool a link picked: a ring on the main universe while its card is open
  const pn = !focus && picked && universe?.nodeOf.get(picked);
  const pp = pn && screenOf(pn, cam, fwd, rx, ry, rz);
  if (pp && onScreen(pp.s)) {
    const size = Math.max(18, 2 * pp.rs + 6);
    pickEl.style.display = "";
    pickEl.style.setProperty("--s", `${size}px`);
    pickEl.style.transform = `translate(${(pp.s.x - size / 2).toFixed(1)}px, ${(pp.s.y - size / 2).toFixed(1)}px)`;
  } else pickEl.style.display = "none";

  const cand = [];
  for (const p of view.pools) {
    const n = view.nodeOf.get(p.id);
    if (!n || n.x === undefined) continue;
    const d = Math.hypot(n.x - cam.x, n.y - cam.y, n.z - cam.z);
    if (onlyMine && !focus && !isMine(p)) continue;
    if (!focus && d > NEAR && !top30.has(p) && !isMine(p) && !p.ft) continue;
    const o = screenOf(n, cam, fwd, rx, ry, rz);
    if (!o || !onScreen(o.s)) continue;
    cand.push({ p, ...o });
  }
  cand.sort((a, b) => (b.p.ft ? 1 + (b.p.fl || 0) : 0) - (a.p.ft ? 1 + (a.p.fl || 0) : 0) || a.d - b.d); // featured first, so the tag limit never drops them
  const keep = new Set();
  for (const { p, d, s, rs } of cand.slice(0, MAX_TAGS)) {
    const el = tagEl(p);
    keep.add(p);
    const near = focus || d <= NEAR;
    el.classList.toggle("far", !near);
    el.style.opacity = focus ? "1" : near ? String(Math.min(1, 1.4 - d / NEAR)) : "0.9";
    if (el._icon) {
      const size = Math.min(3 * Math.max(w, hh), Math.max(12, 2 * rs + 3)); // always covers the sphere, also close up (no coloured rim)
      el._icon.style.setProperty("--s", `${size}px`);
      if (el._shield) el._shield.style.display = size >= 15 ? "" : "none"; // too small to read on tiny planets
      el.style.transform = `translate(${(s.x - size / 2).toFixed(1)}px, ${(s.y - size / 2).toFixed(1)}px)`;
    } else {
      el.style.transform = `translate(${(s.x + rs + 4).toFixed(1)}px, ${(s.y - 10).toFixed(1)}px)`;
    }
  }
  for (const [p, el] of tagFor) if (!keep.has(p)) { el.remove(); tagFor.delete(p); tagSpare.push(el); }

  // locks on blackholed accounts (LP holders in a pool view, the account itself in an account view)
  const locked = focus ? graph.graphData().nodes.filter((n) => n.locked) : [];
  const seen = new Set();
  for (const n of locked) {
    const o = screenOf(n, cam, fwd, rx, ry, rz);
    if (!o || !onScreen(o.s)) continue;
    let el = lockFor.get(n);
    if (!el) { el = h("div", { class: "lockmark" }, lockIcon(12)); tagLayer.append(el); lockFor.set(n, el); }
    const k = Math.max(10, Math.min(22, o.rs * 0.9));
    el.style.width = el.style.height = `${k + 6}px`;
    el.firstChild.setAttribute("width", k); el.firstChild.setAttribute("height", k);
    el.style.transform = `translate(${(o.s.x + o.rs * 0.55).toFixed(1)}px, ${(o.s.y - o.rs * 0.55 - k).toFixed(1)}px)`;
    seen.add(n);
  }
  for (const [n, el] of lockFor) if (!seen.has(n)) { el.remove(); lockFor.delete(n); }
  drawArcs(cam, fwd, rx, ry, rz);
  drawPulses(cam, fwd, rx, ry, rz);
}

// --- whale pulses: a ring that grows around the planet of a whale move ------------------------------------------
const PULSE_LIFE = 2600, pulses = [];
function addPulse(t) {
  if (reduceMotion || document.hidden || pulses.length > 12) return;
  const el = h("div", { class: `pulse${t.x < 0 ? " out" : ""}` });
  tagLayer.append(el);
  pulses.push({ p: t.p, el, born: performance.now() });
}
function drawPulses(cam, fwd, rx, ry, rz) {
  const now = performance.now();
  for (let i = pulses.length - 1; i >= 0; i--) {
    const q = pulses[i], age = (now - q.born) / PULSE_LIFE;
    const n = view?.nodeOf.get(q.p), o = n && screenOf(n, cam, fwd, rx, ry, rz);
    if (age >= 1) { q.el.remove(); pulses.splice(i, 1); continue; }
    if (!o) { q.el.style.display = "none"; continue; }
    const size = Math.max(16, 2 * o.rs) * (1 + 2.2 * age);
    q.el.style.display = "";
    q.el.style.width = q.el.style.height = `${size}px`;
    q.el.style.transform = `translate(${(o.s.x - size / 2).toFixed(1)}px, ${(o.s.y - size / 2).toFixed(1)}px)`;
    q.el.style.opacity = String(1 - age);
  }
}

// --- money flow arcs: from the pool an account left to the pool it went to (overlay, follows the camera) ---------
const ARC_LIFE = 7000, MAX_ARCS = 40;
let showFlow = true, arcSeq = 0;
const arcs = [];
const flowLayer = svg("svg", { class: "flow-layer" }, svg("defs", {}));
tagLayer.prepend(flowLayer);
$("show-flow").addEventListener("change", (e) => { showFlow = e.target.checked; if (!showFlow) for (const a of arcs.splice(0)) a.g.remove(); });
function addArc(f) {
  if (!showFlow || reduceMotion || document.hidden) return;
  if (arcs.length >= MAX_ARCS) arcs.shift().g.remove();
  const id = `fg${arcSeq++}`;
  const grad = svg("linearGradient", { id, gradientUnits: "userSpaceOnUse" },
    svg("stop", { offset: "0", "stop-color": "#f87171" }), svg("stop", { offset: "1", "stop-color": "#34d399" }));
  const w = Math.min(5, 0.8 + Math.log10(1 + f.x) * 0.9);
  const path = svg("path", { fill: "none", stroke: `url(#${id})`, "stroke-width": w, "stroke-linecap": "round" });
  const dot = svg("circle", { r: w + 1.2, fill: "#fde68a" });
  const label = f.x >= 50 ? svg("text", { "text-anchor": "middle" }, `${f.cf} → ${f.ct} · ${big(f.x)} XRP`) : null;
  const g = svg("g", {}, path, dot, ...(label ? [label] : []));
  flowLayer.firstChild.append(grad); flowLayer.append(g);
  arcs.push({ ...f, born: performance.now(), g, grad, path, dot, label });
}
function drawArcs(cam, fwd, rx, ry, rz) {
  const now = performance.now();
  for (let i = arcs.length - 1; i >= 0; i--) {
    const a = arcs[i], age = (now - a.born) / ARC_LIFE;
    if (age >= 1) { a.g.remove(); a.grad.remove(); arcs.splice(i, 1); continue; }
    const na = view?.nodeOf.get(a.from), nb = view?.nodeOf.get(a.to);
    const pa = na && screenOf(na, cam, fwd, rx, ry, rz), pb = nb && screenOf(nb, cam, fwd, rx, ry, rz);
    if (!pa || !pb) { a.g.style.display = "none"; continue; }
    a.g.style.display = "";
    const A = pa.s, B = pb.s, dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1;
    const C = { x: (A.x + B.x) / 2 - (dy / len) * len * 0.28, y: (A.y + B.y) / 2 + (dx / len) * len * 0.28 }; // bend to one side
    a.path.setAttribute("d", `M${A.x.toFixed(1)},${A.y.toFixed(1)} Q${C.x.toFixed(1)},${C.y.toFixed(1)} ${B.x.toFixed(1)},${B.y.toFixed(1)}`);
    for (const [k, v] of [["x1", A.x], ["y1", A.y], ["x2", B.x], ["y2", B.y]]) a.grad.setAttribute(k, v.toFixed(1));
    const t = Math.min(1, age * 1.6), u = 1 - t; // the comet runs in the first 60 % of the arc's life
    a.dot.setAttribute("cx", (u * u * A.x + 2 * u * t * C.x + t * t * B.x).toFixed(1));
    a.dot.setAttribute("cy", (u * u * A.y + 2 * u * t * C.y + t * t * B.y).toFixed(1));
    a.dot.style.opacity = t >= 1 ? "0" : "1";
    if (a.label) { a.label.setAttribute("x", C.x.toFixed(1)); a.label.setAttribute("y", (C.y - 6).toFixed(1)); }
    a.g.style.opacity = String(age < 0.1 ? age * 10 : age > 0.7 ? (1 - age) / 0.3 : 1);
  }
}

// --- time machine: the last 24 hours of the universe (hub frames every 30 minutes) ------------------------------
let tm = null, tmTimer = null;
function tmShow(i) {
  if (!tm || view?.mode !== "universe") return;
  replayOn = true; document.body.classList.add("replay");
  let total = 0;
  for (const n of universe.nodes) {
    if (n.kind !== "pool" || n.pool.iou) continue;
    const row = tm.pools[n.pool.id];
    n.rx = row ? row[i] : 0;
    total += n.rx;
  }
  graph.nodeVal(graph.nodeVal()).nodeVisibility(graph.nodeVisibility()).linkVisibility(graph.linkVisibility());
  const t = new Date(tm.t[i]);
  $("tm-time").textContent = `${t.toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit" })} · ${big(total, "XRP")}`;
  $("tm-range").value = String(i);
}
function tmLive() {
  clearInterval(tmTimer); tmTimer = null; $("tm-play").textContent = "▶";
  replayOn = false; document.body.classList.remove("replay");
  for (const n of universe?.nodes || []) delete n.rx;
  graph.nodeVal(graph.nodeVal()).nodeVisibility(graph.nodeVisibility()).linkVisibility(graph.linkVisibility());
  $("tm-ctl").hidden = true; $("tm-open").hidden = false; $("tm-note").textContent = "";
}
$("tm-open").addEventListener("click", async () => {
  $("tm-note").textContent = "loading…";
  try { tm = await getJson(`${HUB}/history?min_xrp=${$("min-xrp").value}&step=30`); } catch (e) { $("tm-note").textContent = `not available: ${e.message}`; return; }
  if (tm.t.length < 2) { $("tm-note").textContent = `The hub collects a frame every 10 minutes since ${tm.t[0] ? new Date(tm.t[0]).toLocaleTimeString() : "its start"}; the replay fills up over 24 hours.`; return; }
  if (view?.mode !== "universe") showUniverse(false);
  $("tm-open").hidden = true; $("tm-ctl").hidden = false;
  $("tm-range").max = String(tm.t.length - 1);
  $("tm-note").textContent = `${fmt((tm.t[tm.t.length - 1] - tm.t[0]) / 3600000, 1)} h recorded`;
  tmShow(0);
});
$("tm-range").addEventListener("input", (e) => tmShow(Number(e.target.value)));
$("tm-live").addEventListener("click", tmLive);
$("tm-play").addEventListener("click", () => {
  if (tmTimer) { clearInterval(tmTimer); tmTimer = null; $("tm-play").textContent = "▶"; return; }
  $("tm-play").textContent = "❚❚";
  let i = Number($("tm-range").value);
  if (i >= tm.t.length - 1) i = -1;
  tmTimer = setInterval(() => {
    i += 1;
    if (i >= tm.t.length) { clearInterval(tmTimer); tmTimer = null; $("tm-play").textContent = "▶"; return; }
    tmShow(i);
  }, reduceMotion ? 900 : 350);
});

// --- mobile: pool details and ledger brain as sidebars; one open at a time, the same toggle closes it ------------
const mobile = matchMedia("(max-width: 700px)");
function syncToggles() {
  const cardOpen = !$("card").hidden, memOpen = $("memory").classList.contains("m-open");
  $("m-card").setAttribute("aria-expanded", String(cardOpen));
  $("m-mem").setAttribute("aria-expanded", String(memOpen));
}
function openPanel(which) {
  const mem = $("memory"), c = $("card");
  if (!mobile.matches) { // desktop: room for both, each toggle switches its own panel
    if (which === "mem") mem.classList.toggle("m-open");
    if (which === "card") { if (c.hidden && !$("card-body").childElementCount) $("card-body").replaceChildren(h("h2", {}, "Pool details"), h("p", { class: "loading" }, "Click a planet to see its pool here.")); c.hidden = !c.hidden; }
    syncToggles();
    return;
  }
  if (which === "mem") { c.hidden = true; mem.classList.add("m-open"); loadMemory(); }
  else if (which === "card") {
    mem.classList.remove("m-open");
    if (!$("card-body").childElementCount) $("card-body").replaceChildren(h("h2", {}, "Pool details"), h("p", { class: "loading" }, "Tap a planet to see its pool here."));
    c.hidden = false;
  } else { c.hidden = true; mem.classList.remove("m-open"); }
  syncToggles();
}
$("m-mem").addEventListener("click", () => openPanel(mobile.matches && $("memory").classList.contains("m-open") ? null : "mem"));
$("m-card").addEventListener("click", () => openPanel(mobile.matches && !$("card").hidden ? null : "card"));
// whenever the card opens (a planet was tapped), the ledger brain makes room
new MutationObserver(() => { if ($("card").hidden) picked = null; if (mobile.matches && !$("card").hidden) $("memory").classList.remove("m-open"); syncToggles(); })
  .observe($("card"), { attributes: true, attributeFilter: ["hidden"] });
// the ledger brain starts open on desktop, closed on phones
const panelDefaults = () => { $("memory").classList.toggle("m-open", !mobile.matches); syncToggles(); };
mobile.addEventListener("change", panelDefaults);
panelDefaults();

if (location.hostname === "localhost") window.__amm = { graph, dragFollow, dragEnd, unpin, addArc, arcs, addPulse, pulses }; // on this computer only: lets the headless check read and move nodes
await loadUniverse(Number($("min-xrp").value)).catch(showError);
loadMine();
requestAnimationFrame(drawTags);
connect();
loadMemory();
loadRadar();
