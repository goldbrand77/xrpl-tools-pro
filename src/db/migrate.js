// Versioned SQL migrations: src/db/migrations/NNN_name.sql, applied once, in order.
// Usage: npm run migrate
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import mysql from "mysql2/promise";
import { getEnv } from "../config/env.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

// Earlier versions of migration files whose SQL is identical and only the comments were reworded
// (v0.3.0). An install that applied the earlier file is up to date; its stored checksum is updated.
export const EQUIVALENT_CHECKSUMS = Object.freeze({
  "001_core": ["7a69e9f765d828cbfcec94e30391ed394ac1fe6e3b855a34ff58627a90db63ee"],
  "002_webauthn": ["40892597699c7aa1554e779871245ac06aeab8ad68125f0ca4bbbff20ba17a11"],
  "003_onboarding": ["31038edb28630fc0d6e351dc08fbabc4cf97b18dd1914e3247289f4ef30b01d1"]
});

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
        const stored = applied.get(m.id);
        if (stored !== m.checksum) {
          if (!(EQUIVALENT_CHECKSUMS[m.id] || []).includes(stored)) {
            throw new Error(`Migration ${m.id} was changed after it was applied. Add a new migration instead.`);
          }
          await conn.query("UPDATE schema_migrations SET checksum = ? WHERE id = ? AND checksum = ?", [m.checksum, m.id, stored]);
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
