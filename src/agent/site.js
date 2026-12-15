// A-204: published versions of the admin's pages. Each publish is a full, unchanged copy in its own folder
// (CUSTOM_DIR/versions/<n>); current.json names the one that is online. Undo = name another one. The folder belongs to the
// app user: the agent cannot reach it.
import fs from "node:fs";
import path from "node:path";
import { listSite, pathProblem, safeFile, siteDigest } from "./files.js";

const KEEP = 20;
const root = () => path.resolve(process.env.CUSTOM_DIR || ".dev/custom");
const versionDir = (n) => path.join(root(), "versions", String(n));
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};

export function currentVersion() {
  const n = readJson(path.join(root(), "current.json"))?.version;
  return Number.isInteger(n) && fs.existsSync(versionDir(n)) ? n : null;
}

function setCurrent(version) {
  const f = path.join(root(), "current.json");
  fs.writeFileSync(`${f}.tmp`, JSON.stringify({ version }) + "\n");
  fs.renameSync(`${f}.tmp`, f);
}

export function listVersions() {
  let names = [];
  try {
    names = fs.readdirSync(path.join(root(), "versions")).filter((n) => /^\d{1,9}$/.test(n));
  } catch {}
  return names
    .map((n) => ({ version: Number(n), ...readJson(path.join(versionDir(n), "meta.json")) }))
    .sort((a, b) => b.version - a.version);
}

/** Files of the online version (or another one). */
export function publishedFiles(version = currentVersion()) {
  return version === null ? [] : listSite(path.join(versionDir(version), "files")).files;
}

export function publishedFile(p, version = currentVersion()) {
  return version === null ? null : safeFile(path.join(versionDir(version), "files"), p);
}

/** Store files (Map path -> Buffer) as a new version and put it online. */
export function publishSite(files, { actor, note = "" }) {
  const next = Math.max(0, ...listVersions().map((v) => v.version)) + 1;
  const tmp = path.join(root(), `.new-${next}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, "files"), { recursive: true, mode: 0o750 });
  for (const [p, data] of files) {
    if (pathProblem(p)) throw new Error(`${p}: ${pathProblem(p)}`);
    const f = path.join(tmp, "files", p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data, { flag: "wx" });
  }
  const list = listSite(path.join(tmp, "files"));
  const meta = { at: new Date().toISOString(), actor: String(actor).slice(0, 64), note: String(note).slice(0, 200), files: list.files.length, bytes: list.bytes, digest: siteDigest(list.files) };
  fs.writeFileSync(path.join(tmp, "meta.json"), JSON.stringify(meta) + "\n");
  fs.mkdirSync(path.join(root(), "versions"), { recursive: true });
  fs.renameSync(tmp, versionDir(next));
  setCurrent(next);
  for (const v of listVersions().slice(KEEP)) if (v.version !== next) fs.rmSync(versionDir(v.version), { recursive: true, force: true });
  return next;
}

export function restoreVersion(version) {
  if (!Number.isInteger(version) || !fs.existsSync(path.join(versionDir(version), "files"))) return false;
  setCurrent(version);
  return true;
}

export const unpublish = () => setCurrent(null);

/** Offline, and every version is deleted. */
export function deleteVersions() {
  unpublish();
  fs.rmSync(path.join(root(), "versions"), { recursive: true, force: true });
}

/** /p/about -> about.html, /p/ -> index.html, /p/news/ -> news/index.html. `has(path)` says if a file exists. */
export async function resolvePage(request, has) {
  const p = String(request || "").replace(/\/+$/, "");
  const tries = p ? (pathProblem(p) ? [`${p}.html`, `${p}/index.html`] : [p]) : ["index.html"];
  for (const t of tries) if (!pathProblem(t) && (await has(t))) return t;
  return null;
}
