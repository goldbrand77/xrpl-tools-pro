// Public pages: /support (contact form) and the legal pages (templates in legal/, answers from Admin -> Settings -> Legal pages).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import { getEnv } from "../config/env.js";
import { getSettings } from "../services/settings.js";
import { renderMarkdown, parseFrontMatter, escapeHtml } from "../help/wiki.js";
import { consumeRateLimit, clientIp } from "../middleware/security.js";
import { TOPICS, LIMITS, validateSupport, createSupportMessage } from "../services/support.js";
import { videosOnline } from "./pages.js";
import { cookieTable } from "../site/cookies.js";
import { logger } from "../lib/logger.js";
import { pageSeo } from "./seo.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const LEGAL_DIR = path.join(ROOT, "legal");
// Date of the current legal templates; shown when the admin has not set one.
export const LEGAL_TEMPLATE_DATE = "December 16, 2026";

const cache = new Map();
function loadTemplate(name) {
  if (process.env.NODE_ENV === "production" && cache.has(name)) return cache.get(name);
  const { meta, body } = parseFrontMatter(fs.readFileSync(path.join(LEGAL_DIR, `${name}.md`), "utf8"));
  const t = { meta, body };
  cache.set(name, t);
  return t;
}

/** "Texas, USA" -> "the laws of Texas, USA"; "Houston, Texas" -> "the courts in Houston, Texas". Full phrases stay as written. */
const lawOf = (v) => (/\b(law|laws|legislation)\b/i.test(v) ? v : `the laws of ${v}`);
const courtsOf = (v) => (/\b(court|courts|tribunal|arbitration)\b/i.test(v) ? v : `the courts in ${v}`);

/** {{#if name}}…{{/if}} and {{#unless name}}…{{/unless}}, not nested. */
const choose = (text, on) =>
  text
    .replace(/\{\{#if (\w+)\}\}\n?([\s\S]*?)\{\{\/if\}\}/g, (m, k, part) => (on[k] ? part : ""))
    .replace(/\{\{#unless (\w+)\}\}\n?([\s\S]*?)\{\{\/unless\}\}/g, (m, k, part) => (on[k] ? "" : part));

/** Plain text of the admin as HTML: escaped, empty line = new paragraph. */
const plain = (text) => escapeHtml(text).split(/\n\s*\n/).map((p) => p.trim().replace(/\n/g, "<br>")).join("</p>\n<p>");

/** Legal pages that are switched on. */
export function legalPages(s) {
  return [
    { name: "terms", title: "Terms of Service" },
    { name: "privacy", title: "Privacy Policy" },
    ...(s["legal.risk_page"] ? [{ name: "risk", title: "Risk Notice" }] : []),
    ...(s["legal.imprint_page"] ? [{ name: "imprint", title: "Imprint" }] : [])
  ];
}

/** What is missing on the legal pages, for the admin. */
export function legalGaps(s) {
  const gaps = [];
  if (!s["legal.operator"]) gaps.push("Operator");
  if (!s["legal.governing_law"]) gaps.push("Governing law");
  if (!s["legal.address"] && (s["legal.eu_uk"] || s["legal.imprint_page"])) gaps.push("Operator address");
  if (!s["legal.contact_email"] && s["legal.imprint_page"]) gaps.push("Contact email (for the imprint)");
  return gaps;
}

/** Fill a legal template. All values are escaped; lines whose only value is empty are dropped. */
export function renderLegal(name, s, publicUrl) {
  const { meta, body } = loadTemplate(name);
  const app = s["app.name"] || "XRPL TOOLS";
  const email = String(s["legal.contact_email"] || "").trim();
  const months = Number(s["legal.support_months"] ?? 12);
  const days = Number(s["legal.log_days"] ?? 90);
  const extra = String(s[`legal.${name}_extra`] || "").trim();
  const on = {
    eu: s["legal.eu_uk"] !== false,
    notice: s["legal.cookie_notice"] !== false,
    risk: s["legal.risk_page"] !== false,
    courts: Boolean(s["legal.courts"]),
    representative: Boolean(s["legal.representative"]) && s["legal.eu_uk"] !== false,
    video: Boolean(s["site.video"]),
    checkin: Boolean(s["hub.checkin"]),
    stats: getEnv().statsToHub,
    extra: Boolean(extra)
  };
  const values = {
    age: String(Number(s["legal.min_age"]) || 18),
    courts: s["legal.courts"] ? escapeHtml(courtsOf(s["legal.courts"])) : "",
    representative: escapeHtml(s["legal.representative"] || ""),
    hosting: s["legal.hosting"] ? `our server is run by ${escapeHtml(s["legal.hosting"])}` : "the provider that runs our server processes data for us, bound by a data processing agreement where the law requires one",
    support_keep: months ? `deleted automatically ${months === 1 ? "one month" : `${months} months`} after we received them` : "deleted when they are no longer needed to answer your request",
    log_keep: days ? `deleted automatically after ${days === 1 ? "one day" : `${days} days`}` : "kept as long as they are needed for security",
    extra: plain(extra),
    app: escapeHtml(app),
    operator: escapeHtml(s["legal.operator"] || app),
    address: escapeHtml(s["legal.address"] || ""),
    site: escapeHtml(String(publicUrl || "").replace(/^https?:\/\//, "").replace(/\/$/, "") || "this website"),
    law: s["legal.governing_law"] ? escapeHtml(lawOf(s["legal.governing_law"])) : "the law of the operator's place of business",
    updated: escapeHtml(s["legal.updated"] || LEGAL_TEMPLATE_DATE),
    contact: /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(email)
      ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`
      : '<a href="/support">our support form</a>'
  };
  const source = choose(body, on)
    .replace("{{cookies}}", cookieTable(s))
    .split("\n")
    .filter((line) => !(line.trim() === "{{address}}" && !values.address))
    .join("\n");
  const fill = (text) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in values ? values[k] : m));
  const { html, toc } = renderMarkdown(source);
  return { title: meta.title, description: fill(escapeHtml(meta.description || "")), html: fill(html), toc };
}

export function publicPagesRouter() {
  const r = Router();

  r.get("/impressum", (req, res) => res.redirect(302, "/imprint"));
  for (const name of ["terms", "privacy", "risk", "imprint"]) {
    r.get(`/${name}`, async (req, res, next) => {
      const s = await getSettings();
      if (!legalPages(s).some((p) => p.name === name)) return next();
      const doc = renderLegal(name, { ...s, "site.video": await videosOnline().catch(() => false) }, getEnv().publicUrl);
      const plain = String(doc.description || "").replace(/&(amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]); // the page shows it as HTML
      const seo = await pageSeo(`/${name}`, plain || `${doc.title} of ${s["app.name"] || "this site"}.`, [[doc.title, `/${name}`]], "website");
      return res.render("legal", { title: doc.title, doc, seo, seoPages: !!seo });
    });
  }

  const supportView = async (res, extra = {}) => {
    const s = await getSettings();
    res.render("support", {
      title: "Support",
      enabled: Boolean(s["support.enabled"]),
      topics: TOPICS,
      limits: LIMITS,
      values: { topic: "", name: "", email: "", subject: "", message: "" },
      errors: {},
      ticket: "",
      sent: false,
      ...extra
    });
  };

  r.get("/support", async (req, res) => {
    const sent = String(req.query.sent || "");
    const ticket = /^[2-9A-Z]{4}-[2-9A-Z]{4}$/.test(sent) ? sent : "";
    await supportView(res, { ticket, sent: Boolean(ticket) || sent === "ok", values: { topic: TOPICS.some((t) => t.id === req.query.topic) ? String(req.query.topic) : "", name: "", email: "", subject: "", message: "" } });
  });

  r.post("/support", async (req, res, next) => {
    try {
      const s = await getSettings();
      if (!s["support.enabled"]) return res.status(404).render("error", { title: "Not found", message: "This page does not exist." });
      // Honeypot: real visitors never see or fill this field.
      if (String(req.body?.website || "")) return res.redirect(303, "/support?sent=ok");
      const walletAddress = req.owner?.connected ? req.owner.wallet_address : null;
      const { values, errors } = validateSupport(req.body, { walletAddress });
      if (Object.keys(errors).length) {
        res.status(400);
        return supportView(res, { values, errors });
      }
      const limited = await consumeRateLimit("support", clientIp(req), Number(s["support.max_per_hour"]) || 5, 3600);
      if (!limited.ok) {
        res.status(429);
        return supportView(res, { values, errors: { form: `You have sent several messages in a short time. Please try again in ${Math.ceil(limited.retryAfterSec / 60)} minutes.` } });
      }
      const ticket = await createSupportMessage(values, { walletAddress, ip: clientIp(req) });
      logger.info({ ticket, topic: values.topic }, "[SUPPORT] message received");
      return res.redirect(303, `/support?sent=${ticket}`);
    } catch (err) {
      return next(err);
    }
  });

  return r;
}
