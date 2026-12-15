// Public pages: /support (contact form), /terms and /privacy (operator details from Admin -> Settings -> Support and legal).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import { getEnv } from "../config/env.js";
import { getSettings } from "../services/settings.js";
import { renderMarkdown, parseFrontMatter, escapeHtml } from "../help/wiki.js";
import { consumeRateLimit, clientIp } from "../middleware/security.js";
import { TOPICS, LIMITS, validateSupport, createSupportMessage } from "../services/support.js";
import { logger } from "../lib/logger.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const LEGAL_DIR = path.join(ROOT, "legal");
// Date of the current legal templates; shown when the admin has not set one.
export const LEGAL_TEMPLATE_DATE = "December 15, 2026";

const cache = new Map();
function loadTemplate(name) {
  if (process.env.NODE_ENV === "production" && cache.has(name)) return cache.get(name);
  const { meta, body } = parseFrontMatter(fs.readFileSync(path.join(LEGAL_DIR, `${name}.md`), "utf8"));
  const t = { meta, body };
  cache.set(name, t);
  return t;
}

/** Fill a legal template. All values are escaped; lines whose only value is empty are dropped. */
export function renderLegal(name, s, publicUrl) {
  const { meta, body } = loadTemplate(name);
  const app = s["app.name"] || "XRPL TOOLS";
  const email = String(s["legal.contact_email"] || "").trim();
  const values = {
    app: escapeHtml(app),
    operator: escapeHtml(s["legal.operator"] || app),
    address: escapeHtml(s["legal.address"] || ""),
    site: escapeHtml(String(publicUrl || "").replace(/^https?:\/\//, "").replace(/\/$/, "") || "this website"),
    law: escapeHtml(s["legal.governing_law"] || "the law of the operator's place of business"),
    updated: escapeHtml(s["legal.updated"] || LEGAL_TEMPLATE_DATE),
    contact: /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(email)
      ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`
      : '<a href="/support">our support form</a>'
  };
  const source = body
    .split("\n")
    .filter((line) => !(line.trim() === "{{address}}" && !values.address))
    .join("\n");
  const fill = (text) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in values ? values[k] : m));
  const { html, toc } = renderMarkdown(source);
  return { title: meta.title, description: fill(escapeHtml(meta.description || "")), html: fill(html), toc };
}

export function publicPagesRouter() {
  const r = Router();

  for (const name of ["terms", "privacy"]) {
    r.get(`/${name}`, async (req, res) => {
      const doc = renderLegal(name, await getSettings(), getEnv().publicUrl);
      res.render("legal", { title: doc.title, doc });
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
