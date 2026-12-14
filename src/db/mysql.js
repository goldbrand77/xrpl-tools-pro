import mysql from "mysql2/promise";
import { getEnv } from "../config/env.js";

let pool = null;

export function getPool() {
  if (pool) return pool;
  const { mysql: cfg } = getEnv();
  pool = mysql.createPool({
    // MYSQL_SOCKET (installed servers): local Unix socket, a secure transport for caching_sha2_password.
    ...(cfg.socketPath ? { socketPath: cfg.socketPath } : { host: cfg.host, port: cfg.port }),
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    connectionLimit: 10,
    waitForConnections: true,
    timezone: "Z",
    dateStrings: false,
    supportBigNumbers: true,
    bigNumberStrings: false
  });
  // JS Dates are written as UTC (timezone "Z"); make NOW()/CURRENT_TIMESTAMP UTC too so
  // expiry comparisons in SQL and in JS agree regardless of the server's time zone.
  pool.pool.on("connection", (conn) => {
    conn.query("SET time_zone = '+00:00'");
  });
  return pool;
}

export async function query(sql, params = []) {
  const [rows] = await getPool().query(sql, params);
  return rows;
}

export async function withTransaction(fn) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch {}
    throw err;
  } finally {
    conn.release();
  }
}

export async function pingMysql() {
  await getPool().query("SELECT 1");
  return true;
}

export async function closePool() {
  if (!pool) return;
  const p = pool;
  pool = null;
  await p.end();
}
