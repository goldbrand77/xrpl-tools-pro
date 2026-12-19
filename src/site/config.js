// Website Builder: the owner's menu, design and logo. Kept in CUSTOM_DIR/site.json next to the published pages: updates of
// the stack never change it, and every backup has it. Used only while the module is active.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isModuleEnabled } from "../modules/builtin.js";
import { pathProblem } from "../agent/files.js";
import { currentVersion, publishedFile, resolvePage } from "../agent/site.js";
import { DEFAULT_DESIGN, parseDesign, themeCss } from "./theme.js";

export const WEBSITE = "website-builder";
export const MENU_MAX = 6;
// Pages of the core the owner can add to the menu.
export const CORE_PAGES = Object.freeze([
  { href: "/", label: "Home" },
  { href: "/help", label: "Help" },
  { href: "/support", label: "Support" }
]);
export const LOGO_TYPES = Object.freeze({ png: "image/png", svg: "image/svg+xml", webp: "image/webp", jpg: "image/jpeg" });
export const LOGO_MAX = 512 * 1024;

const dir = () => path.resolve(process.env.CUSTOM_DIR || ".dev/custom");
const file = () => path.join(dir(), "site.json");
const DEFAULT = Object.freeze({ menu: [{ label: "Home", href: "/" }], design: DEFAULT_DESIGN, logo: null });

/** Checked menu. Own pages (/p/...), three core pages or https addresses. */
export function parseMenu(raw) {
  if (!Array.isArray(raw)) throw new Error("The menu is not valid.");
  if (raw.length > MENU_MAX) throw new Error(`The menu can have up to ${MENU_MAX} entries.`);
  return raw.map((e) => {
    const label = String(e?.label || "").replace(/\s+/g, " ").trim();
    const href = String(e?.href || "").trim();
    if (!label || label.length > 24 || /[\u0000-\u001f<>]/.test(label)) throw new Error("Every menu entry needs a name of up to 24 characters.");
    const own = /^\/p\/(.*)$/.exec(href);
    let ok = CORE_PAGES.some((p) => p.href === href) || (own && (own[1] === "" || !pathProblem(`${own[1]}.html`)));
    if (!ok && /^https:\/\//i.test(href) && href.length <= 300) {
      try {
        const u = new URL(href);
        ok = !u.username && !u.password;
      } catch {}
    }
    if (!ok) throw new Error(`"${label}": choose a page, or enter an address that starts with https://.`);
    return { label, href };
  });
}

/** about.html -> /p/about, news/index.html -> /p/news, index.html -> /p/ */
export const pageHref = (file) => `/p/${file.replace(/(^|\/)index\.html$|\.html$/, "")}`;

/** A short menu name from a page title: "Stay safe – Our club" -> "Stay safe". */
export function menuLabel(title) {
  const t = String(title).split(/\s+[–—|·-]\s+/)[0].replace(/[<>\s]+/g, " ").trim();
  return t.length <= 24 ? t : t.slice(0, 25).replace(/\s+\S*$/, "").slice(0, 24);
}

/** Pages that are not in the menu yet. `added`: not online so far, so worth suggesting. */
export function menuSuggestions(pages, menu = siteConfig().menu) {
  return pages
    .filter((p) => p.file !== "index.html" && !menu.some((m) => m.href === pageHref(p.file)))
    .map((p) => ({ href: pageHref(p.file), label: menuLabel(p.title) || menuLabel(p.file.replace(/\.html$/, "")), added: p.added }));
}

let cache = { key: "", value: DEFAULT };
export function siteConfig() {
  let key = "";
  try {
    const st = fs.statSync(file());
    key = `${file()}:${st.ino}:${st.mtimeMs}:${st.size}`;
  } catch {
    return DEFAULT;
  }
  if (cache.key === key) return cache.value;
  const value = { ...DEFAULT };
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8"));
    // Checked again on reading: a restored or edited file can't bring in anything the forms refuse.
    try { value.menu = parseMenu(raw.menu ?? DEFAULT.menu); } catch {}
    try { value.design = parseDesign(raw.design); } catch {}
    if (/^[0-9a-f]{16}\.(png|svg|webp|jpg)$/.test(raw.logo || "") && fs.existsSync(path.join(dir(), "brand", raw.logo))) value.logo = raw.logo;
  } catch {}
  cache = { key, value };
  return value;
}

/** The menu back to the standard. Design and logo stay: they don't belong to the Website Builder. */
export function resetMenu() {
  saveSite({ menu: DEFAULT.menu });
}

export function saveSite(change) {
  const next = { ...siteConfig(), ...change };
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(`${file()}.tmp`, JSON.stringify(next, null, 2) + "\n");
  fs.renameSync(`${file()}.tmp`, file());
}

/** File type by content, not by name. */
export function logoType(data) {
  if (data.length > 8 && data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "png";
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpg";
  if (data.length > 12 && data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(data.toString("utf8", 0, 4096))) return "svg";
  return null;
}

export function saveLogo(data) {
  if (!data?.length || data.length > LOGO_MAX) throw new Error("The logo may be up to 512 KB.");
  const type = logoType(data);
  if (!type) throw new Error("Use a PNG, SVG, WebP or JPG image.");
  const name = `${crypto.createHash("sha256").update(data).digest("hex").slice(0, 16)}.${type}`;
  const brand = path.join(dir(), "brand");
  fs.mkdirSync(brand, { recursive: true });
  fs.writeFileSync(path.join(brand, name), data);
  saveSite({ logo: name });
  for (const n of fs.readdirSync(brand)) if (n !== name) fs.rmSync(path.join(brand, n), { force: true });
}

export const logoFile = (name) => (siteConfig().logo === name ? path.join(dir(), "brand", name) : null);

const hash = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 10);

/** An own page that is offline is left out of the menu; it comes back with the page. */
async function onlineEntries(menu) {
  const version = currentVersion();
  const online = await Promise.all(menu.map(async ({ href }) => {
    if (!href.startsWith("/p/")) return true;
    return version !== null && (href === "/p/" || Boolean(await resolvePage(href.slice(3), (f) => Boolean(publishedFile(f, version)))));
  }));
  return menu.filter((_, i) => online[i]);
}

/**
 * What the layout needs. Design and logo belong to every install (Admin -> Design); the menu, "Get this App" and the
 * start page come with the Website Builder module (`active`).
 */
export async function siteLook() {
  const c = siteConfig();
  const css = themeCss(c.design);
  // An install that never changed its design keeps the stack's own style sheet only.
  const custom = css !== themeCss(DEFAULT_DESIGN);
  const look = { active: false, menu: null, logo: c.logo ? `/brand/${c.logo}` : "", css, version: custom ? hash(css) : "" };
  if (!(await isModuleEnabled(WEBSITE).catch(() => false))) return look;
  return { ...look, active: true, menu: await onlineEntries(c.menu), version: hash(css) };
}
