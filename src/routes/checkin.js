// The check-in lives in Admin -> Settings -> Module hub (switch and the whole message). The old address leads there.
import { Router } from "express";

export function checkinRouter() {
  const r = Router();
  r.get("/", (req, res) => res.redirect(301, "/admin/settings/modules#checkin"));
  return r;
}
