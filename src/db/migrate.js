// Versioned SQL migrations: src/db/migrations/NNN_name.sql, applied once, in order.
// Usage: npm run migrate            (the app and all installed modules)
//        node src/db/migrate.js --module ID     (one module; fails when its files fail)
//        node src/db/migrate.js --wipe-module ID
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import mysql from "mysql2/promise";
import { getEnv } from "../config/env.js";
import { modulesDir, moduleFolder, readState } from "../modules/store.js";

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

/** Database files of one installed module. Their ids carry the module: "module:<id>:001_name". */
export async function listModuleMigrations(id, dir = modulesDir()) {
  const m = readState(dir).get(id);
  if (!m) return [];
  const folder = path.join(moduleFolder(dir, id, m.version), "migrations");
  let names = [];
  try { names = (await fs.readdir(folder)).filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort(); } catch (err) { if (err.code !== "ENOENT") throw err; }
  return Promise.all(names.map(async (file) => {
    const sql = await fs.readFile(path.join(folder, file), "utf8");
    return { id: `module:${id}:${file.replace(/\.sql$/, "")}`, sql, checksum: crypto.createHash("sha256").update(sql).digest("hex") };
  }));
}

async function connect() {
  const { mysql: cfg } = getEnv();
  return mysql.createConnection({
    // MYSQL_SOCKET (installed servers): local Unix socket, a secure transport for caching_sha2_password.
    ...(cfg.socketPath ? { socketPath: cfg.socketPath } : { host: cfg.host, port: cfg.port }),
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    multipleStatements: true,
    timezone: "Z"
  });
}

async function apply(conn, migrations, log) {
  const [rows] = await conn.query("SELECT id, checksum FROM schema_migrations");
  const applied = new Map(rows.map((r) => [r.id, r.checksum]));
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
  return done;
}

/**
 * The app's own migrations, then those of installed modules. A module whose files fail is reported and not loaded by
 * the app; it never stops the app's own update. With `module`, only that module, and a failure is thrown.
 */
export async function migrate({ log = console.log, module = "" } = {}) {
  const conn = await connect();
  try {
    await conn.query("SET time_zone = '+00:00'");
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id varchar(128) NOT NULL,
        checksum char(64) NOT NULL,
        applied_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    if (module) return await apply(conn, await listModuleMigrations(module), log);
    const done = await apply(conn, await listMigrations(), log);
    for (const id of readState().keys()) {
      try {
        done.push(...(await apply(conn, await listModuleMigrations(id), log)));
      } catch (err) {
        log(`module ${id}: database files not applied: ${err.message}`);
      }
    }
    log(done.length ? `applied ${done.length} migration(s)` : "database is up to date");
    return done;
  } finally {
    await conn.end();
  }
}

/** Remove everything a module stored: its tables (by its own prefix), settings and the record of its database files. */
export async function wipeModuleData(id) {
  const { MODULE_ID_RE, tablePrefix } = await import("../modules/package.js");
  if (!MODULE_ID_RE.test(id)) throw new Error("module id not valid");
  const prefix = tablePrefix(id);
  const conn = await connect();
  try {
    const [rows] = await conn.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND LEFT(table_name, ?) = ?", [prefix.length, prefix]);
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const { t } of rows) await conn.query("DROP TABLE IF EXISTS ??", [t]);
    await conn.query("DELETE FROM schema_migrations WHERE LEFT(id, ?) = ?", [id.length + 8, `module:${id}:`]);
    await conn.query("DELETE FROM module_setting WHERE module_id = ?", [id]);
    await conn.query("DELETE FROM module_state WHERE module_id = ?", [id]);
    return rows.map((r) => r.t);
  } finally {
    await conn.end();
  }
}

/** Is every database file of this module applied? */
export async function moduleMigrationsPending(pool, id) {
  const files = await listModuleMigrations(id);
  if (!files.length) return [];
  const [rows] = await pool.query("SELECT id, checksum FROM schema_migrations WHERE LEFT(id, ?) = ?", [id.length + 8, `module:${id}:`]);
  const applied = new Map(rows.map((r) => [r.id, r.checksum]));
  return files.filter((m) => applied.get(m.id) !== m.checksum).map((m) => m.id);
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
  const [flag, id = ""] = process.argv.slice(2);
  const job = flag === "--wipe-module" ? wipeModuleData(id) : migrate({ module: flag === "--module" ? id || "missing" : "" });
  job.then(() => process.exit(0)).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
