// Installation side of the module registry (IN-303): fetch from the hub, verify, cache in MySQL.
import { getSetting } from "../services/settings.js";
import { query } from "../db/mysql.js";
import { logger } from "../lib/logger.js";
import { verifyDocument, keyIdFor } from "./sign.js";
import { validateDocument } from "./format.js";
import { TRUSTED_REGISTRY_KEYS } from "./trusted_keys.js";

export const REFRESH_MS = 6 * 3600 * 1000;
const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10_000;
let inFlight = null;

export async function trustedKeys() {
  const configured = String((await getSetting("registry.public_key")) || "").trim();
  return configured ? [configured] : [...TRUSTED_REGISTRY_KEYS];
}

async function readCache() {
  const rows = await query("SELECT url, document, signature, key_id, issued_at, fetched_at, last_attempt_at, last_error FROM registry_cache WHERE id = 1");
  return rows[0] || null;
}

/** Verify a hub response body. Returns the validated document or throws. */
export async function verifyRegistryResponse(body, keys) {
  if (!keys.length) throw new Error("no trusted registry key configured (Settings → Modules → Registry public key)");
  if (!body || typeof body.document !== "string" || typeof body.signature !== "string") throw new Error("response is not a signed registry");
  const key = keys.find((k) => verifyDocument(body.document, body.signature, k));
  if (!key) throw new Error("registry signature is not valid for any trusted key");
  const doc = validateDocument(JSON.parse(body.document));
  return { doc, keyId: keyIdFor(key) };
}

async function fetchOnce(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" }, redirect: "follow" });
    if (!res.ok) throw new Error(`hub answered HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new Error("registry response too large");
    return JSON.parse(text);
  } catch (err) {
    if (err.name === "AbortError") throw new Error("hub did not answer in time");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch, verify and store. Never throws: errors are stored and returned with the last good copy. */
export async function refreshRegistry() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const url = await getSetting("registry.url");
    const cache = await readCache();
    try {
      const body = await fetchOnce(url);
      const { doc, keyId } = await verifyRegistryResponse(body, await trustedKeys());
      // Rollback protection: an older document than the one we have is refused. Compare with the exact
      // issued_at inside the stored document (the DB column rounds to whole seconds).
      if (cache?.document && cache.url === url) {
        let cachedIssued = NaN;
        try { cachedIssued = Date.parse(JSON.parse(cache.document).issued_at); } catch {}
        if (Date.parse(doc.issued_at) < cachedIssued) throw new Error("hub sent an older registry than the cached one");
      }
      if (Date.parse(doc.issued_at) > Date.now() + 24 * 3600 * 1000) throw new Error("registry issued_at is in the future");
      await query(
        `INSERT INTO registry_cache (id, url, document, signature, key_id, issued_at, fetched_at, last_attempt_at, last_error)
         VALUES (1, ?, ?, ?, ?, ?, NOW(), NOW(), NULL)
         ON DUPLICATE KEY UPDATE url = VALUES(url), document = VALUES(document), signature = VALUES(signature), key_id = VALUES(key_id),
                                 issued_at = VALUES(issued_at), fetched_at = NOW(), last_attempt_at = NOW(), last_error = NULL`,
        [url, body.document, body.signature, keyId, new Date(doc.issued_at)]
      );
      return { ok: true };
    } catch (err) {
      const msg = String(err?.message || err).slice(0, 250);
      logger.warn({ url, err: msg }, "[REGISTRY] refresh failed");
      await query(
        `INSERT INTO registry_cache (id, url, last_attempt_at, last_error) VALUES (1, ?, NOW(), ?)
         ON DUPLICATE KEY UPDATE last_attempt_at = NOW(), last_error = VALUES(last_error)`,
        [url, msg]
      );
      return { ok: false, error: msg };
    }
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** For the Modules page: the cached list plus status. Refreshes first when stale (or forced). */
export async function getModules({ force = false } = {}) {
  let cache = await readCache();
  const url = await getSetting("registry.url");
  const stale = !cache?.fetched_at || Date.now() - new Date(cache.fetched_at).getTime() > REFRESH_MS || cache.url !== url;
  const recentlyFailed = cache?.last_attempt_at && Date.now() - new Date(cache.last_attempt_at).getTime() < 60_000;
  if (force || (stale && !recentlyFailed)) {
    await refreshRegistry();
    cache = await readCache();
  }
  let modules = [];
  let issuedAt = null;
  let hub = "";
  if (cache?.document) {
    try {
      // Stored only after verification; re-validate the shape in case of a format change.
      const doc = validateDocument(JSON.parse(cache.document));
      modules = doc.modules;
      issuedAt = doc.issued_at;
      hub = doc.hub;
    } catch {}
  }
  return {
    url,
    modules,
    hub,
    issuedAt,
    keyId: cache?.key_id || null,
    fetchedAt: cache?.fetched_at || null,
    lastError: cache?.last_error || null,
    fromCache: !!cache?.last_error && modules.length > 0,
    sameUrl: !cache || cache.url === url
  };
}
