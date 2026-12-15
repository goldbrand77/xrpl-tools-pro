// A-206: the admin's own pages.
//   /p/<page>                 the core layout (header, footer, Help, credit) around a frame; never editable by the agent
//   /p-content/<file>         the files of the online version, for that frame
//   /p-draft/<token>/<file>   the files of the draft, for the preview in the Builder (admins get the token)
// Content is untrusted. Every answer carries a CSP "sandbox" header: the browser gives it an origin of its own, so it has no
// access to cookies, the login, the API as the user or the passkey wallet, even when opened directly. It can load only
// files of the same site version and cannot send requests anywhere else.
import crypto from "node:crypto";
import fs from "node:fs";
import { Router } from "express";
import { getRedis } from "../db/redis.js";
import { isModuleEnabled } from "../modules/builtin.js";
import { MIME, extension, pathProblem } from "../agent/files.js";
import { publishedFile, publishedFiles, resolvePage } from "../agent/site.js";
import { draft, readDraft } from "../agent/client.js";
import { siteLook } from "../site/config.js";

export const MODULE = "coding-agent";
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const PREVIEW_SECONDS = 4 * 3600;
export const FRAME_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

/** The layout around own pages may show YouTube videos, after a click (public/js/page.js). No other page of the site can. */
export function allowVideo(res) {
  res.set("Content-Security-Policy", `${res.get("Content-Security-Policy") || "default-src 'self'"};frame-src 'self' https://www.youtube-nocookie.com`);
}

/** Content-Security-Policy of page content. `base` is an absolute URL ending in "/". */
export function contentPolicy(base) {
  return [
    `sandbox ${FRAME_SANDBOX}`,
    "default-src 'none'",
    `script-src ${base} 'unsafe-inline'`,
    `style-src ${base} 'unsafe-inline'`,
    `img-src ${base} data: blob:`,
    `font-src ${base} data:`,
    `media-src ${base} data: blob:`,
    `connect-src ${base}`,
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'"
  ].join("; ");
}

// Added to every page: tells the layout its height and hands links over to it (checked again in /js/page.js).
const bridge = (prefix) => `
<script>(function(){var P=${JSON.stringify(prefix)},last=0,w=window.parent;if(w===window)return;
function post(m){w.postMessage(m,"*")}
function size(){var d=document.documentElement,b=document.body,h=Math.ceil(Math.max(d.getBoundingClientRect().height,b?b.getBoundingClientRect().bottom+window.scrollY:0));if(h!==last){last=h;post({xt:"height",value:h})}}
if(window.ResizeObserver){var o=new ResizeObserver(size);o.observe(document.documentElement);if(document.body)o.observe(document.body)}
window.addEventListener("load",size);size();
window.addEventListener("message",function(e){if(e.source===w&&e.data&&e.data.xt==="size"){last=0;size()}});
document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(!a||e.defaultPrevented||e.button||e.ctrlKey||e.metaKey||e.shiftKey)return;
var u;try{u=new URL(a.href)}catch(x){return}var here=new URL(location.href);
if(u.origin!==here.origin){a.target="_blank";a.rel="noopener noreferrer";return}
e.preventDefault();
if(u.pathname===here.pathname&&u.hash){var t=document.getElementById(decodeURIComponent(u.hash.slice(1)));if(t)post({xt:"scroll",value:t.getBoundingClientRect().top+window.scrollY});return}
if(u.pathname.indexOf(P)===0)post({xt:"page",value:u.pathname.slice(P.length)});else post({xt:"site",value:u.pathname+u.search})})})()</script>
`;

// The frame is as high as the page, so the page needs no scroll bar. One that shows up for a moment takes width, the page gets
// lower, and the height it reports then is too small: the bar would stay. The page can still be scrolled.
const NO_BAR = "html{scrollbar-width:none}html::-webkit-scrollbar{display:none}";

// The site's design for the owner's pages: variables they can use, before their own styles.
function withTheme(html, css) {
  const s = html.toString("utf8");
  const at = /<head[^>]*>/i.exec(s) || /<html[^>]*>/i.exec(s) || /<!doctype[^>]*>/i.exec(s);
  const i = at ? at.index + at[0].length : 0;
  return Buffer.from(`${s.slice(0, i)}<style>${css}${NO_BAR}</style>${s.slice(i)}`);
}

async function sendContent(req, res, { path, data, prefix, store }) {
  const host = String(req.get("host") || "");
  if (!/^[A-Za-z0-9.:[\]-]{1,255}$/.test(host)) return res.status(400).type("text/plain").send("bad host");
  res.set({
    "Content-Security-Policy": contentPolicy(`${req.protocol}://${host}${prefix}`),
    "Content-Type": MIME[extension(path)],
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), publickey-credentials-get=()",
    // The page has an origin of its own, so its files are "cross-origin" to it. They are public and carry no login.
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Cache-Control": store
  });
  return res.send(extension(path) === "html" ? Buffer.concat([withTheme(data, (await siteLook()).css), Buffer.from(bridge(prefix))]) : data);
}

/** Files for the frame. Mounted before sessions and cookies: content never depends on who is asking. */
export function contentRouter() {
  const r = Router();
  const notFound = (res) => res.status(404).type("text/plain").send("not found");

  r.get("/p-content/{*file}", async (req, res, next) => {
    try {
      if (!(await isModuleEnabled(MODULE).catch(() => false))) return notFound(res);
      const p = [].concat(req.params.file || []).join("/");
      const file = await resolvePage(p, (f) => Boolean(publishedFile(f)));
      if (!file) return notFound(res);
      // Opened directly instead of in the frame: show it in the layout.
      if (extension(file) === "html" && req.get("sec-fetch-dest") === "document") return res.redirect(302, `/p/${file.replace(/(^|\/)index\.html$|\.html$/, "$1")}`);
      return await sendContent(req, res, { path: file, data: fs.readFileSync(publishedFile(file)), prefix: "/p-content/", store: "no-cache" });
    } catch (err) {
      return next(err);
    }
  });

  r.get("/p-draft/:token/{*file}", async (req, res, next) => {
    try {
      const { token } = req.params;
      if (!TOKEN.test(token) || !(await getRedis().get(`agent:preview:${token}`)) || !(await isModuleEnabled(MODULE))) return notFound(res);
      const p = [].concat(req.params.file || []).join("/");
      let files;
      try {
        files = new Set((await draft()).files.map((f) => f.path));
      } catch {
        return notFound(res);
      }
      const file = await resolvePage(p, (f) => files.has(f));
      if (!file) return notFound(res);
      return await sendContent(req, res, { path: file, data: await readDraft(file), prefix: `/p-draft/${token}/`, store: "no-store" });
    } catch (err) {
      return next(err);
    }
  });
  return r;
}

/** A preview address for one admin, valid for four hours. */
export async function previewToken(wallet) {
  const key = `agent:preview-of:${wallet}`;
  const known = await getRedis().get(key);
  const token = known || crypto.randomBytes(24).toString("base64url");
  await getRedis().set(`agent:preview:${token}`, "1", "EX", PREVIEW_SECONDS);
  await getRedis().set(key, token, "EX", PREVIEW_SECONDS);
  return token;
}

export function pageTitle(html) {
  const t = String(html).match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1] || "";
  return t.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim().slice(0, 80);
}

/** The owner's start page in the core layout, if one is online. */
export function showHome(res) {
  const f = publishedFile("index.html");
  if (!f) return false;
  allowVideo(res);
  res.render("page", { title: pageTitle(fs.readFileSync(f, "utf8")) || "Home", src: "/p-content/index.html", sandbox: FRAME_SANDBOX });
  return true;
}

/** The pages in the core layout. */
export function pagesRouter() {
  const r = Router();
  r.get(["/p", "/p/{*page}"], async (req, res, next) => {
    if (!(await isModuleEnabled(MODULE).catch(() => false))) return next();
    if (req.path === "/p") return res.redirect(302, "/p/");
    const p = [].concat(req.params.page || []).join("/");
    const file = await resolvePage(p, (f) => Boolean(publishedFile(f)));
    if (!file) {
      const pages = p ? [] : publishedFiles().filter((f) => extension(f.path) === "html");
      if (!pages.length) return next();
      return res.render("page_list", { title: "Pages", pages: pages.map((f) => ({ href: `/p/${f.path.replace(/\.html$/, "")}`, name: pageTitle(fs.readFileSync(publishedFile(f.path), "utf8")) || f.path })) });
    }
    if (extension(file) !== "html") return res.redirect(302, `/p-content/${file}`);
    const title = pageTitle(fs.readFileSync(publishedFile(file), "utf8")) || "Page";
    allowVideo(res);
    return res.render("page", { title, src: `/p-content/${file}`, sandbox: FRAME_SANDBOX });
  });
  return r;
}

/** Does a page that is online offer a YouTube video? For the Privacy Policy. */
export const videosOnline = async () => (await pagesOnline()) && publishedFiles().some((f) => extension(f.path) === "html" && /\sdata-video="/.test(fs.readFileSync(publishedFile(f.path), "utf8")));

export const pagesOnline = async () => (await isModuleEnabled(MODULE).catch(() => false)) && publishedFiles().some((f) => !pathProblem(f.path) && extension(f.path) === "html");
