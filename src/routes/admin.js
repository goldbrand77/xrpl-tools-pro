// Admin panel (server-rendered pages; results via ?saved= / ?error= / ?msg=).
// Every route requires an admin wallet (ADMIN_WALLETS, decision D9).
import { Router } from "express";
import { GROUPS, BY_KEY, DEFINITIONS, parseValue } from "../config/settings.js";
import { getSettings, describeGroup, saveGroup, listAdminAudit, getSetting, recordAdminAction } from "../services/settings.js";
import { nodeStatus, testNode } from "../xrpl/client.js";
import { countUsers } from "../services/accounts.js";
import { countActiveSessions } from "../services/session.js";
import { countActiveCredentials } from "../webauthn/store.js";
import { xamanConfig, getXumm } from "../providers/xaman.js";
import { wcConfig, getWcClient } from "../providers/walletconnect.js";
import { getWebAuthnConfig } from "../webauthn/config.js";
import { SOCIAL_PROVIDERS, providerConfig, providerName } from "../services/social.js";
import { requireAdmin, clientIp } from "../middleware/security.js";
import { query } from "../db/mysql.js";
import { listAdmins, addAdmin, removeAdmin } from "../services/setup.js";
import { getModules } from "../registry/client.js";
import { hubIdentity } from "../registry/hub.js";
import { updateStatus, requestUpdate, cancelUpdateRequest, readUpdateRequest, updaterLastSeen } from "../registry/updates.js";
import { API_UPSTREAM } from "../agent/gateway.js";
import { logger } from "../lib/logger.js";
import { cliName } from "../help/wiki.js";
import { websiteRouter } from "./website.js";
import { pageEditorRouter } from "./page_editor.js";
import { legalGaps } from "./public_pages.js";
import { adminIndex } from "../admin/nav.js";
import { wipeDraft } from "../agent/client.js";
import { deleteVersions } from "../agent/site.js";
import { resetMenu } from "../site/config.js";
import { BUILTIN_MODULES, builtinModule, dependents, isModuleEnabled, moduleStates, setInstalledEnabled, setModuleEnabled, serviceStatus } from "../modules/builtin.js";
import { clearStartCount, installedModules, moduleSettings, saveModuleSettings } from "../modules/installed.js";
import { moduleProgress, moduleView, requestModule } from "../modules/requests.js";
import { MODULE_ID_RE } from "../modules/package.js";
import { PERMISSIONS } from "../xrpl/actions.js";
import { builderRouter } from "./builder.js";
import { chatgptRouter } from "./chatgpt.js";
import { checkinRouter } from "./checkin.js";
import { checkinStatus } from "../registry/checkin.js";
import { loginStatus } from "../agent/chatgpt.js";
import { STATUSES, listSupportMessages, getSupportMessage, setSupportStatus, deleteSupportMessage, topicLabel } from "../services/support.js";

async function providerOverview() {
  const xc = await xamanConfig();
  const wcc = await wcConfig();
  const wa = await getWebAuthnConfig();
  const social = await Promise.all(SOCIAL_PROVIDERS.map(providerConfig));
  return [
    { id: "xaman", name: "Xaman", enabled: xc.enabled, configured: xc.configured },
    { id: "walletconnect", name: "WalletConnect", enabled: wcc.enabled, configured: wcc.configured, note: wcc.chainId },
    { id: "webauthn", name: "Passkey login", enabled: wa.enabled, configured: !!(wa.rpId && wa.expectedOrigin), note: wa.rpId },
    { id: "vault", name: "Passkey wallet", enabled: wa.enabled && wa.vault.enabled, configured: true, note: wa.vault.pinEnabled ? "PRF + PIN fallback" : "PRF only" },
    ...social.map((c) => ({ id: `social-${c.provider}`, name: `Join with ${providerName(c.provider)}`, enabled: c.enabled && wa.enabled && wa.vault.enabled, configured: c.configured, note: "Settings → Social login" }))
  ];
}

/** Settings groups of a module appear only while it is active. */
async function visibleGroups() {
  const out = [];
  for (const g of GROUPS) if (!g.module || (await isModuleEnabled(g.module).catch(() => false))) out.push(g);
  return out;
}

export function adminRouter() {
  const r = Router();
  r.use(requireAdmin);
  r.use("/builder", builderRouter());
  r.use("/chatgpt", chatgptRouter());
  r.use("/checkin", checkinRouter());
  r.use("/website", websiteRouter());
  r.use("/pages", pageEditorRouter());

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

  // One page per group, so the menu and the page always match. /settings itself is the list of them.
  const settingsPage = async (res, group, extra = {}) =>
    res.render("admin/settings", { title: `${group.title} · Settings`, g: { ...group, fields: await describeGroup(group.id) }, legalGaps: legalGaps(await getSettings()), chatgpt: group.id === "agent" ? await loginStatus() : null, checkin: group.id === "modules" ? await checkinStatus().catch(() => null) : null, connected: "", connectError: "", saved: false, errors: {}, submitted: {}, ...extra });
  const findGroup = async (req, res) => {
    const group = (await visibleGroups()).find((g) => g.id === req.params.group);
    if (!group) res.status(404).render("error", { title: "Not found", message: "Unknown settings group." });
    return group;
  };

  r.get("/settings", async (req, res) => {
    res.render("admin/settings_index", { title: "Settings", groups: await visibleGroups(), legalGaps: legalGaps(await getSettings()) });
  });

  r.get("/settings/:group", async (req, res) => {
    const group = await findGroup(req, res);
    if (group) await settingsPage(res, group, { saved: req.query.saved === "1", connected: String(req.query.connected || ""), connectError: String(req.query.connect_error || "").slice(0, 300) });
  });

  /**
   * "Set back to default" (e.g. the module hub, with its daily check-in): every field of the group gets its built-in
   * value again. A value the server sets (env) is replaced by the built-in default.
   */
  function groupDefaults(groupId) {
    const body = {};
    for (const def of DEFINITIONS.filter((d) => d.group === groupId)) {
      const fromEnv = def.env && String(process.env[def.env] ?? "").trim() !== "";
      if (def.type === "bool") body[def.key] = def.default ? "1" : "";
      else if (fromEnv) body[def.key] = String(def.default ?? "");
      else body[`reset__${def.key}`] = "1";
    }
    return body;
  }

  r.post("/settings/:group", async (req, res) => {
    const group = await findGroup(req, res);
    if (!group) return;
    const result = await saveGroup(group.id, req.body?._defaults === "advanced" ? groupDefaults(group.id) : req.body || {}, { actor: req.owner.wallet_address, ip: clientIp(req) });
    if (result.ok) return res.redirect(303, `/admin/settings/${group.id}?saved=1`);
    // Keep the submitted (invalid) values visible; never echo secrets.
    const submitted = {};
    for (const [k, v] of Object.entries(req.body || {})) {
      const def = BY_KEY.get(k);
      if (def && def.group === group.id && def.type !== "secret") submitted[k] = String(v);
    }
    res.status(422);
    return settingsPage(res, group, { errors: result.errors, submitted });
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

  r.post("/test/agent", async (req, res) => {
    const key = await getSetting("agent.api_key");
    if (!key) return res.json({ ok: false, error: "API key is not set" });
    await recordAdminAction(req.owner.wallet_address, "TEST_AGENT", clientIp(req)).catch(() => {});
    try {
      // Lists models: checks the key and costs nothing.
      const a = await fetch(`${process.env.AGENT_API_UPSTREAM || API_UPSTREAM}/v1/models?limit=1`, { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(10_000), redirect: "error" });
      if (a.ok) return res.json({ ok: true, key_accepted: true });
      return res.json({ ok: false, error: a.status === 401 ? "Anthropic does not accept this key" : `Anthropic answered with status ${a.status}` });
    } catch {
      return res.json({ ok: false, error: "Anthropic could not be reached" });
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

  // Search in the admin menu: pages and single settings (names only, no values).
  r.get("/nav.json", async (req, res) => {
    const states = await moduleStates();
    res.set("Cache-Control", "no-store").json(adminIndex((id) => Boolean(states.get(id)?.enabled)));
  });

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
    const ids = [...new Set([...installedModules().map((m) => m.id), ...reg.modules.map((m) => m.id)])];
    const views = ids.map((id) => moduleView(id, reg.modules.find((m) => m.id === id), states)).filter(Boolean);
    res.render("admin/modules", {
      title: "Modules", reg, hub: hubIdentity(), builtin, progress: moduleProgress(),
      installed: views.filter((m) => m.state !== "none"),
      offered: views.filter((m) => m.state === "none")
    });
  });

  // Modules from the hub: install, update, step back, remove, switch off, settings. The root updater does the work.
  const hubModule = async (id) => {
    if (builtinModule(id) || !MODULE_ID_RE.test(id)) return null;
    return moduleView(id, (await getModules()).modules.find((m) => m.id === id), await moduleStates());
  };
  const MODULE_MESSAGES = {
    saved: ["ok", "Settings saved."],
    busy: ["bad", "Another module is being installed or removed. Wait until that is done."],
    confirm: ["bad", "Please confirm that you have read what the module may do."],
    offer: ["bad", "That version is not on offer any more. Reload the list and try again."],
    failed: ["bad", "The request could not be written. See the server log."]
  };
  const renderHubModule = async (req, res, mod, { errors = {}, values = null, status = 200 } = {}) =>
    res.status(status).render("admin/module_hub", {
      title: mod.name, mod, errors,
      values: values || (mod.manifest ? await moduleSettings(mod.manifest) : {}),
      permissions: mod.permissions.map((p) => PERMISSIONS[p] || p),
      progress: moduleProgress(),
      updaterSeen: updaterLastSeen(),
      onServer: Boolean(process.env.UPDATES_DIR),
      cli: cliName(),
      note: MODULE_MESSAGES[String(req.query.msg || "")] || null
    });

  r.get("/modules/:id/progress.json", async (req, res) => {
    const p = moduleProgress();
    res.set("Cache-Control", "no-store").json({ busy: Boolean(p.pending || p.running) });
  });
  r.get("/modules/:id", async (req, res, next) => {
    const mod = await hubModule(req.params.id);
    return mod ? renderHubModule(req, res, mod) : next();
  });
  r.post("/modules/:id/:action", async (req, res, next) => {
    const { action } = req.params;
    if (!["install", "back", "uninstall", "on", "off", "settings", "retry"].includes(action)) return next();
    const mod = await hubModule(req.params.id);
    if (!mod) return next();
    const actor = req.owner.wallet_address;
    const go = (msg = "") => res.redirect(303, `/admin/modules/${mod.id}${msg ? `?msg=${msg}` : ""}`);
    const log = (what, detail = mod.id) => recordAdminAction(actor, what, clientIp(req), detail).catch(() => {});
    const ask = async (what, request) => {
      try {
        if (!requestModule({ id: mod.id, ...request }, actor)) return go("busy");
      } catch (err) {
        logger.error({ err: err.message }, "[MODULES] request failed");
        return go("failed");
      }
      await log(what, request.version ? `${mod.id} ${request.version}` : mod.id);
      return go();
    };
    if (action === "install") {
      if (!mod.action || String(req.body?.version) !== mod.offer.version) return go("offer");
      if (req.body?.confirm !== "yes") return go("confirm");
      if (mod.state === "none") await setInstalledEnabled(mod.id, true, actor);
      return ask(mod.action === "update" ? "MODULE_UPDATE" : "MODULE_INSTALL", { action: "install", version: mod.offer.version });
    }
    if (mod.state === "none") return go();
    if (action === "back") return mod.previous ? ask("MODULE_BACK", { action: "back" }) : go();
    if (action === "retry") {
      if (mod.state !== "failed") return go();
      clearStartCount(mod.id);
      return ask("MODULE_RETRY", { action: "retry" });
    }
    if (action === "uninstall") return ask(req.body?.wipe === "yes" ? "MODULE_DELETE_DATA" : "MODULE_UNINSTALL", { action: "uninstall", wipe: req.body?.wipe === "yes" });
    if (action === "settings") {
      if (!mod.manifest) return go();
      const out = await saveModuleSettings(mod.manifest, req.body, actor);
      if (!out.ok) return renderHubModule(req, res, mod, { errors: out.errors, values: req.body, status: 400 });
      await log("MODULE_SETTINGS");
      return go("saved");
    }
    await setInstalledEnabled(mod.id, action === "on", actor);
    await log(action === "on" ? "MODULE_ENABLE" : "MODULE_DISABLE");
    return go();
  });

  // Built-in modules: details, activate, deactivate (Sprint 4).
  r.get("/modules/:id", async (req, res, next) => {
    const mod = builtinModule(req.params.id);
    if (!mod) return next();
    const states = await moduleStates();
    const state = states.get(mod.id);
    const on = (m) => Boolean(states.get(m.id)?.enabled);
    res.render("admin/module", {
      title: mod.name,
      mod,
      enabled: Boolean(state?.enabled),
      changedBy: state?.changedBy || "",
      service: mod.service ? serviceStatus(mod.service) : null,
      missing: (mod.requires || []).map(builtinModule).filter((m) => !on(m)),
      usedBy: dependents(mod.id).filter(on),
      cli: cliName(),
      wiped: req.query.wiped === "1",
      error: String(req.query.error || "")
    });
  });

  r.post("/modules/:id/:action", async (req, res, next) => {
    const mod = builtinModule(req.params.id);
    if (!mod || !["enable", "disable"].includes(req.params.action)) return next();
    const enable = req.params.action === "enable";
    if (enable && req.body?.confirm !== "yes") return res.redirect(303, `/admin/modules/${mod.id}?error=confirm`);
    // A module needs the ones it builds on, and those stay on while it is used.
    for (const m of enable ? (mod.requires || []).map(builtinModule) : dependents(mod.id)) {
      if ((await isModuleEnabled(m.id)) !== enable) return res.redirect(303, `/admin/modules/${mod.id}?error=${enable ? "requires" : "used"}`);
    }
    // "Delete all page data": the draft first, because only that can fail (agent at work, service off). Then nothing is lost.
    const wipe = !enable && req.body?.wipe === "yes";
    if (wipe) {
      try {
        await wipeDraft();
      } catch (err) {
        logger.warn({ err: err.message }, "[MODULES] page data not deleted");
        return res.redirect(303, `/admin/modules/${mod.id}?error=wipe`);
      }
      deleteVersions();
      resetMenu();
      await recordAdminAction(req.owner.wallet_address, "PAGES_WIPE", clientIp(req), mod.id).catch(() => {});
    }
    await setModuleEnabled(mod.id, enable, req.owner.wallet_address);
    await recordAdminAction(req.owner.wallet_address, enable ? "MODULE_ENABLE" : "MODULE_DISABLE", clientIp(req), mod.id).catch(() => {});
    return res.redirect(303, `/admin/modules/${mod.id}${wipe ? "?wiped=1" : ""}`);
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
    const [adminRows, webauthnRows, onboardingRows, paymentRows, signRows] = await Promise.all([
      listAdminAudit({ limit: 200 }),
      query("SELECT id, user_id, wallet_address, event, status, error_message, created_at FROM webauthn_audit_log ORDER BY id DESC LIMIT 100"),
      query("SELECT id, user_id, event, status, error_message, created_at FROM onboarding_audit_log ORDER BY id DESC LIMIT 100"),
      query("SELECT id, wallet_address, provider, destination, amount_drops, destination_tag, status, tx_hash, error_code, created_at FROM payment_log ORDER BY id DESC LIMIT 100"),
      query("SELECT wallet_address, module_id, provider, title, status, tx_hash, error_code, created_at FROM sign_log ORDER BY id DESC LIMIT 100")
    ]);
    res.render("admin/audit", { title: "Audit log", adminRows, webauthnRows, onboardingRows, paymentRows, signRows });
  });

  r.use((err, req, res, next) => {
    logger.error({ err: err.message }, "[ADMIN] error");
    if (res.headersSent) return next(err);
    res.status(500).render("error", { title: "Admin error", message: "Something went wrong. See the server log." });
  });

  return r;
}
