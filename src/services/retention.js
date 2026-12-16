// Deletes old personal data as the Privacy Policy says (Admin -> Settings -> Legal pages). Runs once an hour.
// Payment logs, the log of signed changes (sign_log) and passkeys stay: they are the user's history and login.
import { query } from "../db/mysql.js";
import { getSettings } from "./settings.js";
import { logger } from "../lib/logger.js";

const LOGS = ["admin_audit_log", "webauthn_audit_log", "onboarding_audit_log"];
const whole = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0); // 0 and anything odd: delete nothing

export async function purgeOldData() {
  const s = await getSettings();
  const months = whole(s["legal.support_months"]);
  const days = whole(s["legal.log_days"]);
  const out = {};
  if (months) out.support_message = (await query("DELETE FROM support_message WHERE created_at < NOW() - INTERVAL ? MONTH", [months])).affectedRows;
  if (days) {
    for (const t of LOGS) out[t] = (await query(`DELETE FROM ${t} WHERE created_at < NOW() - INTERVAL ? DAY`, [days])).affectedRows;
    // Used or expired one-time challenges of passkey logins.
    out.webauthn_challenge = (await query("DELETE FROM webauthn_challenge WHERE expires_at < NOW() - INTERVAL ? DAY", [days])).affectedRows;
  }
  if (Object.values(out).some(Boolean)) logger.info({ deleted: out }, "[RETENTION] old data deleted");
  return out;
}
