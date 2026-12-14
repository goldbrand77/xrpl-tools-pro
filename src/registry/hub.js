// Registry hub (REGISTRY_HUB=1): the module list is the set of folders in REPOSITORIES_DIR (decision I7).
// A folder may hold module.json to override name, description, version, repo, pricing and status.
import fs from "node:fs/promises";
import path from "node:path";
import { getEnv } from "../config/env.js";
import { logger } from "../lib/logger.js";
import { REGISTRY_FORMAT, MODULE_ID_RE, normaliseModule } from "./format.js";
import { signDocument, publicKeyFromPrivate, keyIdFor } from "./sign.js";

const CACHE_MS = 60_000;
let cached = null;

export async function scanRepositories(dir) {
  let entries = [];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const modules = [];
  for (const e of entries) {
    if (!e.isDirectory() || !MODULE_ID_RE.test(e.name)) continue;
    let meta = {};
    try {
      meta = JSON.parse(await fs.readFile(path.join(dir, e.name, "module.json"), "utf8"));
    } catch (err) {
      if (err.code !== "ENOENT") logger.warn({ module: e.name, err: err.message }, "[REGISTRY] module.json ignored");
    }
    modules.push(normaliseModule(e.name, meta));
  }
  return modules.sort((a, b) => a.id.localeCompare(b.id));
}

/** The signed registry response: { document (JSON string), signature, key_id }. */
export async function signedRegistry({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.body;
  const env = getEnv();
  const doc = {
    format: REGISTRY_FORMAT,
    hub: env.publicUrl,
    issued_at: new Date().toISOString(),
    modules: await scanRepositories(env.repositoriesDir)
  };
  const document = JSON.stringify(doc);
  const body = {
    document,
    signature: signDocument(document, env.registrySigningKey),
    key_id: keyIdFor(publicKeyFromPrivate(env.registrySigningKey))
  };
  cached = { at: Date.now(), body };
  return body;
}

/** Public identity of this hub (null when not in hub mode): what installations must trust. */
export function hubIdentity() {
  const env = getEnv();
  if (!env.registryHub || !env.registrySigningKey) return null;
  const publicKey = publicKeyFromPrivate(env.registrySigningKey);
  return { publicKey, keyId: keyIdFor(publicKey), repositoriesDir: env.repositoriesDir };
}
