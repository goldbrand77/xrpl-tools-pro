import Redis from "ioredis";
import { getEnv } from "../config/env.js";
import { logger } from "../lib/logger.js";

let client = null;

/** redis://… and rediss://… go to ioredis as is; unix:///path/to.sock?db=N becomes { path, db }. */
export function redisTarget(url, opts) {
  if (!url.startsWith("unix://")) return [url, opts];
  const u = new URL(url);
  return [{ ...opts, path: decodeURIComponent(u.pathname), db: Number(u.searchParams.get("db") || 0) }];
}

export function getRedis() {
  if (client) return client;
  const env = getEnv();
  const opts = { keyPrefix: env.redisPrefix, maxRetriesPerRequest: 2, enableOfflineQueue: true, lazyConnect: false };
  client = new Redis(...redisTarget(env.redisUrl, opts));
  client.on("error", (err) => logger.warn({ err: err?.message }, "[REDIS] error"));
  return client;
}

export async function pingRedis() {
  const res = await getRedis().ping();
  return res === "PONG";
}

// JSON helpers -------------------------------------------------------------
export async function setJson(key, value, ttlSec) {
  const payload = JSON.stringify(value);
  if (ttlSec) await getRedis().set(key, payload, "EX", Math.max(1, Math.floor(ttlSec)));
  else await getRedis().set(key, payload);
}

export async function getJson(key) {
  const raw = await getRedis().get(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export async function closeRedis() {
  if (!client) return;
  const c = client;
  client = null;
  try { await c.quit(); } catch { c.disconnect(); }
}
