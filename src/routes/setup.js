// /setup: first-admin wizard (Sprint 2, I3). Steps: 1) setup code  2) connect a wallet  3) claim admin.
import { Router } from "express";
import { getRedis } from "../db/redis.js";
import { getCookie, setCookie, clearCookie } from "../lib/cookies.js";
import { randomToken, sha256Hex } from "../lib/crypto.js";
import { clientIp, consumeRateLimit } from "../middleware/security.js";
import { getSetting, recordAdminAction, saveGroup } from "../services/settings.js";
import { xamanConfig } from "../providers/xaman.js";
import { wcConfig } from "../providers/walletconnect.js";
import { isSetupMode, getSetupState, verifySetupCode, claimFirstAdmin } from "../services/setup.js";
import { logger } from "../lib/logger.js";

export const SETUP_COOKIE = "xt_setup";
const SETUP_TOKEN_TTL_SEC = 30 * 60;

// While setup is open, pages lead to /setup. The connect API, wallet creation, help, assets and health stay reachable.
const OPEN_PREFIXES = ["/setup", "/api/", "/wallet/create", "/help/", "/support", "/terms", "/privacy", "/risk", "/imprint", "/impressum", "/assets/", "/css/", "/js/", "/vendor/", "/favicon.ico", "/healthz", "/readyz"];

export async function setupGate(req, res, next) {
  try {
    if (!(await isSetupMode())) return next();
  } catch (err) {
    logger.warn({ err: err.message }, "[SETUP] mode check failed");
    return next();
  }
  if (OPEN_PREFIXES.some((p) => req.path === p.replace(/\/$/, "") || req.path.startsWith(p))) return next();
  if (req.method === "GET" || req.method === "HEAD") return res.redirect(303, "/setup");
  return res.status(503).json({ ok: false, error: "setup is not finished", code: "SETUP_REQUIRED" });
}

async function hasSetupToken(req) {
  const token = getCookie(req, SETUP_COOKIE);
  if (!token || token.length > 128) return false;
  return (await getRedis().get(`setup:ok:${sha256Hex(token)}`)) === "1";
}

// The command that prints a new setup code where this app runs: the installer's CLI (named in the systemd
// unit as XT_CLI, e.g. xrpl-tools or xrpl-tools-staging) or, in a source checkout, the npm script.
export function setupCodeCommand() {
  const cli = String(process.env.XT_CLI || "").trim();
  return /^[a-z0-9-]{1,40}$/.test(cli) ? `sudo ${cli} setup-code` : "npm run setup-code";
}

const MESSAGES = {
  SETUP_CODE_INVALID: "That setup code is not valid.",
  SETUP_CODE_EXPIRED: "The setup code has expired. Create a new one on the server: {cmd}",
  SETUP_CODE_LOCKED: "Too many wrong codes. Create a new one on the server: {cmd}",
  SETUP_CODE_MISSING: "No setup code exists yet. Create one on the server: {cmd}",
  RATE_LIMITED: "Too many attempts. Wait a few minutes and try again.",
  SETUP_CLOSED: "Setup is already finished.",
  SESSION_REQUIRED: "Connect a wallet first.",
  CONNECT_ACCOUNT_MALFORMED: "The connected wallet address is not valid.",
  XAMAN_INCOMPLETE: "Xaman needs both the API key and the API secret.",
  XAMAN_REJECTED: "Xaman did not accept this API key and secret. Check them in the Xaman developer console (apps.xumm.dev).",
  PROVIDERS_INVALID: "A value is not valid. Check it and try again.",
  NOTHING_TO_SAVE: "Enter Xaman keys or a WalletConnect project ID first."
};
const NOTICES = {
  providers_saved: "Saved. Connect wallet now offers the new login options."
};

// Checks Xaman keys with a ping before they are stored (a typo would otherwise only show at login).
async function xamanKeysWork(apiKey, apiSecret) {
  try {
    const mod = await import("xumm-sdk");
    const XummSdk = mod?.XummSdk || mod?.default?.XummSdk || mod?.default;
    const pong = await Promise.race([
      new XummSdk(apiKey, apiSecret).ping(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 10000))
    ]);
    return !!pong?.application;
  } catch {
    return false;
  }
}

export function setupRouter() {
  const r = Router();

  r.get("/", async (req, res) => {
    if (!(await isSetupMode())) return res.redirect(303, req.owner.access?.isAdmin ? "/admin" : "/");
    const state = await getSetupState();
    const codeOk = await hasSetupToken(req);
    const step = !codeOk ? "code" : req.owner.connected ? "claim" : "connect";
    const checkin = await getSetting("hub.checkin");
    const [xaman, wc] = step === "code" ? [null, null] : await Promise.all([xamanConfig(), wcConfig()]);
    res.render("setup", {
      title: "Setup", step, state, checkin,
      providers: xaman && { xaman: xaman.configured, walletconnect: wc.configured },
      setupCmd: setupCodeCommand(),
      error: (MESSAGES[String(req.query.error || "")] || "").replace("{cmd}", setupCodeCommand()),
      notice: NOTICES[String(req.query.notice || "")] || ""
    });
  });

  r.post("/code", async (req, res) => {
    if (!(await isSetupMode())) return res.redirect(303, "/");
    const limited = await consumeRateLimit("setup:code", clientIp(req), 10, 15 * 60);
    if (!limited.ok) return res.redirect(303, "/setup?error=RATE_LIMITED");
    const result = await verifySetupCode(req.body?.code);
    if (!result.ok) {
      logger.warn({ code: result.code, ip_hint: clientIp(req).slice(0, 7) }, "[SETUP] code rejected");
      return res.redirect(303, `/setup?error=${encodeURIComponent(result.code)}`);
    }
    const token = randomToken(32);
    await getRedis().set(`setup:ok:${sha256Hex(token)}`, "1", "EX", SETUP_TOKEN_TTL_SEC);
    setCookie(res, SETUP_COOKIE, token, { maxAge: SETUP_TOKEN_TTL_SEC * 1000, sameSite: "Strict" });
    return res.redirect(303, "/setup");
  });

  // Optional during setup: Xaman / WalletConnect keys, so the first admin can log in with them.
  // Same settings as Admin → Settings (stored encrypted, audited as actor "setup").
  r.post("/providers", async (req, res) => {
    if (!(await isSetupMode())) return res.redirect(303, "/");
    if (!(await hasSetupToken(req))) return res.redirect(303, "/setup?error=SETUP_CODE_INVALID");
    const limited = await consumeRateLimit("setup:providers", clientIp(req), 10, 15 * 60);
    if (!limited.ok) return res.redirect(303, "/setup?error=RATE_LIMITED");
    const apiKey = String(req.body?.xaman_api_key || "").trim();
    const apiSecret = String(req.body?.xaman_api_secret || "").trim();
    const projectId = String(req.body?.wc_project_id || "").trim();
    if (!apiKey && !apiSecret && !projectId) return res.redirect(303, "/setup?error=NOTHING_TO_SAVE");
    if (!!apiKey !== !!apiSecret) return res.redirect(303, "/setup?error=XAMAN_INCOMPLETE");
    if (apiKey && !(await xamanKeysWork(apiKey, apiSecret))) return res.redirect(303, "/setup?error=XAMAN_REJECTED");
    const who = { actor: "setup", ip: clientIp(req) };
    if (apiKey) {
      const r1 = await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": apiKey, "xaman.api_secret": apiSecret }, who);
      if (!r1.ok) return res.redirect(303, "/setup?error=PROVIDERS_INVALID");
    }
    if (projectId) {
      const r2 = await saveGroup("walletconnect", { "wc.enabled": "1", "wc.project_id": projectId }, who);
      if (!r2.ok) return res.redirect(303, "/setup?error=PROVIDERS_INVALID");
    }
    logger.info({ xaman: !!apiKey, walletconnect: !!projectId }, "[SETUP] login providers configured");
    return res.redirect(303, "/setup?notice=providers_saved");
  });

  r.post("/claim", async (req, res) => {
    if (!(await isSetupMode())) return res.redirect(303, "/");
    if (!(await hasSetupToken(req))) return res.redirect(303, "/setup?error=SETUP_CODE_INVALID");
    if (!req.owner.connected) return res.redirect(303, "/setup?error=SESSION_REQUIRED");
    // Decided before the first admin exists, so nothing can be sent in between.
    await saveGroup("modules", { "hub.checkin": req.body?.checkin === "1" ? "1" : "" }, { actor: "setup", ip: clientIp(req) });
    const result = await claimFirstAdmin(req.owner.wallet_address);
    if (!result.ok) return res.redirect(303, `/setup?error=${encodeURIComponent(result.code)}`);
    const token = getCookie(req, SETUP_COOKIE);
    await getRedis().del(`setup:ok:${sha256Hex(token)}`).catch(() => {});
    clearCookie(res, SETUP_COOKIE, { sameSite: "Strict" });
    await recordAdminAction(req.owner.wallet_address, "SETUP_CLAIM_ADMIN", clientIp(req), req.owner.wallet_address).catch(() => {});
    logger.info({ wallet: req.owner.wallet_address, provider: req.owner.provider }, "[SETUP] first admin claimed");
    return res.redirect(303, "/admin?welcome=1");
  });

  return r;
}
