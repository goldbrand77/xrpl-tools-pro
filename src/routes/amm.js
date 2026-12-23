// AMM universe data for the home page: the browser asks this app (same origin), this app asks the module hub.
// Read only, no session, no cookies. Answers are cached for a short time and the live feed is one shared
// connection to the hub, so many visitors cost the hub about as much as one.
import express, { Router } from "express";
import { getEnv } from "../config/env.js";
import { getSetting } from "../services/settings.js";
import { rateLimit } from "../middleware/security.js";
import { logger } from "../lib/logger.js";

const TIMEOUT_MS = 20_000;
const MAX_BODY = 8 * 1024 * 1024; // the full pool list with 100 XRP is about 1 MB
const ADDR = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;
const ICON = /^[^/\\]{1,120}\.(webp|png|svg)$/;
const WINDOWS = new Set(["5m", "15m", "30m", "1h"]);
const MIN_XRP = new Set(["100", "250", "500", "1000"]);
const STEPS = new Set(["10", "30", "60"]);

// Seconds an answer is kept. Kept short: the page also gets every trade through the live feed.
const BROWSER_CACHE = new Set(["pools", "history"]); // market-wide data, the same for every visitor
const TTL = { card: 600, seo: 1800, pools: 60, pool: 30, focus: 60, clusters: 600, account: 60, fresh: 5, activity: 10, radar: 15, history: 300, offer: 30, order: 3 };
const MAX_ENTRIES = 400;

/** Origin of the hub: the setting "amm.hub_url", else the module hub ("registry.url"). https only, except on this computer. */
export async function hubOrigin() {
  const u = new URL((await getSetting("amm.hub_url")) || (await getSetting("registry.url")));
  if (u.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(u.hostname)) throw new Error("the address of the module hub must use https");
  return u.origin;
}

/**
 * Maps a request to the hub's AMM path, or null when it is not one we pass on. Only known routes and
 * checked parameters, so this app never becomes an open proxy.
 */
export function hubPath(path, query = {}) {
  const q = (k) => (typeof query[k] === "string" ? query[k] : "");
  if (path === "/pools") {
    const m = q("min_xrp") || "250";
    return MIN_XRP.has(m) ? { kind: "pools", path: `/pools?min_xrp=${m}` } : null;
  }
  if (path === "/activity") {
    const w = q("window") || "15m";
    if (!WINDOWS.has(w)) return null;
    return { kind: "activity", path: `/activity?window=${w}${q("whales") === "1" ? "&whales=1" : ""}` };
  }
  if (path === "/radar") return { kind: "radar", path: "/radar" };
  if (path === "/history") {
    const m = q("min_xrp") || "250";
    const s = q("step") || "30";
    if (!MIN_XRP.has(m) || !STEPS.has(s)) return null;
    if (!q("pools")) return { kind: "history", path: `/history?min_xrp=${m}&step=${s}` };
    // My XRPL: the user's pools only (up to 60 pool addresses), sorted so that one user's request is cached as one.
    const ids = [...new Set(q("pools").split(","))].sort();
    if (ids.length > 60 || !ids.every((a) => ADDR.test(a))) return null;
    return { kind: "history", path: `/history?min_xrp=${m}&step=${s}&pools=${ids.join(",")}` };
  }
  // Featured pools for sale: a pool's offer, an order's status (by its number and key).
  if (path === "/featured/offer") return ADDR.test(q("pool")) ? { kind: "offer", path: `/featured/offer?pool=${q("pool")}` } : null;
  let m = path.match(/^\/featured\/orders\/(\d{9})$/);
  if (m) return /^[0-9a-f]{32}$/.test(q("key")) ? { kind: "order", path: `/featured/orders/${m[1]}?key=${q("key")}` } : null;
  m = path.match(/^\/pools\/([^/]+)(\/focus|\/clusters)?$/);
  if (m && ADDR.test(m[1])) return { kind: m[2] ? m[2].slice(1) : "pool", path: `/pools/${m[1]}${m[2] || ""}` };
  m = path.match(/^\/accounts\/([^/]+)$/);
  if (m && ADDR.test(m[1])) return q("fresh") === "1" ? { kind: "fresh", path: `/accounts/${m[1]}?fresh=1` } : { kind: "account", path: `/accounts/${m[1]}` };
  return null;
}

const cache = new Map(); // path → { at, status, body } or { wait: Promise }

/** Headers for every call to the hub; our own apps add their key (AMM_HUB_KEY) for the larger limit. */
export function hubHeaders(extra) {
  const key = getEnv().ammHubKey;
  return key ? { ...extra, "X-Hub-App-Key": key } : extra;
}

async function fromHub(path) {
  const res = await fetch(`${await hubOrigin()}/api/v1/amm${path}`, {
    headers: hubHeaders({ Accept: "application/json" }), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_BODY) throw new Error("the hub's answer is too long");
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > MAX_BODY) throw new Error("the hub's answer is too long");
  return { status: res.status, body };
}

async function hubJsonPost(path, body) {
  const res = await fetch(`${await hubOrigin()}/api/v1/amm${path}`, {
    method: "POST", headers: hubHeaders({ Accept: "application/json", "Content-Type": "application/json" }), body: JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const text = await res.text();
  if (text.length > 64 * 1024) throw new Error("the hub's answer is too long");
  return { status: res.status, body: JSON.parse(text) };
}

async function cached(kind, path) {
  const hit = cache.get(path);
  const now = Date.now();
  if (hit?.wait) return hit.wait;
  if (hit && now - hit.at < TTL[kind] * 1000) return hit;
  const wait = fromHub(path).then(
    (r) => {
      // Errors from the hub (rate limit, not found) are kept briefly too, so they are not repeated at once.
      const entry = { at: Date.now(), status: r.status, body: r.body };
      if (r.status >= 500) cache.delete(path); else cache.set(path, entry);
      if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
      return entry;
    },
    (err) => {
      if (hit && !hit.wait) { cache.set(path, hit); return hit; } // the last answer, better than nothing
      cache.delete(path);
      throw err;
    }
  );
  cache.set(path, { wait });
  return wait;
}

/**
 * The hub's answer as data, for pages this app renders itself (token and pool pages, sitemaps): the same cache as the
 * browser's requests, parsed once per answer. Throws with .status when the hub answered with an error.
 */
/** A file from the hub's AMM API (a picture), through the same cache: { status, body }. */
export async function hubFile(kind, path) {
  const entry = await cached(kind, path);
  return { status: entry.status, body: entry.body };
}

export async function hubData(kind, path) {
  const entry = await cached(kind, path);
  if (entry.status !== 200) throw Object.assign(new Error(`the hub answered ${entry.status}`), { status: entry.status });
  if (!entry.json) entry.json = JSON.parse(entry.body.toString("utf8"));
  return entry.json;
}

// Icons: kept in memory (about 5 KB each), at most ICON_MAX_BYTES together; missing ones for ICON_MISS_MS.
const ICON_MAX_BYTES = 32 * 1024 * 1024;
const ICON_MISS_MS = 10 * 60_000;
const icons = new Map(); // file → { type, body } | { miss: at } | { wait }
let iconBytes = 0;

async function iconFromHub(file) {
  const hit = icons.get(file);
  if (hit?.wait) return hit.wait;
  if (hit?.body) { icons.delete(file); icons.set(file, hit); return hit; } // most recently used last
  if (hit?.miss && Date.now() - hit.miss < ICON_MISS_MS) return null;
  const wait = (async () => {
    const up = await fetch(`${await hubOrigin()}/api/v1/amm/icons/${encodeURIComponent(file)}`, { headers: hubHeaders({}), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const type = up.headers.get("content-type") || "";
    if (up.status === 404 || (up.ok && !/^image\/(webp|png|svg\+xml)/.test(type))) return null;
    if (!up.ok) throw new Error(`the hub answered with ${up.status}`);
    const body = Buffer.from(await up.arrayBuffer());
    return body.length > 512 * 1024 ? null : { type, body };
  })();
  icons.set(file, { wait });
  try {
    const icon = await wait;
    if (!icon) { icons.set(file, { miss: Date.now() }); return null; }
    icons.set(file, icon);
    iconBytes += icon.body.length;
    for (const [k, v] of icons) {
      if (iconBytes <= ICON_MAX_BYTES) break;
      if (v.body) { iconBytes -= v.body.length; icons.delete(k); }
    }
    return icon;
  } catch (err) {
    icons.delete(file);
    throw err;
  }
}

// Live feed: one connection to the hub, shared by every open page.
const listeners = new Set();
let upstream = null;
let retryTimer = null;

let hello = null; // the hub's first event (recent trades): every page that joins later gets it too
let pending = "";

/** Passes whole events only, so a page that joins in the middle never gets half of one. */
function relay(text) {
  pending += text;
  if (pending.length > 1_000_000) pending = ""; // never: the hub's events are small
  let end;
  while ((end = pending.indexOf("\n\n")) >= 0) {
    const event = pending.slice(0, end + 2);
    pending = pending.slice(end + 2);
    if (/^event: hello$/m.test(event)) hello = event;
    for (const res of listeners) writeTo(res, event);
  }
}

// A page that stops reading (sleeping laptop, stuck proxy) is closed once this much waits for it; it reconnects by
// itself (retry: 5000) and starts from "hello" again, so the app never keeps its events in memory without end.
export const LIVE_MAX_BUFFER = 256 * 1024;
export const LIVE_MAX_LISTENERS = 2000;
export function writeTo(res, text, set = listeners, max = LIVE_MAX_BUFFER) {
  if (res.writableLength > max) { set.delete(res); res.destroy(); return false; }
  res.write(text);
  return true;
}

async function openUpstream() {
  if (upstream || !listeners.size) return;
  const ctl = new AbortController();
  upstream = ctl;
  try {
    const res = await fetch(`${await hubOrigin()}/api/v1/amm/live`, { headers: hubHeaders({ Accept: "text/event-stream" }), redirect: "error", signal: ctl.signal });
    if (!res.ok || !res.body) throw new Error(`the hub answered with ${res.status}`);
    const reader = res.body.getReader();
    const text = new TextDecoder();
    pending = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      relay(text.decode(value, { stream: true }));
    }
    throw new Error("the hub closed the live feed");
  } catch (err) {
    if (upstream === ctl && !ctl.signal.aborted) logger.info({ err: err.message }, "[AMM] live feed from the hub interrupted");
  } finally {
    if (upstream === ctl) upstream = null;
    if (listeners.size && !retryTimer) retryTimer = setTimeout(() => { retryTimer = null; openUpstream(); }, 5000);
  }
}

function closeUpstreamIfIdle() {
  if (listeners.size) return;
  upstream?.abort();
  upstream = null;
  hello = null;
  clearTimeout(retryTimer);
  retryTimer = null;
}

export function ammRouter() {
  const r = Router();

  r.get("/live", rateLimit("amm-live", 120, 3600), (req, res) => {
    if (listeners.size >= LIVE_MAX_LISTENERS) return res.status(503).set("Retry-After", "30").json({ ok: false, code: "BUSY", error: "too many viewers, retry later" });
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    res.write(": connected\n\nretry: 5000\n\n");
    if (hello && upstream) res.write(hello);
    listeners.add(res);
    openUpstream();
    const ping = setInterval(() => { if (!writeTo(res, ": ping\n\n")) clearInterval(ping); }, 25_000);
    req.on("close", () => { clearInterval(ping); listeners.delete(res); closeUpstreamIfIdle(); });
  });

  // One page shows up to ~2,500 icons: the limit is only against abuse, and icons are kept in memory, so the hub is
  // asked once per icon. A missing icon is remembered for a while too.
  r.get("/icons/:file", rateLimit("amm-icons", 100_000, 3600), async (req, res) => {
    const file = String(req.params.file || "");
    if (!ICON.test(file) || file.includes("..")) return res.status(404).end();
    try {
      const icon = await iconFromHub(file);
      if (!icon) return res.status(404).set("Cache-Control", "public, max-age=600").end();
      res.set({ "Content-Type": icon.type, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" });
      // An SVG never runs script here: no script, no outside loads.
      if (icon.type.startsWith("image/svg")) res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      return res.send(icon.body);
    } catch {
      return res.status(502).end();
    }
  });

  // A new order for a featured pool: checked here, priced and numbered by the hub. Anyone can order; paying is
  // done with any mainnet wallet (or the connected one, routes/featured.js).
  r.post("/featured/orders", rateLimit("amm-feature-order", 20, 3600), express.json({ limit: "2kb" }), async (req, res) => {
    const origin = req.headers.origin;
    if (origin && origin !== "null" && origin !== getEnv().publicOrigin) return res.status(403).json({ ok: false, code: "ORIGIN_MISMATCH", error: "cross-origin request blocked" });
    const b = req.body || {};
    const days = b.days === undefined || b.days === null || b.days === "" ? undefined : Number(b.days);
    if (!ADDR.test(String(b.pool || "")) || !["basic", "professional", "individual"].includes(b.package) || !["XRP", "RLUSD"].includes(b.currency) || (days !== undefined && !Number.isInteger(days))) {
      return res.status(400).json({ ok: false, code: "INVALID_ORDER", error: "pool, package (basic, professional or individual), days and currency (XRP or RLUSD) required" });
    }
    try {
      const out = await hubJsonPost("/featured/orders", { pool: b.pool, package: b.package, currency: b.currency, ...(b.package === "individual" ? { days } : {}) });
      const network = await getSetting("xrpl.network");
      res.status(out.status).set("Cache-Control", "no-store").json(out.status < 300 ? { ...out.body, network, wallet_pay: network === "mainnet" } : out.body);
    } catch (err) {
      logger.info({ err: err.message }, "[AMM] hub not reachable for an order");
      res.status(502).json({ ok: false, error: "the hub can't be reached right now, please retry" });
    }
  });

  r.get(/.*/, rateLimit("amm", 3000, 3600), async (req, res) => {
    const target = hubPath(req.path, req.query);
    if (!target) return res.status(404).json({ ok: false, error: "not found" });
    try {
      const a = await cached(target.kind, target.path);
      // Public market lists may stay in the browser as long as in our cache; anything about an account is never stored.
      const keep = a.status === 200 && BROWSER_CACHE.has(target.kind) && !target.path.includes("&pools=") ? `public, max-age=${TTL[target.kind]}` : "no-store";
      res.status(a.status).type("application/json").set("Cache-Control", keep).send(a.body);
    } catch (err) {
      logger.info({ err: err.message, path: target.path }, "[AMM] hub not reachable");
      res.status(502).json({ ok: false, error: "the AMM data is not available right now" });
    }
  });

  return r;
}

/** For tests. */
export function resetAmmCache() {
  cache.clear();
  icons.clear();
  iconBytes = 0;
}

// The 3D library (public/vendor/3d-force-graph, 1.81.4) adds three small <style> elements (tooltip, info message,
// navigation hint), first empty and then filled. The home page allows exactly these by hash instead of
// 'unsafe-inline'. Update the list when the library is updated (the browser console names a blocked hash).
export const UNIVERSE_STYLE_HASHES = [
  "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='", // empty
  "'sha256-0/4q5IwejFb2zgHlQwwtwmGHS8ZbXE1kmz/TkRFlZ7M='", // .graph-info-msg
  "'sha256-9xjtvxMT1ApHlgn9ohbh2FNfvK5Tqtzy94BjfXBeMSY='", // .float-tooltip-kap
  "'sha256-yfc2FhpkFR0EAy3T+zDsaAFGXSP9B3ELNvaJKDzNhkk='" // .scene-nav-info
];

/** The page's CSP with the library's style hashes added to style-src. */
export function universeCsp(csp) {
  return String(csp || "").replace(/(^|;)style-src ([^;]*)/, (m, start, list) => `${start}style-src ${list} ${UNIVERSE_STYLE_HASHES.join(" ")}`);
}
