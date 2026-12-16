// The admin's side of module installs: what is on offer, what is installed, and the request for the root updater.
// The app never installs anything itself; it writes { action, id, version } and the updater checks everything again.
import fs from "node:fs";
import path from "node:path";
import { updaterPaths } from "../registry/updates.js";
import { installedModule } from "./installed.js";
import { MODULE_API, compareModuleVersions } from "./package.js";
import { readPlainJson, readState } from "./store.js";

const file = (which) => path.join(path.dirname(updaterPaths()[which]), "modules.json");
const STALE_MS = 15 * 60_000;

/** { pending: {action,id,version} | null, running, last } */
export function moduleProgress() {
  const request = readPlainJson(file("requestFile"), 4096);
  const s = readPlainJson(file("statusFile"));
  const last = s && typeof s.state === "string" ? { state: s.state, action: String(s.action || ""), id: String(s.id || ""), version: String(s.version || ""), message: String(s.message || "").slice(0, 300), at: String(s.at || "") } : null;
  const running = last?.state === "running" && Date.now() - Date.parse(last.at) < STALE_MS;
  return { pending: request?.id ? { action: String(request.action), id: String(request.id), version: String(request.version || "") } : null, running, last };
}

/** Leave a request. Returns false when another one waits or runs. */
export function requestModule({ action, id, version = "", wipe = false }, actor) {
  const p = moduleProgress();
  if (p.pending || p.running) return false;
  const target = file("requestFile");
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ action, id, version, wipe, actor: String(actor || "").slice(0, 64), at: new Date().toISOString() }) + "\n", { mode: 0o640 });
  fs.renameSync(tmp, target);
  return true;
}

/**
 * One module as the admin sees it, from the hub's list entry (may be null) and what is on this server.
 * action: what the main button does: "install", "update" or null, with `why` when something stands in the way.
 */
export function moduleView(id, listed, states) {
  const disk = readState().get(id) || null;
  const run = installedModule(id);
  if (!listed && !disk && !run) return null;
  const offer = listed?.status === "available" ? listed.package : null;
  const newer = offer && disk ? compareModuleVersions(offer.version, disk.version) > 0 : false;
  let action = offer ? (disk ? (newer ? "update" : null) : "install") : null;
  let why = "";
  if (action && offer.api !== MODULE_API) {
    why = offer.api > MODULE_API ? "It needs a newer version of this app. Update the app first." : "It was made for an older version of this app.";
    action = null;
  } else if (action && listed.pricing.type === "paid") {
    why = "Paid modules can be bought in a later release.";
    action = null;
  }
  const enabled = states.get(id)?.enabled !== false;
  return {
    id,
    name: listed?.name || run?.manifest?.name || id,
    description: run?.manifest?.description || listed?.description || "",
    pricing: listed?.pricing || { type: "free" },
    listed: Boolean(listed),
    status: listed?.status || "available",
    version: disk?.version || null,
    previous: disk?.previous || null,
    state: !disk ? "none" : run?.state === "loaded" ? (enabled ? "active" : "off") : "failed",
    error: disk && run?.state !== "loaded" ? run?.error || "the app has not loaded it yet" : "",
    manifest: run?.manifest || null,
    permissions: (action ? offer.permissions : run?.manifest?.permissions) || offer?.permissions || [],
    offer, action, why
  };
}
