// Registry document format "xrpl-tools-registry/1" (Sprint 2, IN-301).
export const REGISTRY_FORMAT = "xrpl-tools-registry/1";
export const MODULE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STATUSES = ["available", "coming_soon", "deprecated"];
const ACRONYMS = new Set(["nft", "iou", "dex", "amm", "xrp", "xrpl", "api", "dao", "ui"]);

/** "nft-creator" -> "NFT Creator" */
export function nameFromId(id) {
  return id.split("-").filter(Boolean).map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(" ");
}

function text(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** Normalise one module entry (from module.json or a received document). Throws on an invalid id. */
export function normaliseModule(id, meta = {}) {
  if (!MODULE_ID_RE.test(String(id))) throw new Error(`invalid module id: ${id}`);
  const pricingType = meta?.pricing?.type === "paid" ? "paid" : "free";
  const xrp = Number(meta?.pricing?.xrp);
  const repo = text(meta.repo, 300);
  return {
    id,
    name: text(meta.name, 64) || nameFromId(id),
    description: text(meta.description, 300),
    version: text(meta.version, 32),
    repo: /^https:\/\//.test(repo) ? repo : "",
    min_root_version: text(meta.min_root_version, 32),
    pricing: pricingType === "paid" && Number.isFinite(xrp) && xrp >= 0 ? { type: "paid", xrp } : { type: "free" },
    status: STATUSES.includes(meta.status) ? meta.status : "coming_soon",
    package: packageInfo(meta.package)
  };
}

/** What can be installed: { version, sha256, size, api, permissions, notes }, or null. */
function packageInfo(p) {
  if (!p || typeof p !== "object" || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(String(p.version)) || !/^[0-9a-f]{64}$/.test(String(p.sha256))) return null;
  if (!Number.isSafeInteger(p.size) || p.size <= 0) return null;
  return {
    version: p.version,
    sha256: p.sha256,
    size: p.size,
    api: Number.isSafeInteger(p.api) ? p.api : 0,
    permissions: Array.isArray(p.permissions) ? p.permissions.filter((x) => typeof x === "string" && /^[a-z:-]{1,60}$/.test(x)).slice(0, 20) : [],
    notes: text(p.notes, 2000)
  };
}

/** Validate a parsed document received from a hub. Returns the normalised document or throws. */
export function validateDocument(doc) {
  if (!doc || typeof doc !== "object") throw new Error("document is not an object");
  if (doc.format !== REGISTRY_FORMAT) throw new Error(`unknown format ${String(doc.format).slice(0, 40)}`);
  const issued = Date.parse(doc.issued_at);
  if (!Number.isFinite(issued)) throw new Error("issued_at missing");
  if (!Array.isArray(doc.modules) || doc.modules.length > 500) throw new Error("modules must be a list (max 500)");
  const seen = new Set();
  const modules = [];
  for (const m of doc.modules) {
    const mod = normaliseModule(m?.id, m);
    if (seen.has(mod.id)) throw new Error(`duplicate module ${mod.id}`);
    seen.add(mod.id);
    modules.push(mod);
  }
  return { format: doc.format, hub: text(doc.hub, 200), issued_at: new Date(issued).toISOString(), modules };
}
