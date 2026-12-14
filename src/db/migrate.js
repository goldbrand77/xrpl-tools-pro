// Versioned SQL migrations: src/db/migrations/NNN_name.sql, applied once, in order.
// Usage: npm run migrate
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import mysql from "mysql2/promise";
import { getEnv } from "../config/env.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

export async function listMigrations() {
  const files = (await fs.readdir(DIR)).filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort();
  return Promise.all(files.map(async (file) => {
    const sql = await fs.readFile(path.join(DIR, file), "utf8");
    return { id: file.replace(/\.sql$/, ""), sql, checksum: crypto.createHash("sha256").update(sql).digest("hex") };
  }));
}

export async function migrate({ log = console.log } = {}) {
  const { mysql: cfg } = getEnv();
  const conn = await mysql.createConnection({
    // MYSQL_SOCKET (installed servers): local Unix socket, a secure transport for caching_sha2_password.
    ...(cfg.socketPath ? { socketPath: cfg.socketPath } : { host: cfg.host, port: cfg.port }),
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    multipleStatements: true,
    timezone: "Z"
  });
  try {
    await conn.query("SET time_zone = '+00:00'");
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id varchar(128) NOT NULL,
        checksum char(64) NOT NULL,
        applied_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    const [rows] = await conn.query("SELECT id, checksum FROM schema_migrations");
    const applied = new Map(rows.map((r) => [r.id, r.checksum]));
    const migrations = await listMigrations();
    const done = [];
    for (const m of migrations) {
      if (applied.has(m.id)) {
        if (applied.get(m.id) !== m.checksum) {
          throw new Error(`Migration ${m.id} was changed after it was applied. Add a new migration instead.`);
        }
        continue;
      }
      log(`applying ${m.id}`);
      await conn.query(m.sql);
      await conn.query("INSERT INTO schema_migrations (id, checksum) VALUES (?, ?)", [m.id, m.checksum]);
      done.push(m.id);
    }
    log(done.length ? `applied ${done.length} migration(s)` : "database is up to date");
    return done;
  } finally {
    await conn.end();
  }
}

export async function pendingMigrations(pool) {
  const migrations = await listMigrations();
  try {
    const [rows] = await pool.query("SELECT id FROM schema_migrations");
    const applied = new Set(rows.map((r) => r.id));
    return migrations.filter((m) => !applied.has(m.id)).map((m) => m.id);
  } catch {
    return migrations.map((m) => m.id);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  migrate().then(() => process.exit(0)).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
