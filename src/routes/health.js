// /healthz: process is up. /readyz: MySQL, Redis, migrations and the XRPL node are all OK.
import { Router } from "express";
import { APP_VERSION } from "../config/env.js";
import { pingMysql, getPool } from "../db/mysql.js";
import { pingRedis } from "../db/redis.js";
import { pendingMigrations } from "../db/migrate.js";
import { nodeStatus } from "../xrpl/client.js";

async function check(fn) {
  const t0 = Date.now();
  try {
    const detail = await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 4000))]);
    return { ok: true, ms: Date.now() - t0, ...(detail && typeof detail === "object" ? detail : {}) };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, error: String(err?.message || err).slice(0, 160) };
  }
}

export function healthRouter() {
  const r = Router();
  r.get("/", async (req, res) => {
    if (req.baseUrl === "/healthz") return res.json({ ok: true, version: APP_VERSION, uptime_s: Math.round(process.uptime()) });
    const [mysql, redis, xrpl] = await Promise.all([
      check(async () => {
        await pingMysql();
        const pending = await pendingMigrations(getPool());
        if (pending.length) throw new Error(`pending migrations: ${pending.join(", ")} (run npm run migrate)`);
        return {};
      }),
      check(async () => {
        if (!(await pingRedis())) throw new Error("no PONG");
        return {};
      }),
      check(async () => {
        // Public answer: no node address and no error text with one (Admin → Overview has the details).
        const s = await nodeStatus().catch(() => ({ connected: false }));
        if (!s.connected) throw new Error("XRPL node not reachable (details in Admin → Overview)");
        return { mode: s.mode, server_state: s.server_state, validated_ledger: s.validated_ledger };
      })
    ]);
    const ok = mysql.ok && redis.ok && xrpl.ok;
    res.status(ok ? 200 : 503).json({ ok, checks: { mysql, redis, xrpl } });
  });
  return r;
}
