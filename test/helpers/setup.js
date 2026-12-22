// Test environment: private dev MySQL (:3307, database xrpl_tools_test) and Redis (:6391, db 1).
// Start them with `npm run dev:services`. Override with TEST_MYSQL_* / TEST_REDIS_URL.
import crypto from "node:crypto";
import xrpl from "xrpl";

export const adminWallet = xrpl.Wallet.fromSeed("sEdTM1uX8pu2do5XvTnutH6HsouMaM2"); // test-only key, never funded on mainnet

Object.assign(process.env, {
  XAMAN_SOCKET_URL: "ws://127.0.0.1:9/sign/", // never Xaman's real WebSocket in tests
  ENV_FILE: "/dev/null", // never read the developer's .env in tests
  NODE_ENV: "test",
  LOG_LEVEL: process.env.TEST_LOG || "silent",
  PORT: "5890",
  PUBLIC_URL: "http://localhost:5890",
  MYSQL_HOST: process.env.TEST_MYSQL_HOST || "127.0.0.1",
  MYSQL_PORT: process.env.TEST_MYSQL_PORT || "3307",
  MYSQL_USER: process.env.TEST_MYSQL_USER || "root",
  MYSQL_PASSWORD: process.env.TEST_MYSQL_PASSWORD || "",
  MYSQL_DB: process.env.TEST_MYSQL_DB || "xrpl_tools_test",
  REDIS_URL: process.env.TEST_REDIS_URL || "redis://127.0.0.1:6391/1",
  REDIS_PREFIX: "xttest:",
  SESSION_SECRET: "test-session-secret-0123456789abcdef-0123456789",
  SETTINGS_ENC_KEY: crypto.createHash("sha256").update("test-key").digest("hex"),
  ADMIN_WALLETS: adminWallet.classicAddress,
  MODULES_DIR: "/nonexistent/modules" // never load the modules of the developer
});
for (const k of Object.keys(process.env)) {
  if (/^(XAMAN|WALLETCONNECT|XRPL_NODE|XRPL_NETWORK|WEBAUTHN|APP_|REGISTRY_|HUB_|PRICE_|REPOSITORIES_DIR|PAYMENTS_|RELEASES_FILE|UPDATES_|UPDATER_|XT_CLI|AMM_)/.test(k)) delete process.env[k];
}
// The classic home page for the tests of its parts (price, module cards); test/amm-home.test.js switches to the universe.
process.env.APP_HOME = "classic";
// A test file can change env before importing this helper: process.env.TEST_ENV_OVERRIDES = JSON.stringify({...}).
Object.assign(process.env, JSON.parse(process.env.TEST_ENV_OVERRIDES || "{}"));

const { getPool, query, closePool } = await import("../../src/db/mysql.js");
const { getRedis, closeRedis } = await import("../../src/db/redis.js");
const { migrate } = await import("../../src/db/migrate.js");
const { resetSettingsCache } = await import("../../src/services/settings.js");
const { resetSetupCache } = await import("../../src/services/setup.js");
const { createApp } = await import("../../src/app.js");
const supertest = (await import("supertest")).default;

export async function resetDatabase() {
  const rows = await query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()");
  await query("SET FOREIGN_KEY_CHECKS = 0");
  for (const r of rows) await query(`DROP TABLE IF EXISTS \`${r.t}\``);
  await query("SET FOREIGN_KEY_CHECKS = 1");
  await migrate({ log: () => {} });
  const keys = await getRedis().keys("xttest:*");
  // ioredis keyPrefix is applied to commands but not stripped from KEYS results.
  if (keys.length) await getRedis().del(...keys.map((k) => k.replace(/^xttest:/, "")));
  resetSettingsCache();
  resetSetupCache();
}

let app = null;
export function getApp() {
  if (!app) app = createApp();
  return app;
}

/** supertest agent with cookies + CSRF token handling. */
export async function newAgent() {
  const agent = supertest.agent(getApp());
  const res = await agent.get("/api/v1/session");
  const cookie = (res.headers["set-cookie"] || []).find((c) => c.startsWith("xt_csrf="));
  const token = cookie ? decodeURIComponent(cookie.split(";")[0].slice("xt_csrf=".length)) : "";
  agent.csrf = token;
  agent.postJson = (url, body = {}) => agent.post(url).set("X-CSRF-Token", token).set("Accept", "application/json").send(body);
  return agent;
}

export async function teardown() {
  const xrplClient = await import("../../src/xrpl/client.js");
  await xrplClient.stop();
  await closePool();
  await closeRedis();
}

export { getPool, query };

/** Create a session row directly (as a provider would after verification) and put the cookie in the agent's jar. */
export async function loginAs(agent, wallet, provider = "XAMAN", meta = {}) {
  const { randomToken, sha256Hex } = await import("../../src/lib/crypto.js");
  const { upsertUserAccount } = await import("../../src/services/accounts.js");
  const { id } = await upsertUserAccount(wallet);
  const token = randomToken(32);
  await query(
    "INSERT INTO connect_sessions (session_id, wallet_address, provider, provider_meta, expires_at) VALUES (?, ?, ?, ?, ?)",
    [sha256Hex(token), wallet, provider, JSON.stringify(meta), new Date(Date.now() + 3600_000)]
  );
  agent.jar.setCookie(`xt_session=${token}; Path=/`, "127.0.0.1", "/");
  return { userId: id, token };
}
