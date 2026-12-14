// user_account: one row per wallet, with its role.
import { isValidClassicAddress } from "xrpl";
import { query } from "../db/mysql.js";

export function isClassicAddress(value) {
  const s = String(value || "").trim();
  return s.startsWith("r") && isValidClassicAddress(s);
}

export async function upsertUserAccount(walletAddress) {
  const addr = String(walletAddress || "").trim();
  if (!isClassicAddress(addr)) throw Object.assign(new Error("invalid XRPL address"), { code: "CONNECT_ACCOUNT_MALFORMED" });
  const res = await query(
    `INSERT INTO user_account (wallet_address, created_at, last_seen)
     VALUES (?, NOW(), NOW())
     ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), last_seen = NOW()`,
    [addr]
  );
  return { id: Number(res.insertId) || null, isNew: Number(res.affectedRows) === 1 };
}

export async function getUserAccountByWallet(walletAddress) {
  const rows = await query(
    "SELECT id, wallet_address, role, created_at, last_seen FROM user_account WHERE wallet_address = ? LIMIT 1",
    [String(walletAddress || "").trim()]
  );
  return rows[0] || null;
}

export async function countUsers() {
  const rows = await query("SELECT COUNT(*) AS n FROM user_account");
  return Number(rows[0]?.n || 0);
}
