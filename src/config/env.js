// Bootstrap configuration: only values that must exist before anyone can log in.
// Everything else lives in the admin panel (see src/config/settings.js).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { isValidClassicAddress } from "xrpl";

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const APP_VERSION = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8")).version;

// Installed servers keep config in /etc/xrpl-tools/env (ENV_FILE); development uses ./.env.
dotenv.config({ path: process.env.ENV_FILE || path.join(process.cwd(), ".env") });

function str(name, fallback = "") {
  const v = process.env[name];
  return v === undefined || v === null ? fallback : String(v).trim();
}

function int(name, fallback) {
  const raw = str(name, "");
  if (raw === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) ? n : NaN;
}

function decodeKey(raw) {
  if (!raw) return null;
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, "hex");
  try {
    const b = Buffer.from(raw, "base64");
    if (b.length === 32) return b;
  } catch {}
  return null;
}

export function loadEnv() {
  const problems = [];
  const nodeEnv = str("NODE_ENV", "development");
  const isProd = nodeEnv === "production";
  const isTest = nodeEnv === "test";

  const port = int("PORT", 5890);
  // Installed servers listen on 127.0.0.1 behind nginx (install.sh sets BIND_HOST); dev listens everywhere.
  const bindHost = str("BIND_HOST", "");
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("PORT must be an integer 1-65535");

  const publicUrl = str("PUBLIC_URL", `http://localhost:${Number.isInteger(port) ? port : 5890}`).replace(/\/+$/, "");
  let publicOrigin = "";
  let publicHost = "";
  try {
    const u = new URL(publicUrl);
    if (!/^https?:$/.test(u.protocol)) throw new Error("protocol");
    publicOrigin = u.origin;
    publicHost = u.hostname;
    // ALLOW_HTTP_PUBLIC_URL=1 is only for installer test runs without TLS (install.sh --no-tls).
    if (isProd && u.protocol !== "https:" && !/^(1|true|yes)$/i.test(str("ALLOW_HTTP_PUBLIC_URL", ""))) {
      problems.push("PUBLIC_URL must use https in production");
    }
  } catch {
    problems.push("PUBLIC_URL must be an absolute http(s) URL");
  }

  // After a domain move: the address this site had before. Requests for it get a 301 to PUBLIC_URL, except the pages
  // that must stay there (passkey related origins, the wallet vault move). Passkeys stay registered for its domain.
  const previousUrl = str("PREVIOUS_PUBLIC_URL", "").replace(/\/+$/, "");
  let previousOrigin = "";
  let previousHost = "";
  if (previousUrl) {
    try {
      const u = new URL(previousUrl);
      if (!/^https?:$/.test(u.protocol) || u.pathname !== "/" || u.search) throw new Error("form");
      if (u.origin === publicOrigin) throw new Error("same");
      previousOrigin = u.origin;
      previousHost = u.hostname;
    } catch (err) {
      problems.push(err.message === "same" ? "PREVIOUS_PUBLIC_URL must differ from PUBLIC_URL" : "PREVIOUS_PUBLIC_URL must be an http(s) address without a path");
    }
  }

  const mysql = {
    host: str("MYSQL_HOST", "127.0.0.1"),
    port: int("MYSQL_PORT", 3306),
    user: str("MYSQL_USER", ""),
    password: str("MYSQL_PASSWORD", ""),
    database: str("MYSQL_DB", "xrpl_tools"),
    socketPath: str("MYSQL_SOCKET", "")
  };
  if (!mysql.user) problems.push("MYSQL_USER is required");
  if (!Number.isInteger(mysql.port)) problems.push("MYSQL_PORT must be an integer");
  if (!/^[A-Za-z0-9_]+$/.test(mysql.database)) problems.push("MYSQL_DB must be letters, digits or _");

  // Personal mode (install.sh --local): this computer only, no domain, no proxy. The app must be opened as
  // http://localhost:PORT (passkeys need a name, not an IP address) and listens on the loopback address only.
  const localOnly = /^(1|true|yes)$/i.test(str("XT_LOCAL", ""));
  if (localOnly) {
    if (publicHost !== "localhost") problems.push("XT_LOCAL needs PUBLIC_URL http://localhost:PORT");
    if (!["127.0.0.1", "::1", "localhost"].includes(bindHost)) problems.push("XT_LOCAL needs BIND_HOST 127.0.0.1");
  }

  const redisUrl = str("REDIS_URL", "redis://127.0.0.1:6379/0");
  if (!/^(rediss?:\/\/|unix:\/\/\/)/.test(redisUrl)) problems.push("REDIS_URL must start with redis://, rediss:// or unix:///");
  const redisPrefix = str("REDIS_PREFIX", "xt:");

  const sessionSecret = str("SESSION_SECRET", "");
  if (sessionSecret.length < 32) problems.push("SESSION_SECRET must be at least 32 characters");

  const settingsKey = decodeKey(str("SETTINGS_ENC_KEY", ""));
  if (!settingsKey) problems.push("SETTINGS_ENC_KEY must be 32 bytes (64 hex chars or base64)");

  const adminWalletsRaw = str("ADMIN_WALLETS", "");
  const adminWallets = adminWalletsRaw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  for (const w of adminWallets) {
    if (!isValidClassicAddress(w)) problems.push(`ADMIN_WALLETS contains an invalid XRPL address: ${w}`);
  }
  // No ADMIN_WALLETS is fine: the first admin is claimed in the setup wizard (/setup).

  const registryHub = /^(1|true|yes)$/i.test(str("REGISTRY_HUB", ""));
  const registrySigningKey = str("REGISTRY_SIGNING_KEY", "");
  if (registryHub && !registrySigningKey) problems.push("REGISTRY_SIGNING_KEY is required when REGISTRY_HUB=1 (run: npm run registry:keygen)");
  const repositoriesDir = path.resolve(str("REPOSITORIES_DIR", path.join(APP_ROOT, "repositories")));

  return {
    problems,
    env: Object.freeze({
      nodeEnv,
      isProd,
      isTest,
      port,
      bindHost,
      publicUrl,
      publicOrigin,
      publicHost,
      previousOrigin,
      previousHost,
      mysql: Object.freeze(mysql),
      redisUrl,
      redisPrefix,
      sessionSecret,
      settingsKey,
      adminWallets: Object.freeze(adminWallets),
      registryHub,
      // key from the module hub for a larger AMM limit (sent only to the hub, over https or to this computer)
      ammHubKey: str("AMM_HUB_KEY"),
      // our own apps only: send public page views to the hub's cookie-free statistics (needs AMM_HUB_KEY)
      statsToHub: str("STATS_TO_HUB") === "true" && Boolean(str("AMM_HUB_KEY")),
      registrySigningKey,
      repositoriesDir,
      version: APP_VERSION,
      logLevel: str("LOG_LEVEL", isTest ? "silent" : "info"),
      localOnly,
      trustProxy: /^(0|false|no|off)$/i.test(str("TRUST_PROXY", "loopback")) ? false : str("TRUST_PROXY", "loopback")
    })
  };
}

let cached = null;
export function getEnv() {
  if (cached) return cached;
  const { problems, env } = loadEnv();
  if (problems.length) {
    const msg = ["Configuration problems (fix .env, see .env.example):", ...problems.map((p) => `  - ${p}`)].join("\n");
    const err = new Error(msg);
    err.code = "CONFIG_INVALID";
    err.problems = problems;
    throw err;
  }
  cached = env;
  return env;
}

// Tests swap env between runs.
export function resetEnvCache() {
  cached = null;
}
