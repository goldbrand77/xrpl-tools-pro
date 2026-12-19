// Installed modules inside the running app: load them at start, hand each one its interface (`ctx`), answer their pages
// under /m/<id>/, and keep the site up when one of them is broken.
// A module is code of the same trust as the app itself (it runs in the same process). That is why only packages signed
// with a trusted package key get here; the interface below keeps honest modules tidy, it is not a sandbox.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import { getPool, query } from "../db/mysql.js";
import { moduleMigrationsPending } from "../db/migrate.js";
import { logger } from "../lib/logger.js";
import { rateLimit, requireSession } from "../middleware/security.js";
import { rejectSeedPayloads } from "../routes/onboarding.js";
import { updaterPaths } from "../registry/updates.js";
import { createSignRequest, SignRequestError } from "../services/signing.js";
import { getSetting } from "../services/settings.js";
import { request as ledgerRequest } from "../xrpl/client.js";
import { ledgerFigures } from "../xrpl/payment.js";
import { currencyName } from "../xrpl/actions.js";
import { moduleStates } from "./builtin.js";
import { MODULE_API, tablePrefix } from "./package.js";
import { modulesDir, moduleFolder, readManifest, readPlainJson, readState, writeJson } from "./store.js";

const START_TIMEOUT_MS = 15_000;
const MAX_STARTS = 3; // a module the app died with this often is left out
const STABLE_MS = 15_000;
// Reading the ledger. Nothing here signs or submits.
const READ_COMMANDS = new Set(["account_info", "account_lines", "account_objects", "account_offers", "account_tx", "account_nfts", "amm_info", "book_offers", "gateway_balances", "ledger_entry", "server_info", "tx"]);

const loaded = new Map(); // id -> { id, version, state: "loaded" | "failed", error, manifest, router, folder }

const libDir = () => path.dirname(path.dirname(updaterPaths().requestFile));
export const loadedFile = () => path.join(libDir(), "modules-loaded.json");
const bootFile = () => path.join(libDir(), "modules-boot.json");

function save(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o750 });
    writeJson(file, value, 0o640);
  } catch (err) {
    logger.warn({ err: err.message }, "[MODULES] state not written");
  }
}

// Template errors carry the template first and the reason in the last line.
const short = (err) => String(err?.message || err).split(/\n\s*\n/).at(-1).replace(/\s+/g, " ").trim().slice(0, 200);
const within = (promise, ms, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${what} took too long`)), ms); })]).finally(() => clearTimeout(timer));
};

// Settings ---------------------------------------------------------------------------------------------------

export async function moduleSettings(manifest) {
  const rows = await query("SELECT setting_key, setting_value FROM module_setting WHERE module_id = ?", [manifest.id]);
  const stored = new Map(rows.map((r) => [r.setting_key, r.setting_value]));
  return Object.fromEntries(manifest.settings.map((s) => {
    const v = stored.get(s.key);
    if (v === undefined) return [s.key, s.default];
    if (s.type === "bool") return [s.key, v === "1"];
    if (s.type === "int") return [s.key, Number.isSafeInteger(Number(v)) && Number(v) >= s.min && Number(v) <= s.max ? Number(v) : s.default];
    return [s.key, v];
  }));
}

/** Save the settings form. Returns { ok } or { ok: false, errors: { key: text } }. */
export async function saveModuleSettings(manifest, body, actor) {
  const errors = {};
  const values = [];
  for (const s of manifest.settings) {
    const raw = String(body?.[s.key] ?? "").trim();
    if (s.type === "bool") values.push([s.key, raw ? "1" : "0"]);
    else if (s.type === "int") {
      if (!/^-?\d{1,15}$/.test(raw) || Number(raw) < s.min || Number(raw) > s.max) errors[s.key] = `A whole number from ${s.min} to ${s.max}.`;
      values.push([s.key, raw]);
    } else {
      if (raw.length > 300) errors[s.key] = "At most 300 characters.";
      values.push([s.key, raw]);
    }
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  for (const [key, value] of values) {
    await query(
      "INSERT INTO module_setting (module_id, setting_key, setting_value, changed_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), changed_by = VALUES(changed_by)",
      [manifest.id, key, value, String(actor || "").slice(0, 64)]
    );
  }
  return { ok: true };
}

// The interface of a module (MODULE_API 1) --------------------------------------------------------------------

function createContext(manifest, folder, router) {
  const id = manifest.id;
  const prefix = tablePrefix(id);
  const base = `/m/${id}`;
  return Object.freeze({
    api: MODULE_API,
    id,
    version: manifest.version,
    base,
    router, // pages and endpoints under /m/<id>/; login, security token and layout data are already there
    requireLogin: (req, res, next) => {
      if (req.owner?.connected) return next();
      if (req.method === "GET" && !String(req.headers.accept || "").includes("application/json")) return res.redirect(303, `/?connect=1&next=${encodeURIComponent(base)}/`);
      return requireSession(req, res, next);
    },
    rateLimit: (name, max, seconds) => rateLimit(`module:${id}:${name}`, max, seconds),
    /** Render views/<name>.ejs of the module. An own page includes the app's partials (partials/head, header, footer);
     *  a tab in My Account is only the content, without them. */
    render: (res, name, locals = {}) => {
      if (!/^[a-z0-9_-]{1,60}$/.test(name)) throw new Error("view name not valid");
      if ("settings" in locals) throw new Error("the name \"settings\" is taken in views, use another one");
      return res.render(path.join(folder, "views", `${name}.ejs`), { title: manifest.name, ...locals, module: { id, name: manifest.name, version: manifest.version, base } });
    },
    settings: () => moduleSettings(manifest),
    network: () => getSetting("xrpl.network"),
    ledger: Object.freeze({
      request: (payload) => {
        if (!READ_COMMANDS.has(payload?.command)) throw new Error("this ledger command is not open to modules");
        return ledgerRequest({ ...payload });
      },
      /** Reserve in drops (BigInt): { reserveBase, reserveInc, validatedLedger } */
      figures: ledgerFigures,
      currencyName
    }),
    /** Ask the logged-in user to sign one change of their own account. Returns { sign_id } for openSign() in the browser. */
    requestSignature: (owner, transaction, options) => createSignRequest(owner, { id, permissions: manifest.permissions }, transaction, options),
    SignRequestError,
    db: Object.freeze({
      table: (name) => {
        if (!/^[a-z0-9_]{1,40}$/.test(name)) throw new Error("table name not valid");
        return `\`${prefix}${name}\``;
      },
      query
    }),
    log: logger.child({ module: id })
  });
}

// Start --------------------------------------------------------------------------------------------------------

async function loadOne(dir, id, version) {
  const manifest = readManifest(dir, id, version);
  if (manifest.id !== id || manifest.version !== version) throw new Error("module.json does not match the folder");
  const pending = await moduleMigrationsPending(getPool(), id);
  if (pending.length) throw new Error(`its database files are not applied (${pending.length})`);
  const folder = moduleFolder(dir, id, version);
  const mod = await within(import(pathToFileURL(path.join(folder, "index.js")).href), START_TIMEOUT_MS, "loading");
  if (typeof mod.register !== "function") throw new Error("index.js has no register()");
  const router = express.Router();
  await within(Promise.resolve(mod.register(createContext(manifest, folder, router))), START_TIMEOUT_MS, "register()");
  return { manifest, router, folder };
}

/** Load all installed modules. Never throws: a module that fails is listed as failed and the app starts without it. */
export async function loadInstalledModules({ dir = modulesDir(), stableMs = STABLE_MS } = {}) {
  loaded.clear();
  const state = readState(dir);
  const boots = readPlainJson(bootFile())?.modules || {};
  const starts = {};
  for (const [id, m] of state) starts[id] = { version: m.version, starts: boots[id]?.version === m.version ? Number(boots[id].starts) || 0 : 0 };
  for (const [id, m] of state) {
    const entry = { id, version: m.version, state: "failed", error: "", manifest: null, router: null, folder: "" };
    loaded.set(id, entry);
    try { entry.manifest = readManifest(dir, id, m.version); } catch {}
    if (starts[id].starts >= MAX_STARTS) {
      entry.error = `the app stopped ${MAX_STARTS} times while this module was starting`;
      logger.error({ module: id }, `[MODULES] left out: ${entry.error}`);
      continue;
    }
    starts[id].starts += 1;
    save(bootFile(), { modules: starts }); // before its code runs: if the app dies now, the next start knows
    try {
      Object.assign(entry, await loadOne(dir, id, m.version), { state: "loaded" });
      logger.info({ module: id, version: m.version }, "[MODULES] loaded");
    } catch (err) {
      entry.error = short(err);
      starts[id].starts = 0; // it failed cleanly, the app is fine: try again at the next start
      logger.error({ module: id, version: m.version, err: entry.error }, "[MODULES] not loaded");
    }
  }
  save(bootFile(), { modules: starts });
  if (state.size) {
    const t = setTimeout(() => {
      const now = readPlainJson(bootFile())?.modules || {};
      for (const id of Object.keys(now)) if (loaded.get(id)?.state === "loaded") now[id].starts = 0;
      save(bootFile(), { modules: now });
    }, stableMs);
    t.unref();
  }
  return loaded;
}

/**
 * A planned stop (restart, update, deploy) is not a crash: modules that started fine get their count cleared, so a few
 * quick restarts in a row do not leave a good module out. Called on SIGTERM / SIGINT.
 */
export function markCleanStop() {
  const now = readPlainJson(bootFile())?.modules;
  if (!now) return;
  let changed = false;
  for (const id of Object.keys(now)) {
    if (loaded.get(id)?.state === "loaded" && now[id].starts) { now[id].starts = 0; changed = true; }
  }
  if (changed) save(bootFile(), { modules: now });
}

/** The admin's "Try again": forget how often the app stopped while this module was starting. The restart follows. */
export function clearStartCount(id) {
  const now = readPlainJson(bootFile())?.modules || {};
  if (!now[id]) return;
  now[id].starts = 0;
  save(bootFile(), { modules: now });
}

/** Tell the updater what runs. Called when the app accepts connections. */
export function reportLoaded() {
  save(loadedFile(), { ready_at: new Date().toISOString(), modules: Object.fromEntries([...loaded].map(([id, m]) => [id, { version: m.version, state: m.state, error: m.error }])) });
}

/** An error nobody caught. If it comes from a module, switch that module off and keep the site up. Returns its id or null. */
export function blameModule(err, dir = modulesDir()) {
  const stack = String(err?.stack || "");
  for (const [id, m] of loaded) {
    if (m.state !== "loaded" || !stack.includes(`${path.join(dir, id)}${path.sep}`)) continue;
    m.state = "failed";
    m.error = `stopped after an error: ${short(err)}`;
    logger.error({ module: id, err: short(err), stack: stack.slice(0, 2000) }, "[MODULES] stopped after an error it did not handle");
    reportLoaded();
    return id;
  }
  return null;
}

// Use -----------------------------------------------------------------------------------------------------------

export const installedModule = (id) => loaded.get(id) || null;
export const installedModules = () => [...loaded.values()];

/** Loaded and not switched off by the admin (installed modules are on unless somebody switches them off). */
export async function activeInstalled() {
  if (!loaded.size) return [];
  const states = await moduleStates();
  return installedModules().filter((m) => m.state === "loaded" && states.get(m.id)?.enabled !== false);
}

/** Entries of the active modules in the main menu. */
export async function moduleMenu(connected) {
  return (await activeInstalled()).filter((m) => m.manifest.nav?.place === "menu" && (connected || !m.manifest.nav.login)).map((m) => ({ label: m.manifest.nav.label, href: `/m/${m.id}/` }));
}

const tabName = (id) => `m-${id}`; // also in the address: /account#m-<id>

/** Tabs of the active modules in My Account. The page loads a tab when the user opens it (public/js/account_modules.js). */
export async function moduleTabs() {
  return (await activeInstalled()).filter((m) => m.manifest.nav?.place === "account").map((m) => {
    const file = (name) => `/m/${m.id}/assets/${name}?v=${m.version}`;
    return { tab: tabName(m.id), name: m.manifest.name, label: m.manifest.nav.label, base: `/m/${m.id}`, js: file("tab.js"), css: fs.existsSync(path.join(m.folder, "public", "tab.css")) ? file("tab.css") : "" };
  });
}

/** Cards of the active modules on the default home page. Visitors get to the login first if a module needs one. */
export async function moduleCards(connected) {
  return (await activeInstalled()).filter((m) => m.manifest.nav).map((m) => {
    const page = m.manifest.nav.place === "account" ? `/account#${tabName(m.id)}` : `/m/${m.id}/`;
    const open = connected || !m.manifest.nav.login;
    return { id: m.id, name: m.manifest.name, description: m.manifest.description || "", open, href: open ? page : `/?connect=1&next=${encodeURIComponent(page)}` };
  });
}

/** /m/<id>/…: files in public/ under /m/<id>/assets/, everything else is the module's own router. */
export function modulePagesRouter() {
  const r = express.Router();
  r.use("/:id", async (req, res, next) => {
    const mod = (await activeInstalled()).find((m) => m.id === req.params.id);
    if (!mod) return next("router");
    if (req.method === "GET" && req.path === "/" && !req.originalUrl.split("?")[0].endsWith("/")) return res.redirect(302, `/m/${mod.id}/`);
    if (mod.manifest.nav?.place === "account" && req.method === "GET" && req.path === "/") {
      if (!req.get("X-Account-Tab")) return res.redirect(302, `/account#${tabName(mod.id)}`); // its page is the tab
      res.set("Cache-Control", "no-store");
    }
    if (req.path.startsWith("/assets/")) {
      req.url = req.url.slice("/assets".length);
      return express.static(path.join(mod.folder, "public"), { index: false, redirect: false, maxAge: 0 })(req, res, () => next("router"));
    }
    return rejectSeedPayloads(req, res, (e) => {
      if (e) return next(e);
      return mod.router(req, res, (err) => {
        if (!err) return next("router");
        if (err instanceof SignRequestError) {
          logger.warn({ module: mod.id, code: err.code, err: err.message }, "[MODULES] signature request refused");
          return res.status(err.status).json({ ok: false, error: err.message, code: err.code });
        }
        logger.error({ module: mod.id, err: short(err), path: req.path }, "[MODULES] request failed");
        if (res.headersSent) return next(err);
        if (req.method !== "GET" || String(req.headers.accept || "").includes("application/json")) return res.status(500).json({ ok: false, error: `${mod.manifest.name} had a problem. Please try again.`, code: "MODULE_ERROR" });
        return res.status(500).render("error", { title: mod.manifest.name, message: "This module had a problem. The rest of the site works." });
      });
    });
  });
  return r;
}
