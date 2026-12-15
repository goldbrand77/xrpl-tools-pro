// Admin panel (server-rendered pages; results via ?saved= / ?error= / ?msg=).
// Every route requires an admin wallet (ADMIN_WALLETS, decision D9).
import { Router } from "express";
import { GROUPS, BY_KEY, parseValue } from "../config/settings.js";
import { describeGroup, saveGroup, listAdminAudit, getSetting, recordAdminAction } from "../services/settings.js";
import { nodeStatus, testNode } from "../xrpl/client.js";
import { countUsers } from "../services/accounts.js";
import { countActiveSessions } from "../services/session.js";
import { countActiveCredentials } from "../webauthn/store.js";
import { xamanConfig, getXumm } from "../providers/xaman.js";
import { wcConfig, getWcClient } from "../providers/walletconnect.js";
import { getWebAuthnConfig } from "../webauthn/config.js";
import { requireAdmin, clientIp } from "../middleware/security.js";
import { query } from "../db/mysql.js";
import { listAdmins, addAdmin, removeAdmin } from "../services/setup.js";
import { getModules } from "../registry/client.js";
import { hubIdentity } from "../registry/hub.js";
import { updateStatus, requestUpdate, cancelUpdateRequest, readUpdateRequest } from "../registry/updates.js";
import { logger } from "../lib/logger.js";
import { cliName } from "../help/wiki.js";
import { BUILTIN_MODULES, builtinModule, moduleStates, setModuleEnabled, serviceStatus } from "../modules/builtin.js";
import { STATUSES, listSupportMessages, getSupportMessage, setSupportStatus, deleteSupportMessage, topicLabel } from "../services/support.js";

async function providerOverview() {
  const xc = await xamanConfig();
  const wcc = await wcConfig();
  const wa = await getWebAuthnConfig();
  return [
    { id: "xaman", name: "Xaman", enabled: xc.enabled, configured: xc.configured },
    { id: "walletconnect", name: "WalletConnect", enabled: wcc.enabled, configured: wcc.configured, note: wcc.chainId },
    { id: "webauthn", name: "Passkey login", enabled: wa.enabled, configured: !!(wa.rpId && wa.expectedOrigin), note: wa.rpId },
    { id: "vault", name: "Passkey wallet", enabled: wa.enabled && wa.vault.enabled, configured: true, note: wa.vault.pinEnabled ? "PRF + PIN fallback" : "PRF only" }
  ];
}

export function adminRouter() {
  const r = Router();
  r.use(requireAdmin);

  r.get("/", async (req, res) => {
    let node;
    try {
      node = await nodeStatus({ fresh: true });
    } catch (err) {
      node = { connected: false, last_error: err.message };
    }
    const [users, sessions, passkeys, providers, audit] = await Promise.all([
      countUsers(),
      countActiveSessions(),
      countActiveCredentials(),
      providerOverview(),
      listAdminAudit({ limit: 8 })
    ]);
    res.render("admin/overview", {
      title: "Admin",
      node,
      primaryUrl: await getSetting("xrpl.node_primary"),
      fallbackUrl: await getSetting("xrpl.node_fallback"),
      network: await getSetting("xrpl.network"),
      counts: { users, sessions, passkeys },
      providers,
      audit,
      maintenance: await getSetting("app.maintenance_mode"),
      updates: await updateStatus({ refresh: false }).catch(() => null),
      welcome: req.query.welcome === "1"
    });
  });

  r.get("/settings", async (req, res) => {
    const groups = [];
    for (const g of GROUPS) groups.push({ ...g, fields: await describeGroup(g.id) });
    res.render("admin/settings", {
      title: "Settings",
      groups,
      saved: String(req.query.saved || ""),
      errors: {},
      errorGroup: ""
    });
  });

  r.post("/settings/:group", async (req, res) => {
    const groupId = String(req.params.group || "");
    if (!GROUPS.some((g) => g.id === groupId)) return res.status(404).render("error", { title: "Not found", message: "Unknown settings group." });
    const result = await saveGroup(groupId, req.body || {}, { actor: req.owner.wallet_address, ip: clientIp(req) });
    if (result.ok) return res.redirect(303, `/admin/settings?saved=${encodeURIComponent(groupId)}#${encodeURIComponent(groupId)}`);
    const groups = [];
    for (const g of GROUPS) groups.push({ ...g, fields: await describeGroup(g.id) });
    // Keep the submitted (invalid) values visible for the failing group; never echo secrets.
    const submitted = {};
    for (const [k, v] of Object.entries(req.body || {})) {
      const def = BY_KEY.get(k);
      if (def && def.group === groupId && def.type !== "secret") submitted[k] = String(v);
    }
    return res.status(422).render("admin/settings", { title: "Settings", groups, saved: "", errors: result.errors, errorGroup: groupId, submitted });
  });

  // Connection tests (JSON) -------------------------------------------------------
  r.post("/test/xrpl", async (req, res) => {
    const raw = String(req.body?.url || "").trim() || (await getSetting("xrpl.node_primary"));
    let url;
    try {
      url = parseValue(BY_KEY.get("xrpl.node_primary"), raw);
    } catch (err) {
      return res.status(400).json({ ok: false, error: `URL ${err.message}` });
    }
    const out = await testNode(url, await getSetting("xrpl.connect_timeout_ms"));
    await recordAdminAction(req.owner.wallet_address, "TEST_XRPL", clientIp(req)).catch(() => {});
    return res.json({ url, ...out });
  });

  r.post("/test/xaman", async (req, res) => {
    const cfg = await xamanConfig();
    if (!cfg.configured) return res.json({ ok: false, error: "API key and secret are not set" });
    try {
      const sdk = await getXumm();
      if (!sdk) return res.json({ ok: false, error: cfg.enabled ? "Xaman SDK unavailable" : "Xaman is disabled" });
      const pong = await sdk.ping();
      return res.json({ ok: true, application: pong?.application?.name || null, disabled: !!pong?.application?.disabled });
    } catch (err) {
      return res.json({ ok: false, error: String(err?.message || err).slice(0, 200) });
    }
  });

  r.post("/test/walletconnect", async (req, res) => {
    const cfg = await wcConfig();
    if (!cfg.configured) return res.json({ ok: false, error: "Project ID is not set" });
    if (!cfg.enabled) return res.json({ ok: false, error: "WalletConnect is disabled" });
    try {
      const client = await Promise.race([
        getWcClient(),
        new Promise((_, rej) => setTimeout(() => rej(new Error("relay connection timed out")), 15000))
      ]);
      const relayer = client?.core?.relayer;
      return res.json({ ok: !!relayer?.connected, relay_connected: !!relayer?.connected, chain_id: cfg.chainId });
    } catch (err) {
      return res.json({ ok: false, error: String(err?.message || err).slice(0, 200) });
    }
  });

  // Admins (Sprint 2, IN-103) -------------------------------------------------------
  const ADMIN_MESSAGES = {
    added: "Admin added.",
    removed: "Admin removed.",
    INVALID_ADDRESS: "That is not a valid XRPL address.",
    ADMIN_FROM_ENV: "This admin comes from ADMIN_WALLETS in the server config and can only be removed there.",
    LAST_ADMIN: "The last admin can't be removed.",
    NOT_AN_ADMIN: "That wallet is not an admin."
  };

  r.get("/admins", async (req, res) => {
    const msg = ADMIN_MESSAGES[String(req.query.msg || "")] || "";
    res.render("admin/admins", { title: "Admins", admins: await listAdmins(), msg, msgOk: ["added", "removed"].includes(req.query.msg) });
  });

  r.post("/admins/add", async (req, res) => {
    const wallet = String(req.body?.wallet || "").trim();
    const result = await addAdmin(wallet);
    if (!result.ok) return res.redirect(303, `/admin/admins?msg=${result.code}`);
    await recordAdminAction(req.owner.wallet_address, "ADMIN_ADD", clientIp(req), wallet).catch(() => {});
    return res.redirect(303, "/admin/admins?msg=added");
  });

  r.post("/admins/remove", async (req, res) => {
    const wallet = String(req.body?.wallet || "").trim();
    const result = await removeAdmin(wallet);
    if (!result.ok) return res.redirect(303, `/admin/admins?msg=${result.code}`);
    await recordAdminAction(req.owner.wallet_address, "ADMIN_REMOVE", clientIp(req), wallet).catch(() => {});
    return res.redirect(303, "/admin/admins?msg=removed");
  });

  // Modules (Sprint 2, IN-303): read-only list from the registry hub ------------------
  r.get("/modules", async (req, res) => {
    const states = await moduleStates();
    const builtin = BUILTIN_MODULES.map((m) => ({ ...m, enabled: Boolean(states.get(m.id)?.enabled), service: m.service ? serviceStatus(m.service) : null }));
    const reg = await getModules();
    // A hub may list a built-in module too: show it once, as the built-in entry.
    reg.modules = reg.modules.filter((m) => !builtinModule(m.id));
    res.render("admin/modules", { title: "Modules", reg, hub: hubIdentity(), builtin, msg: String(req.query.msg || "") });
  });

  // Built-in modules: details, activate, deactivate (Sprint 4).
  r.get("/modules/:id", async (req, res, next) => {
    const mod = builtinModule(req.params.id);
    if (!mod) return next();
    const state = (await moduleStates()).get(mod.id);
    res.render("admin/module", {
      title: mod.name,
      mod,
      enabled: Boolean(state?.enabled),
      changedBy: state?.changedBy || "",
      service: mod.service ? serviceStatus(mod.service) : null,
      cli: cliName(),
      error: String(req.query.error || "")
    });
  });

  r.post("/modules/:id/:action", async (req, res, next) => {
    const mod = builtinModule(req.params.id);
    if (!mod || !["enable", "disable"].includes(req.params.action)) return next();
    const enable = req.params.action === "enable";
    if (enable && req.body?.confirm !== "yes") return res.redirect(303, `/admin/modules/${mod.id}?error=confirm`);
    await setModuleEnabled(mod.id, enable, req.owner.wallet_address);
    await recordAdminAction(req.owner.wallet_address, enable ? "MODULE_ENABLE" : "MODULE_DISABLE", clientIp(req), mod.id).catch(() => {});
    return res.redirect(303, `/admin/modules/${mod.id}`);
  });

  r.post("/modules/refresh", async (req, res) => {
    await getModules({ force: true });
    await recordAdminAction(req.owner.wallet_address, "REGISTRY_REFRESH", clientIp(req)).catch(() => {});
    return res.redirect(303, "/admin/modules");
  });

  // Updates (Sprint 3, R-402/R-403): the app only leaves a request; the root updater installs ----------
  const UPDATE_MESSAGES = {
    requested: "Update requested. The server starts it within a minute; this page shows the progress.",
    canceled: "Update request withdrawn.",
    checked: "Release list checked.",
    NOT_OFFERED: "That release is not on offer for this install. Check again and retry.",
    BUSY: "An update is already waiting or running.",
    FAILED: "The request could not be written. See the server log."
  };

  r.get("/updates", async (req, res) => {
    const key = String(req.query.msg || "");
    res.render("admin/updates", {
      title: "Updates",
      st: await updateStatus(),
      auto: await getSetting("updates.auto"),
      windowStart: await getSetting("updates.window_start_utc"),
      cli: cliName(),
      msg: UPDATE_MESSAGES[key] || "",
      msgOk: ["requested", "canceled", "checked"].includes(key)
    });
  });

  r.post("/updates/check", async (req, res) => {
    await updateStatus({ force: true });
    await recordAdminAction(req.owner.wallet_address, "UPDATE_CHECK", clientIp(req)).catch(() => {});
    return res.redirect(303, "/admin/updates?msg=checked");
  });

  r.post("/updates/install", async (req, res) => {
    const tag = String(req.body?.tag || "");
    const st = await updateStatus({ refresh: false });
    if (!st.update?.target || st.update.target.tag !== tag) return res.redirect(303, "/admin/updates?msg=NOT_OFFERED");
    if (readUpdateRequest() || st.run?.state === "running") return res.redirect(303, "/admin/updates?msg=BUSY");
    try {
      requestUpdate(tag, { reason: "admin", actor: req.owner.wallet_address });
    } catch (err) {
      logger.error({ err: err.message }, "[UPDATES] request failed");
      return res.redirect(303, "/admin/updates?msg=FAILED");
    }
    await recordAdminAction(req.owner.wallet_address, "UPDATE_REQUEST", clientIp(req), tag).catch(() => {});
    return res.redirect(303, "/admin/updates?msg=requested");
  });

  r.post("/updates/cancel", async (req, res) => {
    if (cancelUpdateRequest()) await recordAdminAction(req.owner.wallet_address, "UPDATE_CANCEL", clientIp(req)).catch(() => {});
    return res.redirect(303, "/admin/updates?msg=canceled");
  });

  // Support inbox (bell icon). Message text is shown as plain text only.
  r.get("/messages", async (req, res) => {
    const status = STATUSES.includes(String(req.query.status || "")) ? String(req.query.status) : "";
    res.render("admin/messages", {
      title: "Messages",
      rows: await listSupportMessages({ status }),
      status,
      topicLabel,
      msg: String(req.query.msg || "")
    });
  });

  r.get("/messages/:id", async (req, res, next) => {
    const m = await getSupportMessage(req.params.id);
    if (!m) return next();
    if (m.status === "NEW") {
      await setSupportStatus(m.id, "READ");
      m.status = "READ";
      res.locals.supportNew = Math.max(0, (res.locals.supportNew || 1) - 1);
    }
    res.render("admin/message", { title: `Message ${m.ticket}`, m, topicLabel });
  });

  r.post("/messages/:id/status", async (req, res, next) => {
    const m = await getSupportMessage(req.params.id);
    if (!m) return next();
    const status = String(req.body?.status || "");
    if (!STATUSES.includes(status)) return res.redirect(303, `/admin/messages/${m.id}`);
    await setSupportStatus(m.id, status);
    await recordAdminAction(req.owner.wallet_address, `SUPPORT_${status}`, clientIp(req), m.ticket).catch(() => {});
    // Back to the list after "Close" and "Mark as unread": opening the message again would mark it read.
    if (status === "CLOSED") return res.redirect(303, "/admin/messages?msg=closed");
    if (status === "NEW") return res.redirect(303, "/admin/messages?msg=unread");
    return res.redirect(303, `/admin/messages/${m.id}`);
  });

  r.post("/messages/:id/delete", async (req, res, next) => {
    const m = await getSupportMessage(req.params.id);
    if (!m) return next();
    await deleteSupportMessage(m.id);
    await recordAdminAction(req.owner.wallet_address, "SUPPORT_DELETE", clientIp(req), m.ticket).catch(() => {});
    return res.redirect(303, "/admin/messages?msg=deleted");
  });

  r.get("/audit", async (req, res) => {
    const [adminRows, webauthnRows, onboardingRows, paymentRows] = await Promise.all([
      listAdminAudit({ limit: 200 }),
      query("SELECT id, user_id, wallet_address, event, status, error_message, created_at FROM webauthn_audit_log ORDER BY id DESC LIMIT 100"),
      query("SELECT id, user_id, event, status, error_message, created_at FROM onboarding_audit_log ORDER BY id DESC LIMIT 100"),
      query("SELECT id, wallet_address, provider, destination, amount_drops, destination_tag, status, tx_hash, error_code, created_at FROM payment_log ORDER BY id DESC LIMIT 100")
    ]);
    res.render("admin/audit", { title: "Audit log", adminRows, webauthnRows, onboardingRows, paymentRows });
  });

  r.use((err, req, res, next) => {
    logger.error({ err: err.message }, "[ADMIN] error");
    if (res.headersSent) return next(err);
    res.status(500).render("error", { title: "Admin error", message: "Something went wrong. See the server log." });
  });

  return r;
}
