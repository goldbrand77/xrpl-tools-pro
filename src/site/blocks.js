// Website Builder: ready-made blocks for pages (Admin -> Pages). A block is stored in the page itself:
//   <!-- block:faq <check> {"title":…} -->
//   <section class="xb xb-faq">…</section>
//   <!-- /block -->
// The page stays a normal file of the draft, with the same checks, versions and preview as everything from the agent. <check>
// is a hash of the HTML: if somebody changed it by hand, the part counts as own content and its form never overwrites it.
import fs from "node:fs";
import { extension, pathProblem, sha256 } from "../agent/files.js";
import { coverName } from "./youtube.js";
import { escapeHtml as esc } from "../help/wiki.js";

export const BLOCKS_MAX = 60;
const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "svg"]);
export const isImage = (p) => IMAGES.has(extension(p));

const line = (key, label, max, o = {}) => ({ key, label, type: "line", max, ...o });
const area = (key, label, max, o = {}) => ({ key, label, type: "area", max, ...o });
const image = () => [
  { key: "image", label: "Image", type: "image" },
  line("alt", "Image description", 200, { help: "For people who can't see the image.", with: "image" })
];
const focus = () => ({ key: "focus", label: "Visible part of the image", type: "choice", options: { center: "Middle", top: "Top", bottom: "Bottom" }, with: "image" });
const link = (n = "") => [line(`button${n}`, n ? "Second button" : "Button", 40), { key: `link${n}`, label: "Button leads to", type: "link", with: `button${n}` }];
const choice = (key, label, options) => ({ key, label, type: "choice", options });

// What the forms ask for, in this order. `sample` fills a new block; texts that start with "Example" are reported before publishing.
export const BLOCKS = Object.freeze({
  hero: {
    name: "Welcome", about: "Large title with text, image and buttons",
    fields: [line("title", "Title", 120), area("text", "Text", 600), ...image(), ...link(), ...link(2), choice("align", "Position", { left: "Left", center: "Centered" })],
    sample: { title: "Example title", text: "Example text. Say in one or two sentences what this site is about.", button: "", align: "left" }
  },
  text: {
    name: "Text", about: "Heading and text, with an image beside it if you like",
    fields: [line("title", "Heading", 120), area("text", "Text", 6000, { help: "An empty line starts a new paragraph. Lines that start with - become a list." }), ...image(), choice("side", "Image position", { right: "Right", left: "Left" })],
    sample: { title: "Example heading", text: "Example text. Replace it with your own.", side: "right" }
  },
  slider: {
    name: "Slider", about: "Images, videos or messages to swipe through",
    fields: [line("title", "Heading", 120)],
    items: { name: "Slide", max: 12, fields: [...image(), focus(), { key: "video", label: "YouTube video", type: "video", hint: "https://www.youtube.com/watch?v=…", help: "Address of the video. It opens large when somebody clicks on it. Without an image of your own, the slide shows the preview image from YouTube." }, line("title", "Title", 120), area("text", "Text", 400), ...link()] },
    sample: { title: "", items: [{ title: "Example slide one", text: "Example text." }, { title: "Example slide two", text: "Example text." }] }
  },
  gallery: {
    name: "Gallery", about: "Images in a grid; a click shows them full screen",
    fields: [line("title", "Heading", 120)],
    items: { name: "Image", max: 60, fields: [...image(), line("caption", "Caption", 160)] },
    sample: { title: "Gallery", items: [{}] }
  },
  faq: {
    name: "FAQ", about: "Questions that open to show the answer",
    fields: [line("title", "Heading", 120)],
    items: { name: "Question", max: 40, fields: [line("title", "Question", 200), area("text", "Answer", 3000)] },
    sample: { title: "Frequently asked questions", items: [{ title: "Example question?", text: "Example answer. Replace it with your own." }] }
  },
  pricing: {
    name: "Prices", about: "Up to four offers side by side",
    fields: [line("title", "Heading", 120), area("text", "Text", 400)],
    items: {
      name: "Offer", max: 4,
      fields: [line("title", "Name", 60), line("price", "Price", 30, { hint: "10 XRP" }), line("per", "Period or unit", 30, { hint: "per month" }), area("text", "Short description", 300),
        area("features", "What is included", 1500, { help: "One per line." }), ...link(), { key: "best", label: "Highlight this offer", type: "yes" }]
    },
    sample: { title: "Prices", text: "", items: [{ title: "Example offer", price: "0 XRP", per: "", features: "Example feature" }] }
  },
  team: {
    name: "Team", about: "People with photo, role and link",
    fields: [line("title", "Heading", 120)],
    items: { name: "Person", max: 40, fields: [line("title", "Name", 80), line("role", "Role", 80), ...image(), area("text", "About", 400), ...link()] },
    sample: { title: "Team", items: [{ title: "Example name", role: "Example role" }] }
  },
  countdown: {
    name: "Countdown", about: "Time left until a date",
    fields: [line("title", "Title", 120), area("text", "Text", 400), { key: "date", label: "Date and time", type: "date", help: "In your time zone. Every visitor sees it in their own." }, line("after", "Text when the time is over", 160), ...link()],
    sample: { title: "Example event", text: "", date: "", after: "It has started." }
  },
  xrp: {
    name: "XRP price", about: "Live price of XRP in RLUSD, and the RLUSD on the XRP Ledger",
    fields: [line("title", "Heading", 120), area("text", "Text", 400), choice("show", "Show", { both: "Price and RLUSD supply", price: "Price only" })],
    sample: { title: "XRP price", text: "", show: "both" }
  }
});

// Checks ------------------------------------------------------------------------------------------------------
const LINK = /^(https:\/\/[^\s"'<>\\]{3,280}|\/(?!\/)[A-Za-z0-9._/-]{0,200}(\?[A-Za-z0-9._=&-]{1,100})?|[A-Za-z0-9_-][A-Za-z0-9._/-]{0,190}\.html(#[\w-]{1,60})?)$/;
const VIDEO = /^https:\/\/(?:(?:www\.|m\.|music\.)?youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&#][^\s"'<>]*)?$/;
const DATE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/;

function value(f, raw) {
  if (f.type === "yes") return raw === true;
  const v = String(raw ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim();
  if (f.type === "choice") return Object.hasOwn(f.options, v) ? v : Object.keys(f.options)[0];
  if (!v) return "";
  if (f.type === "image") {
    if (pathProblem(v) || !isImage(v)) throw new Error("choose an image from the list.");
    return v;
  }
  if (f.type === "link") {
    if (!LINK.test(v) || v.includes("..")) throw new Error("choose a page, or enter an address that starts with https://.");
    if (v.startsWith("https://")) {
      const u = URL.canParse(v) ? new URL(v) : null;
      if (!u || u.username || u.password) throw new Error("this address is not valid.");
    }
    return v;
  }
  if (f.type === "video") {
    const id = VIDEO.exec(v)?.[1];
    if (!id) throw new Error("paste the address of a YouTube video.");
    return `https://www.youtube.com/watch?v=${id}`;
  }
  if (f.type === "date") {
    if (!DATE.test(v) || Number.isNaN(Date.parse(v))) throw new Error("this date is not valid.");
    return v;
  }
  const t = f.type === "line" ? v.replace(/\s+/g, " ") : v;
  if (t.length > f.max) throw new Error(`use up to ${f.max} characters.`);
  return t;
}

function fields(list, raw, where) {
  const out = {};
  for (const f of list) {
    try {
      out[f.key] = value(f, raw?.[f.key]);
    } catch (err) {
      throw new Error(`${where}, ${f.label}: ${err.message}`);
    }
  }
  return out;
}

/** Checked data of a block: known fields only. Throws with a sentence for the admin. */
export function cleanBlock(type, raw) {
  const def = Object.hasOwn(BLOCKS, type) ? BLOCKS[type] : null;
  if (!def) throw new Error("Unknown block.");
  const data = fields(def.fields, raw, def.name);
  if (def.items) {
    const items = Array.isArray(raw?.items) ? raw.items : [];
    if (items.length > def.items.max) throw new Error(`${def.name}: up to ${def.items.max} entries.`);
    data.items = items.map((it, i) => fields(def.items.fields, it, `${def.name}, ${def.items.name} ${i + 1}`));
  }
  return data;
}

// HTML --------------------------------------------------------------------------------------------------------
/** Paragraphs and "- " lists. */
function prose(text) {
  return text.split(/\n\s*\n/).map((part) => {
    const lines = part.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return "";
    if (lines.every((l) => l.startsWith("- "))) return `<ul>${lines.map((l) => `<li>${esc(l.slice(2))}</li>`).join("")}</ul>`;
    return `<p>${lines.map(esc).join("<br>")}</p>`;
  }).join("");
}
const heading = (t, level = 2) => (t ? `<h${level}>${esc(t)}</h${level}>` : "");
const img = (d, c, cls = "") => (d.image ? `<img${cls ? ` class="${cls}"` : ""} src="${esc(c.root + d.image)}" alt="${esc(d.alt)}" loading="lazy">` : "");
const href = (l, c) => esc(/^(https:|\/)/.test(l) ? l : c.root + l);
const button = (d, c, n = "", cls = "") => (d[`button${n}`] && d[`link${n}`] ? `<a class="xb-btn${cls}" href="${href(d[`link${n}`], c)}">${esc(d[`button${n}`])}</a>` : "");
const buttons = (...b) => (b.join("") ? `<p class="xb-btns">${b.join("")}</p>` : "");
const when = (iso) => `${new Date(iso).toLocaleString("en", { dateStyle: "long", timeStyle: "short", hour12: false, timeZone: "UTC" })} UTC`;

// Text and button lie on the image. A video is a link to YouTube; the script of the blocks shows it in the viewer of the site.
// Nothing is loaded from YouTube before somebody clicks.
function slide(item, c) {
  const cover = coverName(item.video);
  const s = !item.image && cover && c.has?.(cover) ? { ...item, image: cover } : item;
  const text = `${heading(s.title, 3)}${prose(s.text)}${buttons(button(s, c))}`;
  const kind = `${s.image ? " xb-pic" : ""}${s.focus !== "center" ? ` xb-${s.focus}` : ""}`;
  const play = s.video ? `<a class="xb-play" href="${esc(s.video)}" data-video="${esc(s.video.slice(-11))}"><span class="xb-disc"></span><span class="xb-note">Plays from YouTube, which then receives your IP address</span></a>` : "";
  return `<div class="xb-slide${kind}">${img(s, c)}${play}${text ? `<div class="xb-body">${text}</div>` : ""}</div>`;
}

const HTML = {
  hero: (d, c) => `<div class="xb-body">${heading(d.title, c.h1 ? 1 : 2)}${prose(d.text)}${buttons(button(d, c), button(d, c, 2, " xb-plain"))}</div>${img(d, c)}`,
  text: (d, c) => `<div class="xb-body">${heading(d.title)}${prose(d.text)}</div>${img(d, c)}`,
  slider: (d, c) => `${heading(d.title)}<div class="xb-slides"><div class="xb-track" tabindex="0" role="group" aria-label="${esc(d.title || "Slides")}">${d.items.map((s) => slide(s, c)).join("")}</div></div>`,
  gallery: (d, c) => `${heading(d.title)}<div class="xb-grid">${d.items.filter((i) => i.image).map((i) => `<figure>${img(i, c)}${i.caption ? `<figcaption>${esc(i.caption)}</figcaption>` : ""}</figure>`).join("")}</div>`,
  faq: (d) => `${heading(d.title)}${d.items.filter((i) => i.title).map((i) => `<details><summary>${esc(i.title)}</summary><div class="xb-body">${prose(i.text)}</div></details>`).join("")}`,
  pricing: (d, c) => `${heading(d.title)}${prose(d.text)}<div class="xb-cards">${d.items.map((i) => `<div class="xb-card${i.best ? " xb-best" : ""}">${heading(i.title, 3)}${i.price ? `<p class="xb-price"><strong>${esc(i.price)}</strong>${i.per ? ` <span>${esc(i.per)}</span>` : ""}</p>` : ""}${prose(i.text)}${i.features ? `<ul class="xb-ticks">${i.features.split("\n").map((l) => l.replace(/^- /, "").trim()).filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}${buttons(button(i, c, "", i.best ? "" : " xb-plain"))}</div>`).join("")}</div>`,
  team: (d, c) => `${heading(d.title)}<div class="xb-cards">${d.items.filter((i) => i.title || i.image).map((i) => `<div class="xb-card xb-person">${img(i, c, "xb-face") || `<span class="xb-face" aria-hidden="true">${esc(i.title.split(" ").map((w) => [...w][0]).slice(0, 2).join("").toUpperCase())}</span>`}${heading(i.title, 3)}${i.role ? `<p class="xb-role">${esc(i.role)}</p>` : ""}${prose(i.text)}${buttons(button(i, c, "", " xb-plain"))}</div>`).join("")}</div>`,
  countdown: (d, c) => `${heading(d.title)}${prose(d.text)}${d.date ? `<div class="xb-time" role="timer" data-until="${d.date}"></div><p class="xb-date"><time datetime="${d.date}">${esc(when(d.date))}</time></p>` : ""}${d.after ? `<p class="xb-after" hidden>${esc(d.after)}</p>` : ""}${buttons(button(d, c))}`,
  xrp: (d) => `${heading(d.title)}${prose(d.text)}<div class="xb-rate" data-price><div><span>1 XRP</span><strong data-p="rlusd">–</strong><span>RLUSD <em data-p="change" hidden></em></span></div>${d.show === "price" ? "" : `<div><span>RLUSD on XRPL</span><strong data-p="supply">–</strong><span>issued</span></div>`}</div><p class="xb-date"><span data-p="age"></span> <a href="https://xrpl.army/market">Market on xrpl.army</a></p>`
};
const variant = (type, d) => ({ hero: d.align === "center" ? " xb-center" : "", text: d.side === "left" ? " xb-left" : "" })[type] || "";

// Nothing in the data can end the comment it is stored in.
const pack = (data) => JSON.stringify(data).replace(/[<>&-]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
const check = (html) => sha256(html).slice(0, 12);

/** A block as it is written into the page. `c`: { h1, root, has }; has(path) says if a file is in the draft. */
export function renderBlock(type, data, c = {}) {
  const html = `<section class="xb xb-${type}${variant(type, data)}">${HTML[type](data, { h1: false, root: "", ...c })}</section>`;
  return `<!-- block:${type} ${check(html)} ${pack(data)} -->\n${html}\n<!-- /block -->`;
}

// Pages -------------------------------------------------------------------------------------------------------
const BLOCK = /<!-- block:([a-z]+) ([0-9a-f]{12}) (\{[^\n]*?\}) -->\n([\s\S]*?)\n<!-- \/block -->/g;

function bodyRange(html) {
  const open = /<body\b[^>]*>/i.exec(html) || /<\/head\s*>/i.exec(html) || /<\/title\s*>/i.exec(html) || /<!doctype[^>]*>/i.exec(html);
  const start = open ? open.index + open[0].length : 0;
  const end = html.toLowerCase().lastIndexOf("</body");
  return [start, end >= start ? end : html.length];
}

const SLOT = /<!--xt-block:(\d+)-->/g;

/** The body of a page with a numbered place for every block, and the blocks. Everything else is the page's own content. */
export function readPage(html) {
  const [start, end] = bodyRange(html);
  const blocks = [];
  const body = html.slice(start, end).replace(SLOT, "").replace(BLOCK, (all, type, hash, json, inner) => {
    try {
      if (check(inner) === hash) return `<!--xt-block:${blocks.push({ type, data: cleanBlock(type, JSON.parse(json)) }) - 1}-->`;
    } catch {}
    return inner; // changed by hand: own content from now on
  });
  return { body, blocks };
}

export const emptyPage = () => '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title></title>\n</head>\n<body class="xb-page">\n</body>\n</html>\n';

/** A page with this body. Each place <!--xt-block:n--> takes one block; head and file format stay as they are. */
export function writePage(html, { title, body, blocks, file, has }) {
  if (blocks.length > BLOCKS_MAX) throw new Error(`A page can have up to ${BLOCKS_MAX} blocks.`);
  const order = [...body.matchAll(SLOT)].map((m) => Number(m[1]));
  if (order.length !== blocks.length || new Set(order).size !== order.length || order.some((n) => n >= blocks.length)) throw new Error("The page is not complete. Load it again.");
  const root = "../".repeat(file.split("/").length - 1);
  const ownTitle = /<h1[\s>]/i.test(body);
  const first = order.find((n) => blocks[n].type === "hero");
  const content = body.replace(SLOT, (all, n) => renderBlock(blocks[n].type, blocks[n].data, { root, has, h1: Number(n) === first && !ownTitle })).trim();
  const [start, end] = bodyRange(html);
  let before = html.slice(0, start);
  const name = `<title>${esc(title ?? "")}</title>`;
  if (title !== undefined) before = /<title[^>]*>[\s\S]*?<\/title\s*>/i.test(before) ? before.replace(/<title[^>]*>[\s\S]*?<\/title\s*>/i, () => name) : insert(before, name);
  if (!before.includes(`${root}blocks.css"`)) before = insert(before, `<link rel="stylesheet" href="${root}blocks.css">`);
  if (!before.includes(`${root}blocks.js"`)) before = insert(before, `<script src="${root}blocks.js" defer></script>`);
  if (!/<body\b/i.test(before)) before = `${before.trimEnd()}\n<body>`; // short pages leave it out
  return `${before.trimEnd()}\n${content}\n${html.slice(end)}`;
}
function insert(head, tag) {
  const i = head.search(/<\/head\s*>/i);
  if (i >= 0) return `${head.slice(0, i)}${tag}\n${head.slice(i)}`;
  const b = head.search(/<body\b/i);
  return b >= 0 ? `${head.slice(0, b)}${tag}\n${head.slice(b)}` : `${head}\n${tag}`;
}

/** Styles and script of the blocks. They are copied into the draft, so a published version always has the matching ones. */
export const blockFiles = () => new Map(["blocks.css", "blocks.js"].map((n) => [n, fs.readFileSync(new URL(`./blocks/${n}`, import.meta.url))]));

/** Hints before publishing: example texts that are still there, images that are missing. */
export function blockWarnings(html, has) {
  const out = new Set();
  for (const { type, data } of readPage(html).blocks) {
    const { name } = BLOCKS[type];
    for (const d of [data, ...(data.items || [])]) {
      if (Object.values(d).some((v) => typeof v === "string" && /^Example\b/.test(v))) out.add(`${name}: there is still an example text.`);
      if (d.image && !has(d.image)) out.add(`${name}: the image ${d.image} is missing.`);
    }
    if (type === "countdown" && !data.date) out.add(`${name}: there is no date yet.`);
    if (type === "slider" && data.items.some((i) => i.video && !i.image && !has(coverName(i.video)))) out.add(`${name}: a video has no image as its cover.`);
    if (type === "gallery" && !data.items.some((i) => i.image)) out.add(`${name}: there are no images yet.`);
  }
  return [...out];
}

/** index.html for the first page, otherwise a name from the title that is still free. */
export function fileName(title, taken) {
  if (!taken.has("index.html")) return "index.html";
  const base = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "page";
  let name = `${base}.html`;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}.html`;
  return name;
}
