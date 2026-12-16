// Built-in modules: shipped with the stack, listed under Admin -> Modules, off until an admin activates them.
// A module that needs a system service (the coding agent's sandbox) asks the root updater timer to start or
// stop it, the same way updates are requested: the app itself never runs anything as root.
import fs from "node:fs";
import path from "node:path";
import { query } from "../db/mysql.js";
import { updaterPaths } from "../registry/updates.js";

export const BUILTIN_MODULES = Object.freeze([
  Object.freeze({
    id: "coding-agent",
    name: "Coding Agent",
    description:
      "Build your own pages, images and small tools for your community. The agent runs in a sandbox on this server and only changes a draft; nothing goes live until you publish it.",
    runs: "Claude Code or Codex",
    costs: "the module is free. Claude Code: Anthropic bills the usage to you. Codex: uses your ChatGPT plan.",
    pricing: Object.freeze({ type: "free" }),
    status: "available",
    builtin: true,
    nav: Object.freeze({ section: "Website", items: Object.freeze([{ label: "Builder", href: "/admin/builder" }]) }), // admin menu, see src/admin/nav.js
    service: "agent" // system service the root updater starts on activation
  }),
  Object.freeze({
    id: "website-builder",
    name: "Website Builder",
    description: "Turn this site into your own: pages from ready-made blocks such as slider, gallery, FAQ and prices, your menu, your start page, a design template with your colors, and your logo. Works together with the Coding Agent.",
    pricing: Object.freeze({ type: "free" }),
    status: "available",
    builtin: true,
    nav: Object.freeze({ section: "Website", items: Object.freeze([{ label: "Pages", href: "/admin/pages" }, { label: "Design and menu", href: "/admin/website" }]) }),
    requires: Object.freeze(["coding-agent"])
  })
]);

const byId = new Map(BUILTIN_MODULES.map((m) => [m.id, m]));
export const dependents = (id) => BUILTIN_MODULES.filter((m) => m.requires?.includes(id));
export const builtinModule = (id) => byId.get(id) || null;

let cache = null;
let cacheAt = 0;
const CACHE_MS = 5000;

export async function moduleStates() {
  if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
  const rows = await query("SELECT module_id, enabled, changed_by, updated_at FROM module_state");
  cache = new Map(rows.map((r) => [r.module_id, { enabled: Boolean(r.enabled), changedBy: r.changed_by, updatedAt: r.updated_at }]));
  cacheAt = Date.now();
  return cache;
}

export async function isModuleEnabled(id) {
  if (!byId.has(id)) return false;
  return Boolean((await moduleStates()).get(id)?.enabled);
}

/** Switch a built-in module on or off. Returns false for unknown modules. */
export async function setModuleEnabled(id, enabled, actor) {
  const mod = byId.get(id);
  if (!mod) return false;
  await query(
    "INSERT INTO module_state (module_id, enabled, changed_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), changed_by = VALUES(changed_by)",
    [id, enabled ? 1 : 0, String(actor || "").slice(0, 64)]
  );
  cache = null;
  if (mod.service) requestService(mod.service, enabled ? "enable" : "disable", actor);
  return true;
}

// Root requests -----------------------------------------------------------------------------------------
// One small file per service in the updater's request folder: { "action": "enable" | "disable" }.
// The root timer reads only the action word, starts or stops the fixed unit, and writes a status file.

const SERVICE_RE = /^[a-z][a-z0-9-]{0,31}$/;

export function servicePaths(service) {
  if (!SERVICE_RE.test(service)) throw new Error("invalid service");
  const { requestFile, statusFile } = updaterPaths();
  return {
    requestFile: path.join(path.dirname(requestFile), `${service}.json`),
    statusFile: path.join(path.dirname(statusFile), `${service}.json`)
  };
}

export function requestService(service, action, actor) {
  if (action !== "enable" && action !== "disable") throw new Error("invalid action");
  const { requestFile } = servicePaths(service);
  fs.mkdirSync(path.dirname(requestFile), { recursive: true, mode: 0o750 });
  const tmp = `${requestFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ action, actor: String(actor || "").slice(0, 64), at: new Date().toISOString() }) + "\n", { mode: 0o640 });
  fs.renameSync(tmp, requestFile);
}

function readSmallJson(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return raw.length > 16 * 1024 ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * State of a module's system service as the admin sees it:
 * pending (request waiting for the root timer), installing (download of the pinned tools), active, inactive,
 * failed or unknown (no status yet).
 */
export function serviceStatus(service) {
  const { requestFile, statusFile } = servicePaths(service);
  const request = readSmallJson(requestFile);
  const status = readSmallJson(statusFile);
  const state = ["active", "installing", "inactive", "failed"].includes(status?.state) ? status.state : "unknown";
  return {
    pending: request && (request.action === "enable" || request.action === "disable") ? request.action : null,
    state,
    message: typeof status?.message === "string" ? status.message.slice(0, 300) : "",
    at: typeof status?.at === "string" ? status.at : null
  };
}

/** Remember the admin's choice for an installed module (src/modules/installed.js): on unless switched off. */
export async function setInstalledEnabled(id, enabled, actor) {
  await query(
    "INSERT INTO module_state (module_id, enabled, changed_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), changed_by = VALUES(changed_by)",
    [id, enabled ? 1 : 0, String(actor || "").slice(0, 64)]
  );
  cache = null;
}

/** Express middleware: the routes of a module answer 404 while it is off. */
export function requireModule(id) {
  return async (req, res, next) => {
    try {
      if (await isModuleEnabled(id)) return next();
    } catch {}
    return next("router");
  };
}

export function resetModuleCache() {
  cache = null;
}
