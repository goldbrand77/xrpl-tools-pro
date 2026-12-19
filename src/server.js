// Boot: config -> IPv4 preference -> DB/Redis -> migrations check -> XRPL -> listen(5890).
import dns from "node:dns";
import { getEnv } from "./config/env.js";

// Some XRPL nodes behind a CDN accept WebSocket over IPv4 only. Also set via
// --dns-result-order=ipv4first in package.json / pm2; this covers other launchers.
dns.setDefaultResultOrder("ipv4first");

let env;
try {
  env = getEnv();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const { logger } = await import("./lib/logger.js");
const { createApp } = await import("./app.js");
const { getPool, pingMysql, closePool } = await import("./db/mysql.js");
const { pingRedis, closeRedis } = await import("./db/redis.js");
const { pendingMigrations } = await import("./db/migrate.js");
const xrpl = await import("./xrpl/client.js");
const { purgeExpiredSessions } = await import("./services/session.js");
const { purgeOldData } = await import("./services/retention.js");
const { shutdownWalletConnect } = await import("./providers/walletconnect.js");
const { blameModule, loadInstalledModules, markCleanStop, reportLoaded } = await import("./modules/installed.js");

// An error nobody caught ends the app (systemd starts it again), except when it comes from an installed module: then
// only that module stops.
for (const event of ["uncaughtException", "unhandledRejection"]) {
  process.on(event, (err) => {
    if (blameModule(err)) return;
    logger.fatal({ err: err?.message, stack: err?.stack }, `[APP] ${event}`);
    process.exit(1);
  });
}

try {
  await pingMysql();
} catch (err) {
  logger.fatal({ err: err.message }, "MySQL unreachable: check MYSQL_* in .env");
  process.exit(1);
}
const pending = await pendingMigrations(getPool());
if (pending.length) {
  logger.fatal({ pending }, "Database migrations pending: run `npm run migrate`");
  process.exit(1);
}
try {
  await pingRedis();
} catch (err) {
  logger.fatal({ err: err.message }, "Redis unreachable: check REDIS_URL in .env");
  process.exit(1);
}

// The node may be temporarily down: keep booting, the client retries in the background.
xrpl.connect().catch((err) => logger.warn({ err: err.message }, "XRPL node not reachable at boot, retrying in background"));

await loadInstalledModules();
const app = createApp();
const onListen = () => {
  logger.info({ port: env.port, host: env.bindHost || "*", public_url: env.publicUrl }, "XRPL TOOLS root stack listening");
  reportLoaded();
};
const server = env.bindHost ? app.listen(env.port, env.bindHost, onListen) : app.listen(env.port, onListen);

// Release checks and automatic updates (R-402/R-404). Only where the root updater exists (installed
// servers set UPDATES_DIR); a development checkout has nobody to carry out a request.
if (process.env.UPDATES_DIR) {
  const { startUpdateScheduler } = await import("./registry/updates.js");
  startUpdateScheduler();
}

const { startCheckins } = await import("./registry/checkin.js");
startCheckins();

const purgeTimer = setInterval(() => {
  purgeExpiredSessions().catch(() => {});
  purgeOldData().catch((err) => logger.warn({ err: err.message }, "[RETENTION] failed"));
}, 60 * 60 * 1000);
purgeTimer.unref();

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  markCleanStop(); // a planned stop is not a crash of a module that was starting
  server.close();
  await Promise.allSettled([xrpl.stop(), shutdownWalletConnect()]);
  await Promise.allSettled([closePool(), closeRedis()]);
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
