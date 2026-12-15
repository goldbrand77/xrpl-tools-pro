// Support messages (/support form -> Admin -> Messages).
// Plain text only: nothing a sender writes is ever rendered as HTML.
import crypto from "node:crypto";
import { query } from "../db/mysql.js";
import { ipHash } from "../lib/crypto.js";

export const TOPICS = Object.freeze([
  { id: "general", label: "General question" },
  { id: "account", label: "Login and account" },
  { id: "wallet", label: "Wallet and passkey" },
  { id: "payment", label: "Sending or receiving XRP" },
  { id: "bug", label: "Something does not work" },
  { id: "security", label: "Security report" },
  { id: "other", label: "Other" }
]);
export const STATUSES = Object.freeze(["NEW", "READ", "CLOSED"]);
export const LIMITS = Object.freeze({ name: 80, email: 254, subject: 120, message: 5000, minMessage: 10 });

const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/i;
// Control characters except tab, newline and carriage return.
const CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const clean = (v, max) => String(v ?? "").replace(CTRL_RE, "").trim().slice(0, max + 1);
const oneLine = (v, max) => clean(v, max).replace(/\s+/g, " ");

/** Validate form input. Returns { values, errors }; errors is empty when it may be stored. */
export function validateSupport(body, { walletAddress = null } = {}) {
  const values = {
    topic: String(body?.topic || ""),
    name: oneLine(body?.name, LIMITS.name),
    email: oneLine(body?.email, LIMITS.email),
    subject: oneLine(body?.subject, LIMITS.subject),
    message: clean(body?.message, LIMITS.message).replace(/\r\n?/g, "\n")
  };
  const errors = {};
  if (!TOPICS.some((t) => t.id === values.topic)) errors.topic = "Choose a topic.";
  if (values.name.length > LIMITS.name) errors.name = `At most ${LIMITS.name} characters.`;
  if (values.email) {
    if (values.email.length > LIMITS.email || !EMAIL_RE.test(values.email)) errors.email = "This is not a valid email address.";
  } else if (!walletAddress) {
    errors.email = "Enter an email address so we can answer you.";
  }
  if (!values.subject) errors.subject = "Enter a subject.";
  else if (values.subject.length > LIMITS.subject) errors.subject = `At most ${LIMITS.subject} characters.`;
  if (values.message.length < LIMITS.minMessage) errors.message = `Describe your request in at least ${LIMITS.minMessage} characters.`;
  else if (values.message.length > LIMITS.message) errors.message = `At most ${LIMITS.message} characters.`;
  return { values, errors };
}

function newTicket() {
  // 8 characters without look-alikes (no 0/O, 1/I/L).
  const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const bytes = crypto.randomBytes(8);
  let s = "";
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export async function createSupportMessage(values, { walletAddress = null, ip = null } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ticket = newTicket();
    try {
      await query(
        "INSERT INTO support_message (ticket, topic, name, email, wallet_address, subject, message, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [ticket, values.topic, values.name, values.email, walletAddress, values.subject, values.message, ipHash(ip)]
      );
      return ticket;
    } catch (err) {
      if (err?.code !== "ER_DUP_ENTRY") throw err;
    }
  }
  throw new Error("could not allocate a ticket number");
}

export async function countNewSupportMessages() {
  const rows = await query("SELECT COUNT(*) AS n FROM support_message WHERE status = 'NEW'");
  return Number(rows[0]?.n || 0);
}

export async function listSupportMessages({ status = "", limit = 200 } = {}) {
  const lim = Math.max(1, Math.min(500, Number(limit) || 200));
  if (STATUSES.includes(status)) {
    return query(
      `SELECT id, ticket, topic, name, email, wallet_address, subject, status, created_at FROM support_message WHERE status = ? ORDER BY id DESC LIMIT ${lim}`,
      [status]
    );
  }
  return query(
    `SELECT id, ticket, topic, name, email, wallet_address, subject, status, created_at FROM support_message WHERE status <> 'CLOSED' ORDER BY (status = 'NEW') DESC, id DESC LIMIT ${lim}`
  );
}

export async function getSupportMessage(id) {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  const rows = await query("SELECT * FROM support_message WHERE id = ?", [n]);
  return rows[0] || null;
}

export async function setSupportStatus(id, status) {
  if (!STATUSES.includes(status)) throw new Error("invalid status");
  await query("UPDATE support_message SET status = ? WHERE id = ?", [status, Number(id)]);
}

export async function deleteSupportMessage(id) {
  await query("DELETE FROM support_message WHERE id = ?", [Number(id)]);
}

export const topicLabel = (id) => TOPICS.find((t) => t.id === id)?.label || id;
