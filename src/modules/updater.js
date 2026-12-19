// Carries out one module request of the admin panel: install (or update), step back, uninstall. Runs as root on a server
// (scripts/module-updater.js, started by the updater timer) and as the developer on localhost (scripts/dev.js).
// The request names only an id and a version. What gets installed is decided by the signature of the package, checked here.
// Every step that needs network, database or the app's settings is done by the app's own user through `hooks`.
import fs from "node:fs";
import path from "node:path";
import { MODULE_ID_RE, MODULE_VERSION_RE, MAX_PACKAGE_BYTES, compareModuleVersions, openPackage } from "./package.js";
import { activate, cleanup, readPlainJson, readState, remove, stepBack, unpack, writeJson } from "./store.js";

const ACTIONS = ["install", "back", "uninstall", "retry"];
const oneLine = (v) => String(v || "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300);

export function readRequest(file) {
  const r = readPlainJson(file, 4096);
  if (!r || !ACTIONS.includes(r.action) || !MODULE_ID_RE.test(String(r.id))) return null;
  if (r.action === "install" && !MODULE_VERSION_RE.test(String(r.version))) return null;
  return { action: r.action, id: r.id, version: r.action === "install" ? r.version : "", wipe: r.action === "uninstall" && r.wipe === true };
}

/**
 * paths: { modulesDir, requestFile, statusFile, loadedFile, statusMode, onStatus }
 * hooks: { fetch(id, version) -> Buffer, migrate(id), wipe(id), restart() } (all may be async and may throw)
 * Returns the last status, or null when there was no request.
 */
export async function runModuleRequest({ paths, keys, hooks, waitMs = 90_000, pollMs = 500 }) {
  const { modulesDir: dir, requestFile, statusFile, loadedFile } = paths;
  let there = false;
  try { fs.lstatSync(requestFile); there = true; } catch {}
  if (!there) return null;
  const req = readRequest(requestFile);
  fs.rmSync(requestFile, { force: true, recursive: false });
  const report = (state, message = "") => {
    const s = { state, action: req?.action || "", id: req?.id || "", version: req?.version || "", message: oneLine(message), at: new Date().toISOString() };
    writeJson(statusFile, s, 0o640);
    paths.onStatus?.(statusFile);
    return s;
  };
  if (!req) return report("failed", "The request was not valid. Nothing was changed.");

  // After a restart the app writes which modules it loaded. Only an answer from after the restart counts.
  const started = async (want) => {
    const since = Date.now();
    try {
      await hooks.restart();
    } catch (err) {
      return { ok: false, error: `the app could not be restarted (${oneLine(err.message).slice(0, 120)})` };
    }
    while (Date.now() - since < waitMs) {
      const l = readPlainJson(loadedFile);
      if (l && Date.parse(l.ready_at) >= since) {
        const m = l.modules?.[req.id];
        if (!want) return m ? { ok: false, error: "the module is still loaded" } : { ok: true };
        return m?.version === want && m.state === "loaded" ? { ok: true } : { ok: false, error: oneLine(m?.error) || "the module did not start" };
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
    return { ok: false, error: "the app did not come back in time" };
  };
  const undo = async () => {
    const back = stepBack(dir, req.id);
    const r = await started(back);
    cleanup(dir, req.id);
    return back ? (r.ok ? `Version ${back} runs again.` : `Version ${back} is installed again but did not start: ${r.error}.`) : "The module was removed again.";
  };

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    const now = readState(dir).get(req.id);

    if (req.action === "install") {
      report("running", `Loading version ${req.version}.`);
      if (now && compareModuleVersions(req.version, now.version) <= 0) return report("failed", `Version ${now.version} is installed already. Nothing was changed.`);
      let pkg;
      try {
        const raw = await hooks.fetch(req.id, req.version);
        if (raw.length > MAX_PACKAGE_BYTES) throw new Error("package is too large");
        pkg = openPackage(raw, keys);
        if (pkg.manifest.id !== req.id || pkg.manifest.version !== req.version) throw new Error("the package is for another module or version");
      } catch (err) {
        return report("failed", `Not installed: ${err.message}. Nothing was changed.`);
      }
      unpack(dir, pkg);
      report("running", `Starting version ${req.version}.`);
      activate(dir, pkg.manifest, pkg.sha256);
      let problem = "";
      try {
        await hooks.migrate(req.id);
      } catch (err) {
        problem = `the database files failed: ${err.message}`;
      }
      if (!problem) {
        const r = await started(req.version);
        if (!r.ok) problem = r.error;
      }
      if (problem) return report("failed", `Version ${req.version} was not kept: ${oneLine(problem).slice(0, 160)}. ${await undo()}`);
      cleanup(dir, req.id);
      return report("success", now ? `Updated from ${now.version} to ${req.version}.` : `Version ${req.version} is installed.`);
    }

    if (!now) return report("failed", "This module is not installed.");

    if (req.action === "back") {
      if (!now.previous) return report("failed", "There is no earlier version on this server.");
      report("running", `Going back to ${now.previous}.`);
      const back = stepBack(dir, req.id);
      const r = await started(back);
      cleanup(dir, req.id);
      return report(r.ok ? "success" : "failed", back ? (r.ok ? `Version ${back} runs again.` : `Version ${back} did not start: ${r.error}.`) : "The earlier version is gone; the module was removed.");
    }

    if (req.action === "retry") {
      // The app cleared the module's start count; a restart starts it again (same version, nothing on disk changes).
      report("running", `Starting version ${now.version} again.`);
      const r = await started(now.version);
      return report(r.ok ? "success" : "failed", r.ok ? `Version ${now.version} runs again.` : `Version ${now.version} did not start: ${r.error}.`);
    }

    report("running", "Removing the module.");
    const files = path.join(dir, req.id);
    if (req.wipe) await hooks.wipe(req.id); // first: if that fails, the module is still there and the admin can retry
    remove(dir, req.id);
    const r = await started(null);
    if (!r.ok) return report("failed", `${files} is deleted, but: ${r.error}.`);
    return report("success", req.wipe ? "The module and its data are deleted." : "The module is removed. Its data is kept.");
  } catch (err) {
    return report("failed", `Something went wrong: ${err.message}`);
  }
}
