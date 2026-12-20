// Daily check-in with the module hub: "this installation exists, with this version and these modules".
// On by default, announced in the installer, the setup wizard and the admin panel, and switched off with one click
// (hub.checkin). Switched off means: nothing is sent, not even a goodbye, and the public file below disappears.
// Never part of it: wallets, users, payments, messages, pages, keys. Admin -> Check-in shows the exact message.
import crypto from "node:crypto";
import fs from "node:fs";
import { getEnv, APP_VERSION } from "../config/env.js";
import { query } from "../db/mysql.js";
import { getSetting } from "../services/settings.js";
import { adminExists } from "../services/setup.js";
import { encryptSecret, decryptSecret } from "../lib/crypto.js";
import { BUILTIN_MODULES, moduleStates } from "../modules/builtin.js";
import { activeInstalled, installedModules } from "../modules/installed.js";
import { generateRegistryKeyPair, signDocument } from "./sign.js";
import { logger } from "../lib/logger.js";
import { readText } from "../lib/read_text.js";

export const CHECKIN_FORMAT = "xrpl-tools-checkin/1";
export const CHECK_PATH = "/.well-known/xrpl-tools-installation";
export const NOTICE_DAYS = 7; // installations from before this feature see the notice first
const DAY_MS = 24 * 3600 * 1000;
const RETRY_MS = 3 * 3600 * 1000;
const TIMEOUT_MS = 10_000;

export const installationId = (publicKey) => crypto.createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex").slice(0, 32);

const readRow = async () => (await query("SELECT * FROM hub_checkin WHERE id = 1"))[0] || null;

/** This installation's key, made once. Returns the stored row plus `key` (private, in memory only) and `installation`. */
export async function identity() {
  let row = await readRow();
  if (row) {
    try {
      return { ...row, key: decryptSecret(row.private_key), installation: installationId(row.public_key) };
    } catch {
      // SETTINGS_ENC_KEY was changed: the old key can't be read any more. The hub sees a new installation.
      logger.warn("[CHECKIN] stored key is not readable, making a new one");
      await query("DELETE FROM hub_checkin WHERE id = 1 AND public_key = ?", [row.public_key]);
    }
  }
  const pair = generateRegistryKeyPair();
  // An admin exists already: this server ran before check-ins existed, or the admin was set by hand. Announce it first.
  const notBefore = (await adminExists()) ? new Date(Date.now() + NOTICE_DAYS * DAY_MS) : null;
  await query("INSERT IGNORE INTO hub_checkin (id, private_key, public_key, not_before) VALUES (1, ?, ?, ?)", [encryptSecret(pair.privateKey), pair.publicKey, notBefore]);
  row = await readRow();
  return { ...row, key: decryptSecret(row.private_key), installation: installationId(row.public_key) };
}

function osName() {
  try {
    return (/^PRETTY_NAME="?([^"\n]+)/m.exec(fs.readFileSync("/etc/os-release", "utf8"))?.[1] || "").slice(0, 80);
  } catch {
    return "";
  }
}

async function hubOrigin() {
  const u = new URL(await getSetting("registry.url"));
  if (u.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(u.hostname)) throw new Error("the address of the module hub must use https");
  return u.origin;
}

/** The whole message. Everything that is sent is in here. */
export async function checkinMessage(installation, now = new Date()) {
  const states = await moduleStates();
  const running = new Set((await activeInstalled()).map((m) => m.id));
  return {
    format: CHECKIN_FORMAT,
    hub: await hubOrigin(),
    installation,
    sent_at: now.toISOString(),
    url: getEnv().publicOrigin,
    ...(getEnv().localOnly ? { mode: "personal" } : {}), // this computer only: the hub never lists it as a site
    version: APP_VERSION,
    os: osName(),
    node: process.versions.node,
    modules: [
      ...BUILTIN_MODULES.map((m) => ({ id: m.id, version: "", active: Boolean(states.get(m.id)?.enabled) })),
      ...installedModules().map((m) => ({ id: m.id, version: m.version, active: running.has(m.id) }))
    ]
  };
}

const PROBLEMS = {
  BLOCKED: "The module hub has blocked this installation.",
  CLOCK: "The clock of this server is wrong by more than 15 minutes.",
  WRONG_HUB: "The module hub uses another address than the one in the settings."
};

/** Send one check-in now. Never throws: { ok } or { ok: false, error }. */
export async function sendCheckin() {
  if (!(await getSetting("hub.checkin"))) return { ok: false, error: "The check-in is switched off." };
  const me = await identity();
  await query("UPDATE hub_checkin SET last_try_at = NOW() WHERE id = 1");
  let error = "";
  let document = "";
  try {
    const message = await checkinMessage(me.installation);
    document = JSON.stringify(message);
    // Tests talk to a hub on this machine only: a test must never reach a real hub.
    if (process.env.NODE_ENV === "test" && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(message.hub)) throw new Error("tests send check-ins to a local hub only");
    const res = await fetch(`${message.hub}/api/v1/installations/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ document, signature: signDocument(document, me.key), public_key: me.public_key }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const answer = await readText(res, 5000).then(JSON.parse).catch(() => ({}));
    if (!res.ok || answer?.ok !== true) error = PROBLEMS[answer?.code] || (res.status === 404 ? "The module hub does not take check-ins yet." : `The module hub answered with ${res.status}.`);
  } catch (err) {
    error = err.name === "TimeoutError" ? "The module hub did not answer in time." : "The module hub can't be reached.";
    logger.debug({ err: err.message }, "[CHECKIN] failed");
  }
  if (error) await query("UPDATE hub_checkin SET last_error = ? WHERE id = 1", [error.slice(0, 250)]);
  else await query("UPDATE hub_checkin SET last_ok_at = NOW(), last_error = NULL, last_document = ? WHERE id = 1", [document]);
  return error ? { ok: false, error } : { ok: true };
}

/** Pure: is it time? Once a day; after a failure again three hours later. */
export function checkinDue(row, now = Date.now()) {
  const t = (d) => (d ? new Date(d).getTime() : 0);
  if (t(row.not_before) > now) return false;
  if (now - t(row.last_ok_at) < DAY_MS) return false;
  return now - t(row.last_try_at) >= RETRY_MS;
}

export async function checkinTick() {
  if (!(await getSetting("hub.checkin")) || !(await adminExists())) return false;
  if (!checkinDue(await identity())) return false;
  const out = await sendCheckin();
  if (!out.ok) logger.info({ reason: out.error }, "[CHECKIN] not delivered, trying again later");
  return true;
}

/** For Admin -> Check-in and the notice on the overview. */
export async function checkinStatus() {
  const [enabled, me] = [await getSetting("hub.checkin"), await identity()];
  const message = await checkinMessage(me.installation).catch(() => null);
  return {
    enabled, message,
    installation: me.installation,
    hub: message?.hub || (await getSetting("registry.url")),
    notBefore: me.not_before && new Date(me.not_before) > new Date() ? me.not_before : null,
    lastOkAt: me.last_ok_at, lastTryAt: me.last_try_at, lastError: me.last_error,
    announce: enabled && !me.last_ok_at && Boolean(me.not_before)
  };
}

/** GET /.well-known/xrpl-tools-installation: lets the hub confirm that this address belongs to this installation. */
export async function installationFile(req, res, next) {
  try {
    if (!(await getSetting("hub.checkin"))) return next();
    const me = await identity();
    if (!me.last_try_at) return next(); // nothing was sent yet, so nobody has to ask
    res.set("Cache-Control", "no-store").json({ installation: me.installation });
  } catch (err) {
    next(err);
  }
}

export function startCheckins({ firstMs = 2 * 60 * 1000, intervalMs = 30 * 60 * 1000 } = {}) {
  const tick = () => checkinTick().catch((err) => logger.warn({ err: err.message }, "[CHECKIN] failed"));
  setTimeout(tick, firstMs).unref();
  setInterval(tick, intervalMs).unref();
}
