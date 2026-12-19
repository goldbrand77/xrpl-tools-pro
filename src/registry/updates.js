// Installation side of the release channel (Sprint 3, R-402..R-404): fetch the signed release list
// from the hub, verify it, cache it, and work out whether an update is available.
// The app never installs anything itself: it can only leave an update request for the root updater
// (see requestUpdate and deploy/bin/xrpl-tools updater-run), which checks the release again.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSetting } from "../services/settings.js";
import { query } from "../db/mysql.js";
import { logger } from "../lib/logger.js";
import { APP_VERSION } from "../config/env.js";
import { verifyDocument, keyIdFor } from "./sign.js";
import { TRUSTED_REGISTRY_KEYS } from "./trusted_keys.js";
import { readText } from "../lib/read_text.js";
import { validateReleasesDocument, compareVersions, VERSION_RE } from "./releases.js";

export const CHECK_MS = 6 * 3600 * 1000;
const CACHE_ID = 2; // registry_cache row 1 is the module list, row 2 the release list
const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10_000;
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// The extension interface (custom pages, assets, theme) this release offers. A release with a higher
// number may break custom work, so it is never installed automatically (R-405).
export const EXTENSION_API = 1;
let inFlight = null;

/** Release this code was installed from: the RELEASE file the installer writes ("git REPO TAG COMMIT"). */
export function currentRelease(root = APP_ROOT) {
  try {
    const [kind, , tag, commit] = fs.readFileSync(path.join(root, "RELEASE"), "utf8").trim().split(/\s+/);
    if (kind === "git" && /^v/.test(tag) && VERSION_RE.test(tag.slice(1))) return { version: tag.slice(1), tag, commit: commit || "" };
  } catch {}
  return { version: APP_VERSION, tag: `v${APP_VERSION}`, commit: "" };
}

/** The hub's release list sits next to its module list. */
export function releasesUrl(registryUrl) {
  const u = String(registryUrl || "");
  return /\/registry\/modules\/?$/.test(u) ? u.replace(/\/registry\/modules\/?$/, "/registry/releases") : "";
}

async function trustedKeys() {
  const configured = String((await getSetting("registry.public_key")) || "").trim();
  return configured ? [configured] : [...TRUSTED_REGISTRY_KEYS];
}

export async function verifyReleasesResponse(body, keys) {
  if (!keys.length) throw new Error("no trusted registry key configured");
  if (!body || typeof body.document !== "string" || typeof body.signature !== "string") throw new Error("response is not a signed release list");
  const key = keys.find((k) => verifyDocument(body.document, body.signature, k));
  if (!key) throw new Error("release list signature is not valid for any trusted key");
  return { doc: validateReleasesDocument(JSON.parse(body.document)), keyId: keyIdFor(key) };
}

async function readCache() {
  const rows = await query("SELECT url, document, key_id, fetched_at, last_attempt_at, last_error FROM registry_cache WHERE id = ?", [CACHE_ID]);
  return rows[0] || null;
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" }, redirect: "follow" });
    if (!res.ok) throw new Error(`hub answered HTTP ${res.status}`);
    return JSON.parse(await readText(res, MAX_BYTES, "release list too large"));
  } catch (err) {
    if (err.name === "AbortError") throw new Error("hub did not answer in time");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch, verify and store the release list. Never throws: the error is stored, the last good list stays. */
export async function refreshReleases() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const url = releasesUrl(await getSetting("registry.url"));
    try {
      if (!url) throw new Error("the registry URL does not end in /registry/modules, so the release list can't be found");
      const cache = await readCache();
      const body = await fetchJson(url);
      const { doc, keyId } = await verifyReleasesResponse(body, await trustedKeys());
      if (cache?.document && cache.url === url) {
        let cachedIssued = NaN;
        try { cachedIssued = Date.parse(JSON.parse(cache.document).issued_at); } catch {}
        if (Date.parse(doc.issued_at) < cachedIssued) throw new Error("hub sent an older release list than the cached one");
      }
      if (Date.parse(doc.issued_at) > Date.now() + 24 * 3600 * 1000) throw new Error("release list issued_at is in the future");
      await query(
        `INSERT INTO registry_cache (id, url, document, signature, key_id, issued_at, fetched_at, last_attempt_at, last_error)
         VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW(), NULL)
         ON DUPLICATE KEY UPDATE url = VALUES(url), document = VALUES(document), signature = VALUES(signature), key_id = VALUES(key_id),
                                 issued_at = VALUES(issued_at), fetched_at = NOW(), last_attempt_at = NOW(), last_error = NULL`,
        [CACHE_ID, url, body.document, body.signature, keyId, new Date(doc.issued_at)]
      );
      return { ok: true };
    } catch (err) {
      const msg = String(err?.message || err).slice(0, 250);
      logger.warn({ url, err: msg }, "[UPDATES] release check failed");
      await query(
        `INSERT INTO registry_cache (id, url, last_attempt_at, last_error) VALUES (?, ?, NOW(), ?)
         ON DUPLICATE KEY UPDATE last_attempt_at = NOW(), last_error = VALUES(last_error)`,
        [CACHE_ID, url || "-", msg]
      );
      return { ok: false, error: msg };
    }
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * Pure: which release to offer. Candidates are newer than the current version, in the install's channel
 * (stable sees stable only, beta sees both), already rolled out, and reachable directly (min_from).
 */
export function pickUpdate(releases, current, { channel = "stable", now = Date.now() } = {}) {
  const newer = releases.filter(
    (r) => compareVersions(r.version, current) > 0 && (channel === "beta" || r.channel === "stable") && Date.parse(r.rollout_at) <= now
  );
  if (!newer.length) return null;
  newer.sort((a, b) => compareVersions(b.version, a.version));
  const direct = newer.filter((r) => !r.min_from || compareVersions(current, r.min_from) >= 0);
  const target = direct[0] || null;
  if (!target) return { target: null, newest: newer[0], security: newer.some((r) => r.security), notes: [], extensionChange: false, blocked: "STEPS" };
  // Everything between current and target counts: a security fix in between makes the update a security update.
  const covered = newer.filter((r) => compareVersions(r.version, target.version) <= 0);
  return {
    target,
    newest: newer[0],
    security: covered.some((r) => r.security),
    notes: covered.filter((r) => r.notes).map((r) => ({ version: r.version, notes: r.notes, security: r.security })),
    extensionChange: target.extension_api > EXTENSION_API,
    blocked: null
  };
}

/** Pure: the signed entry of the version that runs now, for "What's new" (null if the list doesn't have it). */
export function installedRelease(releases, version) {
  const r = releases.find((x) => x.version === version);
  return r ? { version: r.version, notes: r.notes || "", security: r.security, published_at: r.published_at } : null;
}

/** For the admin panel: state of the release check and the update on offer. Refreshes when stale (or forced). */
export async function updateStatus({ force = false, refresh = true } = {}) {
  let cache = await readCache();
  const url = releasesUrl(await getSetting("registry.url"));
  const stale = !cache?.fetched_at || Date.now() - new Date(cache.fetched_at).getTime() > CHECK_MS || cache.url !== url;
  const recentlyFailed = cache?.last_attempt_at && Date.now() - new Date(cache.last_attempt_at).getTime() < 60_000;
  if (refresh && (force || (stale && !recentlyFailed))) {
    await refreshReleases();
    cache = await readCache();
  }
  const current = currentRelease();
  let releases = [];
  if (cache?.document) {
    try {
      releases = validateReleasesDocument(JSON.parse(cache.document)).releases;
    } catch {}
  }
  const channel = (await getSetting("updates.channel")) === "beta" ? "beta" : "stable";
  return {
    current,
    channel,
    url,
    checkedAt: cache?.fetched_at || null,
    lastError: cache?.last_error || null,
    keyId: cache?.key_id || null,
    update: pickUpdate(releases, current.version, { channel }),
    installed: installedRelease(releases, current.version),
    request: readUpdateRequest(),
    run: readUpdaterStatus(),
    updaterSeen: updaterLastSeen()
  };
}

// Update requests ------------------------------------------------------------------------------------
// The app writes request.json into a folder it owns; the root updater reads it once a minute, removes it,
// checks the release against the signed list itself, and writes its progress to status.json in a
// root-owned folder the app can only read.

export function updaterPaths() {
  const lib = process.env.UPDATES_DIR ? path.resolve(process.env.UPDATES_DIR) : path.join(APP_ROOT, ".dev", "updates");
  return {
    requestFile: path.join(lib, "request", "request.json"),
    statusFile: path.join(process.env.UPDATER_STATUS_DIR ? path.resolve(process.env.UPDATER_STATUS_DIR) : path.join(lib, "status"), "status.json")
  };
}

function readJson(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return raw.length > 64 * 1024 ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

export function readUpdateRequest() {
  const r = readJson(updaterPaths().requestFile);
  return r && typeof r.tag === "string" ? r : null;
}

export function readUpdaterStatus() {
  const s = readJson(updaterPaths().statusFile);
  if (!s || typeof s !== "object") return null;
  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  return { state: str(s.state, 20), tag: str(s.tag, 40), message: str(s.message, 500), at: str(s.at, 40), from: str(s.from, 40) };
}

/** The root updater touches "alive" in its status folder every minute. Null when it never ran. */
export function updaterLastSeen() {
  try {
    return fs.statSync(path.join(path.dirname(updaterPaths().statusFile), "alive")).mtime;
  } catch {
    return null;
  }
}

/** Leave an update request for the root updater. reason: "admin" (button) or "auto". */
export function requestUpdate(tag, { reason, actor }) {
  if (!/^v/.test(tag) || !VERSION_RE.test(tag.slice(1))) throw new Error("invalid tag");
  const { requestFile } = updaterPaths();
  fs.mkdirSync(path.dirname(requestFile), { recursive: true, mode: 0o750 });
  const tmp = `${requestFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ tag, reason, actor: String(actor || "").slice(0, 64), at: new Date().toISOString() }) + "\n", { mode: 0o640 });
  fs.renameSync(tmp, requestFile);
}

export function cancelUpdateRequest() {
  try {
    fs.unlinkSync(updaterPaths().requestFile);
    return true;
  } catch {
    return false;
  }
}

// Automatic updates (R-404) ---------------------------------------------------------------------------

export const WINDOW_HOURS = 3;

/** Pure: should the app ask for an automatic update now? Returns the tag or null. */
export function autoUpdateTag({ auto, windowStart, now = new Date(), update, request, run }) {
  if (auto !== "security" && auto !== "all") return null;
  const target = update?.target;
  if (!target || update.extensionChange) return null;
  if (auto === "security" && !update.security) return null;
  const hour = now.getUTCHours();
  const inWindow = (hour - Number(windowStart) + 24) % 24 < WINDOW_HOURS;
  if (!inWindow) return null;
  if (request || run?.state === "running") return null;
  // A release that failed here once is not retried automatically: the admin decides.
  if (run?.tag === target.tag && run.state !== "success") return null;
  return target.tag;
}

/** Background job: check the hub every 6 h, ask for an automatic update when the settings allow it. */
export function startUpdateScheduler({ intervalMs = 10 * 60 * 1000 } = {}) {
  const tick = async () => {
    try {
      const st = await updateStatus();
      const tag = autoUpdateTag({
        auto: await getSetting("updates.auto"),
        windowStart: await getSetting("updates.window_start_utc"),
        update: st.update,
        request: st.request,
        run: st.run
      });
      if (!tag) return;
      requestUpdate(tag, { reason: "auto", actor: "auto-update" });
      await query("INSERT INTO admin_audit_log (account, action, setting_key, ip_hash) VALUES ('auto-update', 'UPDATE_AUTO', ?, NULL)", [tag]);
      logger.info({ tag, security: st.update.security }, "[UPDATES] automatic update requested");
    } catch (err) {
      logger.warn({ err: err.message }, "[UPDATES] scheduler tick failed");
    }
  };
  const first = setTimeout(tick, 60_000);
  const timer = setInterval(tick, intervalMs);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
