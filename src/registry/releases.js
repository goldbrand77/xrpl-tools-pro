// Release channel (Sprint 3, R-401): the hub publishes the list of releases, signed with the same
// Ed25519 key as the module list. Installations only install a release whose tag resolves to the
// commit named here, so a moved tag or a changed repository is refused.
import fs from "node:fs/promises";
import path from "node:path";
import { getEnv } from "../config/env.js";
import { signDocument, publicKeyFromPrivate, keyIdFor } from "./sign.js";

export const RELEASES_FORMAT = "xrpl-tools-releases/1";
export const VERSION_RE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-rc\.(\d{1,4}))?$/;
export const COMMIT_RE = /^[0-9a-f]{40}$/;
export const CHANNELS = ["stable", "beta"];
export const ROLLOUT_DELAY_MS = 24 * 3600 * 1000;
const MAX_RELEASES = 200;

/** Compare two versions ("0.3.0", "0.3.0-rc.2"). A release candidate sorts before its final release. */
export function compareVersions(a, b) {
  const pa = VERSION_RE.exec(String(a).replace(/^v/, ""));
  const pb = VERSION_RE.exec(String(b).replace(/^v/, ""));
  if (!pa || !pb) throw new Error(`not a version: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return Math.sign(d);
  }
  const ra = pa[4] === undefined ? Infinity : Number(pa[4]);
  const rb = pb[4] === undefined ? Infinity : Number(pb[4]);
  return ra === rb ? 0 : ra > rb ? 1 : -1;
}

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const iso = (v, field) => {
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new Error(`${field} missing or invalid`);
  return new Date(t).toISOString();
};

/** Normalise one release entry (hub file or received document). Throws when it is not usable. */
export function normaliseRelease(r) {
  if (!r || typeof r !== "object") throw new Error("release is not an object");
  const version = String(r.version || "");
  const m = VERSION_RE.exec(version);
  if (!m) throw new Error(`invalid version ${version.slice(0, 40)}`);
  const tag = String(r.tag || "");
  if (tag !== `v${version}`) throw new Error(`tag of ${version} must be v${version}`);
  const commit = String(r.commit || "").toLowerCase();
  if (!COMMIT_RE.test(commit)) throw new Error(`commit of ${version} must be a full 40-character git hash`);
  const channel = CHANNELS.includes(r.channel) ? r.channel : "stable";
  if (m[4] !== undefined && channel !== "beta") throw new Error(`release candidate ${version} must be in the beta channel`);
  const minFrom = text(r.min_from, 32).replace(/^v/, "");
  if (minFrom && !VERSION_RE.test(minFrom)) throw new Error(`min_from of ${version} is not a version`);
  const ext = r.extension_api === undefined ? 1 : Number(r.extension_api);
  if (!Number.isInteger(ext) || ext < 1 || ext > 1000) throw new Error(`extension_api of ${version} must be a whole number ≥ 1`);
  const publishedAt = iso(r.published_at, "published_at");
  return {
    version,
    tag,
    commit,
    channel,
    security: r.security === true,
    notes: text(r.notes, 2000),
    min_from: minFrom,
    extension_api: ext,
    published_at: publishedAt,
    rollout_at: r.rollout_at === undefined ? publishedAt : iso(r.rollout_at, "rollout_at")
  };
}

/** Validate a parsed document received from a hub. Returns the normalised document or throws. */
export function validateReleasesDocument(doc) {
  if (!doc || typeof doc !== "object") throw new Error("document is not an object");
  if (doc.format !== RELEASES_FORMAT) throw new Error(`unknown format ${String(doc.format).slice(0, 40)}`);
  const issued = Date.parse(doc.issued_at);
  if (!Number.isFinite(issued)) throw new Error("issued_at missing");
  if (!Array.isArray(doc.releases) || doc.releases.length > MAX_RELEASES) throw new Error(`releases must be a list (max ${MAX_RELEASES})`);
  const seen = new Set();
  const releases = [];
  for (const r of doc.releases) {
    const rel = normaliseRelease(r);
    if (seen.has(rel.version)) throw new Error(`duplicate release ${rel.version}`);
    seen.add(rel.version);
    releases.push(rel);
  }
  releases.sort((a, b) => compareVersions(b.version, a.version));
  return { format: doc.format, hub: text(doc.hub, 200), issued_at: new Date(issued).toISOString(), releases };
}

// Hub side ------------------------------------------------------------------------------------------

/** releases.json lives next to the module folders: <LIB>/releases.json on an install. */
export function releasesFile() {
  const env = getEnv();
  return process.env.RELEASES_FILE ? path.resolve(process.env.RELEASES_FILE) : path.join(path.dirname(env.repositoriesDir), "releases.json");
}

export async function readReleasesFile(file = releasesFile()) {
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const list = JSON.parse(raw);
  if (!Array.isArray(list)) throw new Error("releases.json must hold a list");
  return list.map(normaliseRelease).sort((a, b) => compareVersions(b.version, a.version));
}

const CACHE_MS = 60_000;
let cached = null;

/** The signed releases response: { document (JSON string), signature, key_id }. */
export async function signedReleases({ fresh = false } = {}) {
  // Signed again after a minute, or as soon as releases.json changes (a publish shows up right away).
  let mtime = 0;
  try {
    mtime = (await fs.stat(releasesFile())).mtimeMs;
  } catch {}
  if (!fresh && cached && cached.mtime === mtime && Date.now() - cached.at < CACHE_MS) return cached.body;
  const env = getEnv();
  const document = JSON.stringify({
    format: RELEASES_FORMAT,
    hub: env.publicUrl,
    issued_at: new Date().toISOString(),
    releases: await readReleasesFile()
  });
  const body = {
    document,
    signature: signDocument(document, env.registrySigningKey),
    key_id: keyIdFor(publicKeyFromPrivate(env.registrySigningKey))
  };
  cached = { at: Date.now(), mtime, body };
  return body;
}
