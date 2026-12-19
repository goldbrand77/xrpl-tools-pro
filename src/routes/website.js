// Admin -> Design: design template, colors and logo for every install, no module needed. The menu comes with the
// Website Builder module. Mounted in the admin router.
import express, { Router } from "express";
import fs from "node:fs";
import { isModuleEnabled, requireModule } from "../modules/builtin.js";
import { recordAdminAction } from "../services/settings.js";
import { clientIp } from "../middleware/security.js";
import { extension } from "../agent/files.js";
import { publishedFile, publishedFiles } from "../agent/site.js";
import { pageTitle } from "./pages.js";
import { COLORS, CORNERS, FONTS, TEMPLATES, parseDesign, themeVars } from "../site/theme.js";
import { CORE_PAGES, LOGO_MAX, LOGO_TYPES, MENU_MAX, WEBSITE, logoFile, pageHref, parseMenu, saveLogo, saveSite, siteConfig, siteLook } from "../site/config.js";

export function websiteRouter() {
  const r = Router();
  const menuModule = requireModule(WEBSITE);
  const save = (action, fn) => async (req, res) => {
    try {
      fn(req);
      await recordAdminAction(req.owner.wallet_address, action, clientIp(req)).catch(() => {});
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err.message).slice(0, 300) });
    }
  };

  r.get("/", async (req, res) => {
    const c = siteConfig();
    const menuOn = await isModuleEnabled(WEBSITE).catch(() => false);
    const own = !menuOn ? [] : publishedFiles()
      .filter((f) => extension(f.path) === "html")
      .map((f) => ({ href: pageHref(f.path), label: pageTitle(fs.readFileSync(publishedFile(f.path), "utf8")) || f.path }));
    res.render("admin/website", {
      title: menuOn ? "Design and menu" : "Design",
      menuOn,
      design: c.design,
      menu: c.menu,
      logo: c.logo ? `/brand/${c.logo}` : "",
      menuMax: MENU_MAX,
      data: { menu: c.menu, design: c.design, templates: TEMPLATES, own, core: CORE_PAGES, max: MENU_MAX },
      TEMPLATES, FONTS, CORNERS, COLORS
    });
  });

  // Colors for the preview on the page, before anything is saved.
  r.post("/preview", (req, res) => {
    try {
      res.json({ ok: true, vars: themeVars(parseDesign(req.body)) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  r.post("/design", save("SITE_DESIGN", (req) => saveSite({ design: parseDesign(req.body) })));
  r.post("/menu", menuModule, save("SITE_MENU", (req) => saveSite({ menu: parseMenu(req.body?.menu) })));
  r.post("/logo", express.raw({ type: "application/octet-stream", limit: LOGO_MAX }), save("SITE_LOGO", (req) => saveLogo(req.body)));
  r.post("/logo/remove", save("SITE_LOGO_REMOVE", () => saveSite({ logo: null })));
  r.use((err, req, res, next) => (err?.type === "entity.too.large" ? res.status(413).json({ ok: false, error: "The logo may be up to 512 KB." }) : next(err)));
  return r;
}

/** Public files of the design: /theme.css and /brand/<logo>. No session, no cookies. */
export function brandRouter() {
  const r = Router();
  r.get("/theme.css", async (req, res) => {
    const look = await siteLook();
    res.set("Cache-Control", "no-cache").type("text/css").send(look.css);
  });
  r.get("/brand/:name", async (req, res) => {
    const f = logoFile(req.params.name);
    if (!f) return res.status(404).type("text/plain").send("not found");
    // An SVG opened directly could carry scripts: sandbox it. As <img> it never runs any.
    res.set({ "Content-Type": LOGO_TYPES[extension(f)], "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'", "Cache-Control": "public, max-age=86400" });
    return res.send(fs.readFileSync(f));
  });
  return r;
}
