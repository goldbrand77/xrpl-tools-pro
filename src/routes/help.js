// Help wiki pages (R-7xx). Admin-only pages answer 404 for everyone else, as if they did not exist.
import { Router } from "express";
import { visiblePages, groupPages, fillPlaceholders, fillText, cliName } from "../help/wiki.js";

export function helpRouter() {
  const r = Router();

  const context = (req, res) => {
    const isAdmin = Boolean(req.owner?.connected && req.owner.access?.isAdmin);
    const pages = visiblePages(isAdmin);
    const values = { appName: res.locals.app?.name || "XRPL TOOLS", cli: cliName() };
    return { pages, values };
  };

  r.get("/", (req, res) => {
    const { pages, values } = context(req, res);
    res.render("help", {
      title: "Help",
      groups: groupPages(pages),
      page: null,
      fill: (s) => fillText(s, values)
    });
  });

  // Search index: page and section text, only of the pages this visitor may see.
  r.get("/search.json", (req, res) => {
    const { pages, values } = context(req, res);
    res.set("Cache-Control", "no-store");
    res.json({
      pages: pages.map((p) => ({
        slug: p.slug,
        title: p.title,
        description: fillPlaceholders(p.description, values, false),
        sections: p.sections.map((s) => ({ heading: s.heading, id: s.id, text: fillPlaceholders(s.text, values, false) }))
      }))
    });
  });

  r.get("/:slug", (req, res, next) => {
    const { pages, values } = context(req, res);
    const i = pages.findIndex((p) => p.slug === req.params.slug);
    if (i < 0) return next();
    const page = pages[i];
    res.render("help", {
      title: `${page.title} · Help`,
      groups: groupPages(pages),
      page: { ...page, html: fillPlaceholders(page.html, values) },
      prev: pages[i - 1] || null,
      next: pages[i + 1] || null,
      fill: (s) => fillText(s, values)
    });
  });

  return r;
}
