// Cookie-free page view counting for our own apps (SEO-109): public HTML pages only, sent to the module hub once a
// minute. On only with STATS_TO_HUB=true and the hub key (AMM_HUB_KEY); community installs send nothing.
// The visitor id is a hash of IP and browser with a random salt that lives in memory for one UTC day: it is never
// stored here, and the hub keeps it only inside a HyperLogLog (a count).
import crypto from "node:crypto";
import { getEnv } from "../config/env.js";
import { logger } from "../lib/logger.js";
import { hubHeaders, hubOrigin } from "../routes/amm.js";

const PRIVATE_RE = /^\/(admin|account|wallet|setup|support|connect|api|og|healthz|readyz|vendor|css|js|assets)(\/|$)/;
const MAX_BUFFER = 5000;
const FLUSH_MS = 60_000;
let buffer = [], dropped = 0, timer = null, salt = { day: "", value: "" };

function visitor(ip, ua, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  if (salt.day !== day) salt = { day, value: crypto.randomBytes(32).toString("hex") }; // yesterday's salt is gone
  return crypto.createHash("sha256").update(`${salt.value}|${ip}|${ua}`).digest("hex").slice(0, 20);
}

/** Is this answer a public page view we count? Pure, for tests. */
export function countable(req, res) {
  if (req.method !== "GET" || res.statusCode !== 200) return false;
  if (!String(res.getHeader("Content-Type") || "").startsWith("text/html")) return false;
  if (PRIVATE_RE.test(String(req.originalUrl || req.path).split("?")[0])) return false;
  const purpose = String(req.get("sec-purpose") || req.get("purpose") || "");
  return !/prefetch|prerender/i.test(purpose);
}

/** Express middleware: notes each counted page view when its answer is sent. */
export function pageViews() {
  if (!getEnv().statsToHub) return (req, res, next) => next();
  start();
  return (req, res, next) => {
    res.on("finish", () => {
      if (!countable(req, res)) return;
      if (buffer.length >= MAX_BUFFER) { dropped += 1; return; }
      const ua = String(req.get("user-agent") || "").slice(0, 400);
      const q = req.originalUrl.indexOf("?"), path = q >= 0 ? req.originalUrl.slice(0, q) : req.originalUrl; // req.path is relative inside a router
      buffer.push({ host: req.hostname, path, query: q >= 0 ? req.originalUrl.slice(q + 1, q + 400) : "", referer: String(req.get("referer") || "").slice(0, 500), ua, visitor: visitor(req.ip, ua) });
    });
    next();
  };
}

/** Sends the buffer to the hub; keeps it for the next try when the hub can't take it. */
export async function flush() {
  if (!buffer.length) return 0;
  const hits = buffer;
  buffer = [];
  try {
    const res = await fetch(`${await hubOrigin()}/api/v1/stats/hits`, {
      method: "POST", headers: hubHeaders({ "Content-Type": "application/json", Accept: "application/json" }), body: JSON.stringify({ hits }),
      redirect: "error", signal: AbortSignal.timeout(20_000)
    });
    if (!res.ok) throw new Error(`the hub answered ${res.status}`);
    if (dropped) { logger.warn({ dropped }, "[STATS] page views dropped: the buffer was full"); dropped = 0; }
    return hits.length;
  } catch (err) {
    buffer = hits.concat(buffer).slice(0, MAX_BUFFER);
    logger.info({ err: err.message, waiting: buffer.length }, "[STATS] page views not sent yet");
    return 0;
  }
}

function start() {
  if (timer) return;
  timer = setInterval(() => flush().catch(() => {}), FLUSH_MS);
  timer.unref();
}

export function stopStats() { clearInterval(timer); timer = null; }
export const pendingForTest = () => buffer;
export function resetStatsForTest() { buffer = []; dropped = 0; }
