// Admin -> Check-in: what this installation tells the module hub, and the switch for it.
import { Router } from "express";
import { saveGroup, recordAdminAction } from "../services/settings.js";
import { clientIp } from "../middleware/security.js";
import { checkinStatus, sendCheckin, NOTICE_DAYS } from "../registry/checkin.js";

const DONE = { on: "The daily check-in is on.", off: "The daily check-in is off. Nothing is sent any more.", sent: "Sent. The module hub has received it." };

export function checkinRouter() {
  const r = Router();
  r.get("/", async (req, res) => res.render("admin/checkin", { title: "Check-in", c: await checkinStatus(), done: DONE[req.query.done] || "", failed: req.query.failed === "1", noticeDays: NOTICE_DAYS }));
  r.post("/switch", async (req, res) => {
    const on = req.body.on === "1";
    await saveGroup("modules", { "hub.checkin": on ? "1" : "" }, { actor: req.owner.wallet_address, ip: clientIp(req) });
    res.redirect(303, `/admin/checkin?done=${on ? "on" : "off"}`);
  });
  r.post("/send", async (req, res) => {
    const out = await sendCheckin();
    await recordAdminAction(req.owner.wallet_address, "CHECKIN_SEND", clientIp(req));
    res.redirect(303, `/admin/checkin?${out.ok ? "done=sent" : "failed=1"}`);
  });
  return r;
}
