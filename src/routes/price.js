import { Router } from "express";
import { rateLimit } from "../middleware/security.js";
import { getSettings } from "../services/settings.js";
import { getPrice, priceShown } from "../services/price.js";

export function priceRouter() {
  const r = Router();
  r.get("/price", rateLimit("price", 60, 60), async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!priceShown(await getSettings())) return res.status(404).json({ ok: false, code: "PRICE_OFF", error: "the price is not shown on this site" });
    const price = await getPrice();
    return price ? res.json({ ok: true, ...price }) : res.status(503).json({ ok: false, code: "NO_PRICE", error: "no price at the moment" });
  });
  return r;
}
