// Runtime settings: admin panel (DB) -> env -> default.
// Cached in-process for up to 15 s; a Redis version
// counter invalidates other processes after a save. Secrets are encrypted at rest and never returned.
import { DEFINITIONS, BY_KEY, TYPES, parseValue, definitionsForGroup } from "../config/settings.js";
import { query, withTransaction } from "../db/mysql.js";
import { getRedis } from "../db/redis.js";
import { encryptSecret, decryptSecret, ipHash } from "../lib/crypto.js";
import { logger } from "../lib/logger.js";

const CACHE_TTL_MS = 15_000;
const VERSION_CHECK_MS = 1_000;
const VERSION_KEY = "settings:version";

let cache = null; // { values: Map, sources: Map, secretMeta: Map, loadedAt, version }
let lastVersionCheck = 0;
const listeners = new Set();

function envFallback(def) {
  if (!def.env) return undefined;
  const raw = process.env[def.env];
  if (raw === undefined || String(raw).trim() === "") return undefined;
  try {
    return parseValue(def, raw);
  } catch (err) {
    logger.warn({ key: def.key, env: def.env, err: err.message }, "[SETTINGS] ignoring invalid env value");
    return undefined;
  }
}

async function readVersion() {
  try {
    return Number(await getRedis().get(VERSION_KEY)) || 0;
  } catch {
    return cache?.version || 0;
  }
}

async function load() {
  const rows = await query("SELECT setting_key, value_json, is_secret, updated_at FROM app_setting");
  const dbValues = new Map();
  for (const row of rows) {
    const def = BY_KEY.get(row.setting_key);
    if (!def) continue;
    try {
      if (row.is_secret) {
        dbValues.set(def.key, { value: decryptSecret(JSON.parse(row.value_json)), updatedAt: row.updated_at });
      } else {
        dbValues.set(def.key, { value: parseValue(def, JSON.parse(row.value_json)), updatedAt: row.updated_at });
      }
    } catch (err) {
      logger.error({ key: def.key, err: err.message }, "[SETTINGS] stored value unreadable, falling back");
    }
  }
  const values = new Map();
  const sources = new Map();
  const updatedAt = new Map();
  for (const def of DEFINITIONS) {
    if (dbValues.has(def.key)) {
      values.set(def.key, dbValues.get(def.key).value);
      sources.set(def.key, "admin");
      updatedAt.set(def.key, dbValues.get(def.key).updatedAt);
      continue;
    }
    const fromEnv = envFallback(def);
    if (fromEnv !== undefined) {
      values.set(def.key, fromEnv);
      sources.set(def.key, "env");
      continue;
    }
    values.set(def.key, def.default);
    sources.set(def.key, "default");
  }
  return { values, sources, updatedAt, loadedAt: Date.now(), version: await readVersion() };
}

async function ensureFresh() {
  const now = Date.now();
  if (cache && now - cache.loadedAt < CACHE_TTL_MS) {
    if (now - lastVersionCheck < VERSION_CHECK_MS) return cache;
    lastVersionCheck = now;
    if ((await readVersion()) === cache.version) return cache;
  }
  const previous = cache;
  cache = await load();
  lastVersionCheck = now;
  if (previous) notifyChanges(previous.values, cache.values);
  return cache;
}

function notifyChanges(before, after) {
  const changed = [];
  for (const def of DEFINITIONS) {
    if (before.get(def.key) !== after.get(def.key)) changed.push(def.key);
  }
  if (!changed.length) return;
  for (const fn of listeners) {
    try { fn(changed); } catch (err) { logger.error({ err: err.message }, "[SETTINGS] listener failed"); }
  }
}

/** Subscribe to changed keys (array). Returns an unsubscribe function. */
export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function getSetting(key) {
  if (!BY_KEY.has(key)) throw new Error(`unknown setting ${key}`);
  const c = await ensureFresh();
  return c.values.get(key);
}

/** Snapshot of all resolved values as a plain object (includes decrypted secrets: server-side use only). */
export async function getSettings() {
  const c = await ensureFresh();
  return Object.fromEntries(c.values);
}

function maskSecret(value) {
  const s = String(value || "");
  if (!s) return { set: false, last4: "" };
  return { set: true, last4: s.length > 8 ? s.slice(-4) : "" };
}

/** Admin UI description of a group: values, sources, secret status. Never contains secret values. */
export async function describeGroup(groupId) {
  const c = await ensureFresh();
  return definitionsForGroup(groupId).map((def) => {
    const value = c.values.get(def.key);
    const base = {
      key: def.key,
      type: def.type,
      label: def.label,
      help: def.help || "",
      placeholder: def.placeholder || "",
      more: def.more || null,
      advanced: Boolean(def.advanced),
      options: def.options || null,
      labels: def.labels || null,
      part: def.part || null,
      min: def.min,
      max: def.max,
      step: def.step,
      env: def.env || null,
      source: c.sources.get(def.key),
      updatedAt: c.updatedAt.get(def.key) || null
    };
    if (def.type === TYPES.secret) return { ...base, secret: maskSecret(value) };
    return { ...base, value };
  });
}

/**
 * Save one group from a form body.
 * Body fields: <key> = value; secrets: empty keeps current, `clear__<key>` = "1" removes the stored value;
 * `reset__<key>` = "1" removes the admin value so env/default applies again.
 * Returns { ok, errors: {key: msg}, changed: [keys] }. Nothing is saved if any field is invalid.
 */
export async function saveGroup(groupId, body, { actor, ip } = {}) {
  const defs = definitionsForGroup(groupId);
  if (!defs.length) return { ok: false, errors: { _group: "unknown settings group" }, changed: [] };
  const c = await ensureFresh();
  const errors = {};
  const ops = []; // { type: "set"|"delete", def, value }
  const fieldName = (key) => key; // form names are the setting keys

  for (const def of defs) {
    const resetFlag = String(body?.[`reset__${def.key}`] || "") === "1";
    const clearFlag = String(body?.[`clear__${def.key}`] || "") === "1";
    if (resetFlag || clearFlag) {
      if (c.sources.get(def.key) === "admin") ops.push({ type: "delete", def });
      continue;
    }
    const raw = body?.[fieldName(def.key)];
    if (def.type === TYPES.secret) {
      const s = raw === undefined ? "" : String(raw).trim();
      if (!s) continue; // keep current
      try {
        const v = parseValue(def, s);
        if (v !== c.values.get(def.key) || c.sources.get(def.key) !== "admin") ops.push({ type: "set", def, value: v });
      } catch (err) {
        errors[def.key] = `${def.label} ${err.message}`;
      }
      continue;
    }
    if (raw === undefined && def.type !== TYPES.bool) continue; // field not in form: unchanged
    try {
      const v = parseValue(def, Array.isArray(raw) ? raw[raw.length - 1] : raw);
      // Same value as currently resolved (from admin, env or default): nothing to store.
      if (v !== c.values.get(def.key)) ops.push({ type: "set", def, value: v });
    } catch (err) {
      errors[def.key] = `${def.label} ${err.message}`;
    }
  }

  if (Object.keys(errors).length) return { ok: false, errors, changed: [] };
  if (!ops.length) return { ok: true, errors: {}, changed: [] };

  const actorName = String(actor || "unknown").slice(0, 64);
  await withTransaction(async (conn) => {
    for (const op of ops) {
      if (op.type === "delete") {
        await conn.query("DELETE FROM app_setting WHERE setting_key = ?", [op.def.key]);
      } else {
        const isSecret = op.def.type === TYPES.secret;
        const stored = JSON.stringify(isSecret ? encryptSecret(op.value) : op.value);
        await conn.query(
          `INSERT INTO app_setting (setting_key, value_json, is_secret, updated_by)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), is_secret = VALUES(is_secret), updated_by = VALUES(updated_by)`,
          [op.def.key, stored, isSecret ? 1 : 0, actorName]
        );
      }
      await conn.query(
        "INSERT INTO admin_audit_log (account, action, setting_key, ip_hash) VALUES (?, ?, ?, ?)",
        [actorName, op.type === "delete" ? "SETTING_RESET" : "SETTING_SET", op.def.key, ipHash(ip)]
      );
    }
  });

  try { await getRedis().incr(VERSION_KEY); } catch {}
  const previous = cache;
  cache = await load();
  lastVersionCheck = Date.now();
  if (previous) notifyChanges(previous.values, cache.values);
  const changed = ops.map((o) => o.def.key);
  logger.info({ actor: actorName, group: groupId, changed }, "[SETTINGS] saved");
  return { ok: true, errors: {}, changed };
}

export async function listAdminAudit({ limit = 100 } = {}) {
  const n = Math.max(1, Math.min(500, Number(limit) || 100));
  return query(
    "SELECT id, account, action, setting_key, created_at FROM admin_audit_log ORDER BY id DESC LIMIT ?",
    [n]
  );
}

export async function recordAdminAction(actor, action, ip, settingKey = null) {
  await query(
    "INSERT INTO admin_audit_log (account, action, setting_key, ip_hash) VALUES (?, ?, ?, ?)",
    [String(actor || "unknown").slice(0, 64), String(action).slice(0, 48), settingKey, ipHash(ip)]
  );
}

// Tests: drop the in-process cache.
export function resetSettingsCache() {
  cache = null;
  lastVersionCheck = 0;
}
