// Installed modules on disk. The folder belongs to root on a server (the app can read it, not change it):
//   state.json                      { modules: { "<id>": { version, previous, sha256, installed_at } } }
//   <id>/<version>/…                files of one version; the current and the previous version stay
// Only Node's own modules are used here: the root updater runs this file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODULE_ID_RE, MODULE_VERSION_RE, compareModuleVersions, normaliseManifest } from "./package.js";

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const modulesDir = () => (process.env.MODULES_DIR ? path.resolve(process.env.MODULES_DIR) : path.join(APP_ROOT, ".dev", "modules"));
export const moduleFolder = (dir, id, version) => path.join(dir, id, version);

/** Read a small JSON file that may have been put there by somebody else: no links, no pipes, no large files. */
export function readPlainJson(file, max = 64 * 1024) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    return JSON.parse(fs.readFileSync(fd, "utf8"));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function writeJson(file, value, mode = 0o644) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value) + "\n", { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

/** Map id -> { version, previous, sha256, installed_at }. Odd entries are left out. */
export function readState(dir = modulesDir()) {
  const out = new Map();
  for (const [id, m] of Object.entries(readPlainJson(path.join(dir, "state.json"))?.modules || {})) {
    if (!MODULE_ID_RE.test(id) || !MODULE_VERSION_RE.test(String(m?.version))) continue;
    out.set(id, {
      version: m.version,
      previous: MODULE_VERSION_RE.test(String(m.previous)) ? m.previous : null,
      sha256: String(m.sha256 || "").slice(0, 64),
      installed_at: String(m.installed_at || "").slice(0, 30)
    });
  }
  return out;
}

function writeState(dir, state) {
  writeJson(path.join(dir, "state.json"), { modules: Object.fromEntries(state) });
}

export function readManifest(dir, id, version) {
  return normaliseManifest(JSON.parse(fs.readFileSync(path.join(moduleFolder(dir, id, version), "module.json"), "utf8")));
}

/** Write the files of a checked package next to the others. Nothing uses them until activate(). */
export function unpack(dir, { manifest, files }) {
  fs.mkdirSync(path.join(dir, manifest.id), { recursive: true, mode: 0o755 });
  const target = moduleFolder(dir, manifest.id, manifest.version);
  const tmp = `${target}.tmp-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    fs.mkdirSync(tmp, { mode: 0o755 });
    for (const [name, data] of files) {
      const file = path.join(tmp, name);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
      fs.writeFileSync(file, data, { flag: "wx", mode: 0o644 });
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  return target;
}

export function activate(dir, manifest, sha256) {
  const state = readState(dir);
  const old = state.get(manifest.id);
  if (old && compareModuleVersions(manifest.version, old.version) <= 0) throw new Error(`version ${old.version} is installed already; older or equal versions are refused`);
  state.set(manifest.id, { version: manifest.version, previous: old?.version || null, sha256, installed_at: new Date().toISOString() });
  writeState(dir, state);
}

/** Back to the previous version, or out when there is none. Returns the version that is active now, or null. */
export function stepBack(dir, id) {
  const state = readState(dir);
  const now = state.get(id);
  if (!now) return null;
  const back = now.previous && fs.existsSync(path.join(moduleFolder(dir, id, now.previous), "module.json")) ? now.previous : null;
  if (back) state.set(id, { version: back, previous: null, sha256: "", installed_at: new Date().toISOString() });
  else state.delete(id);
  writeState(dir, state);
  return back;
}

export function remove(dir, id) {
  const state = readState(dir);
  state.delete(id);
  writeState(dir, state);
  fs.rmSync(path.join(dir, id), { recursive: true, force: true });
}

/** Delete versions nobody needs any more: everything but the current and the previous one. */
export function cleanup(dir, id) {
  const s = readState(dir).get(id);
  let names = [];
  try { names = fs.readdirSync(path.join(dir, id)); } catch { return; }
  for (const n of names) if (n !== s?.version && n !== s?.previous) fs.rmSync(path.join(dir, id, n), { recursive: true, force: true });
}
