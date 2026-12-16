// Module package, format "xrpl-tools-package/1": one signed JSON file with the manifest and all files of a module.
//   { document: "<JSON string>", signature, key_id }   document = { format, manifest, files: { "path": "<base64>" } }
// The exact string is signed with the package key, so a changed byte is refused before anything is parsed. Files are
// written one by one from checked names; there is no archive format with links, owners or odd paths to worry about.
// Only Node's own modules are used here: the root updater runs this file.
import crypto from "node:crypto";
import { keyIdFor, publicKeyFromPrivate, signDocument, verifyDocument } from "../registry/sign.js";

export const PACKAGE_FORMAT = "xrpl-tools-package/1";
export const MODULE_API = 1; // the interface a module gets (src/modules/installed.js)
export const MAX_PACKAGE_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 400;
const MAX_CONTENT_BYTES = 5 * 1024 * 1024;

// No "--" and no "-" at the end: otherwise the tables of "shop--x" would carry the prefix of "shop" (tablePrefix).
export const MODULE_ID_RE = /^(?=.{2,40}$)[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
export const MODULE_VERSION_RE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
const PART_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/;
const TYPES = new Set(["js", "json", "ejs", "css", "svg", "png", "jpg", "jpeg", "webp", "woff2", "sql", "md", "txt"]);
const PERMISSION_RE = /^sign:(trustline-remove|offer-cancel|account-settings)$/;
const SETTING_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
const MIGRATION_RE = /^migrations\/\d{3}_[a-z0-9_]{1,60}\.sql$/;

/** Tables of a module start with this, so no module touches the app's or another module's tables by accident. */
export const tablePrefix = (id) => `mod_${id.replace(/-/g, "_")}__`;

export function compareModuleVersions(a, b) {
  const pa = MODULE_VERSION_RE.exec(String(a));
  const pb = MODULE_VERSION_RE.exec(String(b));
  if (!pa || !pb) throw new Error(`not a version: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) > Number(pb[i]) ? 1 : -1;
  return 0;
}

const fail = (msg) => { throw new Error(msg); };
const text = (v, max, what, { required = false } = {}) => {
  if (v === undefined && !required) return "";
  if (typeof v !== "string" || (required && !v.trim()) || v.length > max || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(v)) fail(`module.json: ${what} missing or not valid`);
  return v.trim();
};

export function validPath(p) {
  if (typeof p !== "string" || p.length > 200) return false;
  const parts = p.split("/");
  if (parts.length > 6 || !parts.every((x) => PART_RE.test(x) && !x.includes(".."))) return false;
  const name = parts.at(-1);
  return name === "LICENSE" || TYPES.has(name.split(".").at(-1).toLowerCase()) && name.includes(".");
}

/** module.json, checked and reduced to the known fields. Throws. */
export function normaliseManifest(m) {
  if (!m || typeof m !== "object" || Array.isArray(m)) fail("module.json is not an object");
  if (!MODULE_ID_RE.test(String(m.id))) fail("module.json: id not valid (a-z, 0-9 and single -)");
  if (!MODULE_VERSION_RE.test(String(m.version))) fail("module.json: version must look like 1.2.3");
  if (m.api !== MODULE_API) fail(`this module needs module interface ${Number(m.api) || "?"}; this app has ${MODULE_API}`);
  const permissions = m.permissions ?? [];
  if (!Array.isArray(permissions) || permissions.length > 20 || !permissions.every((p) => PERMISSION_RE.test(String(p)))) fail("module.json: permissions not valid");
  let nav = null;
  if (m.nav !== undefined && m.nav !== null) {
    if (!m.nav || typeof m.nav !== "object") fail("module.json: nav not valid");
    const place = m.nav.place ?? "menu"; // "account": a tab in My Account; "menu": an own entry in the main menu
    if (!["account", "menu"].includes(place)) fail("module.json: nav.place must be account or menu");
    nav = { place, label: text(m.nav.label, 24, "nav.label", { required: true }), login: place === "account" || m.nav.login === true };
  }
  const settings = m.settings ?? [];
  if (!Array.isArray(settings) || settings.length > 30) fail("module.json: settings not valid");
  const keys = new Set();
  return {
    id: m.id,
    name: text(m.name, 64, "name", { required: true }),
    version: m.version,
    api: MODULE_API,
    description: text(m.description, 300, "description", { required: true }),
    permissions: [...new Set(permissions)],
    nav,
    settings: settings.map((s) => {
      if (!s || !SETTING_KEY_RE.test(String(s.key)) || keys.has(s.key)) fail("module.json: setting key not valid or used twice");
      keys.add(s.key);
      const out = { key: s.key, label: text(s.label, 80, `label of ${s.key}`, { required: true }), help: text(s.help, 300, `help of ${s.key}`), type: s.type };
      if (s.type === "bool") return typeof s.default === "boolean" ? { ...out, default: s.default } : fail(`module.json: ${s.key} needs a default`);
      if (s.type === "text") return { ...out, default: text(s.default ?? "", 300, `default of ${s.key}`) };
      if (s.type === "int") {
        const { min = 0, max = 1_000_000_000, default: d } = s;
        if (![min, max, d].every(Number.isSafeInteger) || min > max || d < min || d > max) fail(`module.json: ${s.key} needs min, max and a default between them`);
        return { ...out, min, max, default: d };
      }
      return fail(`module.json: type of ${s.key} must be bool, int or text`);
    })
  };
}

/** Database files may only create, change or fill the module's own tables. */
function checkMigration(id, name, sql) {
  if (!MIGRATION_RE.test(name)) fail(`${name}: database files are named migrations/001_name.sql`);
  const prefix = tablePrefix(id);
  const statements = sql.replace(/--[^\n]*/g, "").split(";").map((s) => s.trim()).filter(Boolean);
  for (const s of statements) {
    const m = /^(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE|INSERT INTO|INSERT IGNORE INTO|UPDATE)\s+`?([A-Za-z0-9_]+)`?/i.exec(s);
    if (!m || !m[1].startsWith(prefix)) fail(`${name}: only CREATE TABLE IF NOT EXISTS, ALTER TABLE, INSERT and UPDATE on tables named ${prefix}… are allowed`);
  }
}

/** Check the content of a package. Returns { manifest, files: Map(path -> Buffer) }. Throws. */
export function readContent(doc) {
  if (!doc || doc.format !== PACKAGE_FORMAT) fail("not a module package of this format");
  const manifest = normaliseManifest(doc.manifest);
  if (!doc.files || typeof doc.files !== "object" || Array.isArray(doc.files)) fail("package has no files");
  const names = Object.keys(doc.files);
  if (!names.length || names.length > MAX_FILES) fail("package has no or too many files");
  const files = new Map();
  const seen = new Set();
  let total = 0;
  for (const name of names) {
    if (!validPath(name)) fail(`file name not allowed: ${String(name).slice(0, 80)}`);
    if (seen.has(name.toLowerCase())) fail(`file twice: ${name}`);
    seen.add(name.toLowerCase());
    const b64 = doc.files[name];
    if (typeof b64 !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) fail(`file not readable: ${name}`);
    const data = Buffer.from(b64, "base64");
    total += data.length;
    if (total > MAX_CONTENT_BYTES) fail("package is too large");
    files.set(name, data);
  }
  // A name can't be a file and a folder at once.
  for (const name of names) {
    const parts = name.toLowerCase().split("/");
    for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join("/"))) fail(`file and folder with the same name: ${name}`);
  }
  for (const need of ["module.json", "package.json", "index.js"]) if (!files.has(need)) fail(`${need} is missing`);
  if (manifest.nav?.place === "account" && !files.has("public/tab.js")) fail("public/tab.js is missing: a tab in My Account needs it");
  let own = null;
  try { own = normaliseManifest(JSON.parse(files.get("module.json").toString("utf8"))); } catch (err) { fail(`module.json: ${err.message}`); }
  if (JSON.stringify(own) !== JSON.stringify(manifest)) fail("module.json differs from the manifest of the package");
  let pkg = null;
  try { pkg = JSON.parse(files.get("package.json").toString("utf8")); } catch {}
  if (pkg?.type !== "module") fail('package.json needs "type": "module"');
  for (const [name, data] of files) if (name.startsWith("migrations/")) checkMigration(manifest.id, name, data.toString("utf8"));
  return { manifest, files };
}

export const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

/** Build and sign. files: { path: Buffer }. Returns the package as a string (the bytes that are published). */
export function buildPackage({ manifest, files, privateKey }) {
  const sorted = Object.keys(files).sort();
  const doc = { format: PACKAGE_FORMAT, manifest: normaliseManifest(manifest), files: Object.fromEntries(sorted.map((n) => [n, Buffer.from(files[n]).toString("base64")])) };
  readContent(doc);
  const document = JSON.stringify(doc);
  const out = JSON.stringify({ document, signature: signDocument(document, privateKey), key_id: keyIdFor(publicKeyFromPrivate(privateKey)) });
  if (out.length > MAX_PACKAGE_BYTES) fail("package is too large");
  return out;
}

/** Check signature first, then the content. raw: Buffer or string. Returns { manifest, files, keyId, sha256, size }. Throws. */
export function openPackage(raw, keys) {
  const data = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), "utf8");
  if (data.length > MAX_PACKAGE_BYTES) fail("package is too large");
  if (!keys?.length) fail("this server trusts no package key yet");
  let body = null;
  try { body = JSON.parse(data.toString("utf8")); } catch { fail("package is not readable"); }
  if (typeof body?.document !== "string" || typeof body.signature !== "string") fail("package is not signed");
  const key = keys.find((k) => verifyDocument(body.document, body.signature, k));
  if (!key) fail("the signature of the package is not valid: it was changed or comes from somebody else");
  return { ...readContent(JSON.parse(body.document)), keyId: keyIdFor(key), sha256: sha256(data), size: data.length };
}
