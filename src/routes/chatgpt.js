// Connect the admin's ChatGPT plan for Codex (Admin -> Settings -> Coding agent). JSON, admins only.
import { Router } from "express";
import { requireModule } from "../modules/builtin.js";
import { getSetting, recordAdminAction, saveGroup } from "../services/settings.js";
import { clientIp } from "../middleware/security.js";
import { logger } from "../lib/logger.js";
import { finishLogin, refreshModels, signOut, startLogin } from "../agent/chatgpt.js";
import { MODULE } from "./pages.js";

export function chatgptRouter() {
  const r = Router();
  r.use(requireModule(MODULE));
  const json = (fn) => async (req, res) => {
    const who = { actor: req.owner.wallet_address, ip: clientIp(req) };
    try {
      res.set("Cache-Control", "no-store").json({ ok: true, ...(await fn(req, who)) });
    } catch (err) {
      if (!err.expected) logger.error({ err: err.message }, "[CHATGPT] failed");
      res.status(400).json({ ok: false, error: err.expected ? err.message : "This did not work. Try again." });
    }
  };
  const audit = (who, action) => recordAdminAction(who.actor, action, who.ip).catch(() => {});

  r.post("/start", json(async (req, who) => {
    const out = await startLogin({ actor: who.actor, other: req.body?.other === true });
    await audit(who, "CHATGPT_CONNECT");
    return out;
  }));

  r.post("/finish", json(async (req, who) => {
    const { first } = await finishLogin(req.body?.address, who.actor);
    return { first };
  }));

  r.post("/test", json(async () => ({ models: (await refreshModels()).length })));

  r.post("/disconnect", json(async (req, who) => {
    const confirmed = await signOut(who.actor);
    await audit(who, "CHATGPT_DISCONNECT");
    // Back to Claude Code when it is ready to use.
    if ((await getSetting("agent.provider")) === "codex" && (await getSetting("agent.api_key"))) await saveGroup("agent", { "agent.provider": "claude" }, who);
    return { confirmed };
  }));
  return r;
}
