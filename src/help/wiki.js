// Help wiki (R-7xx): Markdown pages from help/*.md, rendered on the server.
// Raw HTML in the Markdown is escaped (html: false) and javascript:/data: links are refused by
// markdown-it's link check, so a page can never carry scripts. Pages explain how to use the
// program; admin-only pages are hidden from everyone else.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const HELP_DIR = path.join(ROOT, "help");
const FILE_RE = /^(\d{2})-([a-z0-9-]+)\.md$/;

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-")
    .slice(0, 60) || "section";
}

export function parseFrontMatter(source) {
  const meta = {};
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  if (!m) return { meta, body: source };
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  return { meta, body: source.slice(m[0].length) };
}

function createRenderer() {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
  // Headings get stable ids, so the "On this page" list and search results can link to them.
  md.core.ruler.push("heading_ids", (state) => {
    const used = new Map();
    const toc = [];
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.type !== "heading_open" || (t.tag !== "h2" && t.tag !== "h3")) continue;
      const text = tokens[i + 1]?.content || "";
      let id = slugify(text);
      const n = used.get(id) || 0;
      used.set(id, n + 1);
      if (n) id = `${id}-${n + 1}`;
      t.attrSet("id", id);
      if (t.tag === "h2") toc.push({ id, text });
    }
    state.env.toc = toc;
  });
  // External links open in a new tab without handing over the opener.
  const defaultLinkOpen = md.renderer.rules.link_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = tokens[idx].attrGet("href") || "";
    if (/^https?:\/\//i.test(href)) {
      tokens[idx].attrSet("target", "_blank");
      tokens[idx].attrSet("rel", "noopener noreferrer");
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };
  // Block quotes are shown as call-out boxes.
  md.renderer.rules.blockquote_open = () => '<div class="callout">\n';
  md.renderer.rules.blockquote_close = () => "</div>\n";
  return md;
}

const md = createRenderer();

/** Render trusted-layout Markdown (raw HTML off) to HTML. Returns { html, toc }. */
export function renderMarkdown(source) {
  const env = {};
  const html = md.render(source, env);
  return { html, toc: env.toc || [] };
}

// Plain text of a Markdown page, for search.
export function plainText(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```\w*/g, " "))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-+]|\d+\.)\s+/gm, "")
    .replace(/[#>*_`|]+/g, " ")
    .replace(/^\s*[-:| ]+\s*$/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sections(markdown) {
  // Split into the intro and one part per "## " heading, for search hits that point at a section.
  const out = [];
  let current = { heading: "", id: "", lines: [] };
  const used = new Map();
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^```/.test(line)) inFence = !inFence;
    const h = !inFence && /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      out.push(current);
      let id = slugify(h[1]);
      const n = used.get(id) || 0;
      used.set(id, n + 1);
      if (n) id = `${id}-${n + 1}`;
      current = { heading: h[1], id, lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  out.push(current);
  return out
    .map((s) => ({ heading: s.heading, id: s.id, text: plainText(s.lines.join("\n")) }))
    .filter((s) => s.heading || s.text);
}

export function loadPages(dir = HELP_DIR) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => FILE_RE.test(f)).sort();
  } catch {
    return [];
  }
  return files.map((file) => {
    const [, , slug] = FILE_RE.exec(file);
    const source = fs.readFileSync(path.join(dir, file), "utf8");
    const { meta, body } = parseFrontMatter(source);
    const env = {};
    const html = md.render(body, env);
    return {
      slug,
      title: meta.title || slug,
      description: meta.description || "",
      group: meta.group || "Help",
      admin: meta.admin === "true",
      html,
      toc: env.toc || [],
      sections: sections(body)
    };
  });
}

// Pages are read once in production and on every request elsewhere, so edits show up while writing.
let cache = null;
export function helpPages() {
  if (process.env.NODE_ENV === "production") return (cache ??= loadPages());
  return loadPages();
}

export function visiblePages(isAdmin) {
  return helpPages().filter((p) => isAdmin || !p.admin);
}

export function groupPages(pages) {
  const groups = [];
  for (const p of pages) {
    let g = groups.find((x) => x.name === p.group);
    if (!g) groups.push((g = { name: p.group, pages: [] }));
    g.pages.push(p);
  }
  return groups;
}

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// {{app}} is the name set in the admin panel, {{cli}} the server command of this install.
export function fillPlaceholders(text, { appName, cli }, html = true) {
  const v = (s) => (html ? escapeHtml(s) : s);
  return text.replaceAll("{{app}}", v(appName)).replaceAll("{{cli}}", v(cli));
}

// Plain text (page descriptions) as HTML, with the placeholders filled in.
export function fillText(text, values) {
  return fillPlaceholders(escapeHtml(text), values);
}

export function cliName() {
  const cli = process.env.XT_CLI;
  return cli && /^[a-z0-9-]{1,40}$/.test(cli) ? cli : "xrpl-tools";
}
