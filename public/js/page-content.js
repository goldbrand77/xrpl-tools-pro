// Own content of a page (from the agent or uploaded) for the page editor: cut into sections, and a form for each section.
// The content is untrusted: it lives in documents made by DOMParser, where nothing loads or runs, and only its texts and
// addresses get into this page. Whatever has no field in the form stays in the file as it is.
import { el } from "./api.js";

const parse = (html) => new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html").body;
const clean = (t) => t.replace(/\s+/g, " ");
const SLOT = /^xt-block:(\d+)$/;

// Sections --------------------------------------------------------------------------------------------------
const ALONE = new Set(["SECTION", "ARTICLE", "HEADER", "FOOTER", "NAV", "ASIDE", "FORM"]);
const QUIET = new Set(["SCRIPT", "STYLE", "LINK", "META", "TEMPLATE", "NOSCRIPT"]);

function holdsBlock(node) {
  const walk = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_COMMENT);
  while (walk.nextNode()) if (SLOT.test(walk.currentNode.data)) return true;
  return false;
}
/** An element that only holds the sections together: its sections get their own cards. */
function isFrame(node) {
  if (node.tagName === "MAIN" || holdsBlock(node)) return true;
  if (node.tagName !== "DIV") return false;
  return [...node.querySelectorAll("section, main, header, footer")].some((n) => !n.closest("article")) || [...node.children].filter((n) => /^H[12]$/.test(n.tagName)).length > 1;
}

/**
 * Parts of a page in their order: { block: n }, { html, box } for a section, { fixed } for tags, scripts and styles that
 * belong to the page but are not shown. `box` is the element the section sits in; it carries its styles.
 */
export function split(body) {
  const out = [];
  let boxes = 0;
  const walk = (parent, box) => {
    let open = null; // a heading and what follows it are one section
    const add = (node, fresh) => {
      const holder = node.ownerDocument.createElement("div");
      holder.append(node.cloneNode(true));
      if (fresh || !open) out.push(open = { html: "", box });
      open.html += holder.innerHTML;
    };
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.COMMENT_NODE) {
        const n = SLOT.exec(node.data);
        if (n) { out.push({ block: Number(n[1]) }); open = null; }
        else if (node.data.trim() !== "part") out.push({ fixed: `<!--${node.data}-->` });
      } else if (node.nodeType === Node.TEXT_NODE) {
        if (node.data.trim()) add(node);
        else if (open) open.html += node.data;
      } else if (node.nodeType !== Node.ELEMENT_NODE) continue;
      else if (QUIET.has(node.tagName)) { out.push({ fixed: node.outerHTML }); open = null; }
      else if (isFrame(node)) {
        const tag = node.cloneNode(false).outerHTML;
        const end = `</${node.localName}>`;
        out.push({ fixed: tag.slice(0, -end.length) });
        walk(node, ++boxes);
        out.push({ fixed: end });
        open = null;
      } else if (ALONE.has(node.tagName)) { add(node, true); open = null; }
      else add(node, /^H[12]$/.test(node.tagName));
    }
  };
  walk(parse(body), 0);
  for (const p of out) if (p.html) p.html = p.html.trim();
  return out;
}

/** Name of a section for its card. */
export function describe(html) {
  const b = parse(html);
  for (const n of b.querySelectorAll("script, style, svg, template")) n.remove();
  const head = b.querySelector("h1, h2, h3, h4, summary");
  const tag = b.children.length === 1 ? b.firstElementChild.tagName : "";
  const text = clean((head?.textContent.trim() ? head : b).textContent).trim();
  return { name: { HEADER: "Page header", FOOTER: "Page footer", NAV: "Links", FORM: "Form" }[tag] || "Section", text: text.slice(0, 90) || (b.querySelector("img") ? "Image" : "No text") };
}

const withoutIds = (node) => {
  node.removeAttribute?.("id");
  for (const n of node.querySelectorAll?.("[id]") || []) n.removeAttribute("id");
  return node;
};
/** The same section once more. An id may exist only once on a page. */
export const twin = (html) => withoutIds(parse(html)).innerHTML;

// Text with simple marks --------------------------------------------------------------------------------------
const MARKS = { STRONG: "**", B: "**", EM: "*", I: "*" };
const guard = (t) => t.replace(/[\\*[\]]/g, "\\$&");

function toText(node) {
  return [...node.childNodes].map((n) => {
    if (n.nodeType === Node.TEXT_NODE) return guard(clean(n.data));
    if (n.nodeType !== Node.ELEMENT_NODE) throw new Error("no text");
    if (n.tagName === "BR") return "\n";
    if (MARKS[n.tagName]) return MARKS[n.tagName] + toText(n) + MARKS[n.tagName];
    if (n.tagName === "A" && n.hasAttribute("href") && !/[()\s]/.test(n.getAttribute("href"))) return `[${toText(n)}](${n.getAttribute("href")})`;
    throw new Error("no text");
  }).join("").replace(/ *\n */g, "\n").trim();
}

const ADDRESS = /^(https?:\/\/[^\s"'<>\\]{3,280}|mailto:[^\s"'<>\\]{3,200}|tel:[+\d-]{3,30}|\/(?!\/)[^\s"'<>\\]{0,280}|#[\w-]{1,80}|(\.\.\/)*[A-Za-z0-9_-][A-Za-z0-9._/-]{0,190}\.html(#[\w-]{1,80})?)$/;

/** Fills `target` from text. `old` is the element as it was: known links and marks keep their classes and other attributes. */
function fromText(text, target, old) {
  const doc = target.ownerDocument;
  const links = [...old.querySelectorAll("a[href]")];
  const pool = { "**": [...old.querySelectorAll("strong, b")], "*": [...old.querySelectorAll("em, i")] };
  const shell = (n, tag) => (n ? n.cloneNode(false) : doc.createElement(tag));
  const known = (href) => links.some((a) => a.getAttribute("href") === href);
  const link = (href) => {
    const i = links.findIndex((a) => a.getAttribute("href") === href);
    const a = shell(links.splice(Math.max(i, 0), 1)[0], "a");
    a.setAttribute("href", href);
    return a;
  };
  const fill = (into, s) => {
    let plain = "";
    const flush = () => { if (plain) into.append(doc.createTextNode(plain)); plain = ""; };
    for (let i = 0; i < s.length;) {
      const rest = s.slice(i);
      let m;
      if ((m = /^\\([\\*[\]])/.exec(rest))) plain += m[1];
      else if (rest[0] === "\n") { m = ["\n"]; flush(); into.append(doc.createElement("br")); }
      else if ((m = /^\[((?:\\.|[^\\\]])+)\]\(([^()\s]+)\)/.exec(rest)) && (ADDRESS.test(m[2]) || known(m[2]))) { flush(); const a = link(m[2]); fill(a, m[1]); into.append(a); }
      else if ((m = /^(\*\*)((?:\\.|[^\\])+?)\*\*(?!\*)/.exec(rest)) || (m = /^(\*)((?:\\.|[^\\*])+?)\*/.exec(rest))) { flush(); const n = shell(pool[m[1]].shift(), m[1] === "**" ? "strong" : "em"); into.append(n); fill(n, m[2]); }
      else { m = [rest[0]]; plain += rest[0]; }
      i += m[0].length;
    }
    flush();
  };
  target.replaceChildren();
  fill(target, text);
}

const same = (a, b) => {
  const norm = (n) => clean(n.innerHTML).replace(/ ?<br> ?/g, "<br>").trim();
  return norm(a) === norm(b);
};
/** The text of an element for one field, or null if the field could not bring everything back. */
function asText(node) {
  try {
    const text = toText(node);
    const probe = node.cloneNode(false);
    fromText(text, probe, node);
    return same(probe, node) ? text : null;
  } catch { return null; }
}

// Form ------------------------------------------------------------------------------------------------------
const SKIP = new Set(["SCRIPT", "STYLE", "svg", "TEMPLATE", "NOSCRIPT", "IFRAME", "CANVAS", "SELECT", "TEXTAREA", "INPUT", "VIDEO", "AUDIO", "OBJECT", "math"]);
const LABELS = { P: "Text", LI: "Entry", SUMMARY: "Title", BUTTON: "Button", FIGCAPTION: "Caption", BLOCKQUOTE: "Quote", LABEL: "Label", DT: "Term", TH: "Cell", TD: "Cell", A: "Button or link" };
const REPEAT = new Set(["LI", "DETAILS", "DIV", "ARTICLE", "SECTION", "FIGURE", "A", "TR"]);
const REMOVABLE = /^(H[1-6]|P|IMG|A|FIGURE|BLOCKQUOTE|SPAN|BUTTON)$/;
const label = (n) => (/^H[1-6]$/.test(n.tagName) ? "Heading" : LABELS[n.tagName] || "Text");
const hasText = (n) => [...n.childNodes].some((c) => c.nodeType === Node.TEXT_NODE && c.data.trim());
let count = 0;

/**
 * The form of one section. `page` is the file it belongs to. tools: { image, link, small } from the page editor.
 * onChange(html, step) gets the section after every change.
 */
export function sectionForm(html, page, { image, link, small }, onChange) {
  const body = parse(html);
  const box = el("div", { class: "pg-own-form" });
  const openItems = new WeakSet();
  const done = (step) => onChange(body.innerHTML, step);
  const again = () => { draw(); done(true); };
  const root = "../".repeat(page.split("/").length - 1);
  const base = `http://page.invalid/${page}`;
  // Addresses in the forms start at the top folder; in the file they start at the page.
  const toRoot = (v) => {
    if (!v || /^([a-z][a-z0-9+.-]*:|\/|#)/i.test(v) || !URL.canParse(v, base)) return v || "";
    const u = new URL(v, base);
    return decodeURI(u.pathname).slice(1) + u.hash;
  };
  const toPage = (v) => (/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(v) ? v : root + v);

  const remove = (node, name) => (REMOVABLE.test(node.tagName) ? small("✕", `Remove: ${name}`, () => { node.remove(); again(); }) : null);
  const row = (name, control, node, cls = "") => {
    const id = `o${++count}`;
    const input = control(id);
    return el("div", { class: `field ${cls}` }, el("div", { class: "pg-label" }, el("label", { for: id, text: name }), node ? remove(node, name) : null), ...[].concat(input));
  };
  const typed = (id, value, long, set) => {
    const i = long ? el("textarea", { id, rows: Math.min(8, Math.max(2, Math.ceil(value.length / 70))) }) : el("input", { type: "text", id });
    i.value = value;
    i.addEventListener("input", () => { set(i.value); done(false); });
    return i;
  };

  function texts(node) {
    const text = asText(node);
    if (text !== null) {
      const old = node.cloneNode(true);
      const long = text.length > 60 || text.includes("\n") || /^(P|LI|BLOCKQUOTE|TD|DD)$/.test(node.tagName);
      return [row(label(node), (id) => typed(id, text, long, (v) => fromText(long ? v.trim() : clean(v).trim(), node, old)), node, "wide")];
    }
    // Something in between has no mark of its own (an icon, a styled word): one field for each piece of text.
    return [...node.childNodes].flatMap((c) => {
      if (c.nodeType === Node.TEXT_NODE && c.data.trim()) {
        const [, a, t, z] = /^(\s*)([\s\S]*?)(\s*)$/.exec(c.data);
        return [row(label(node), (id) => typed(id, clean(t), t.length > 60, (v) => { c.data = a + v + z; }), null, "wide")];
      }
      return c.nodeType === Node.ELEMENT_NODE ? fields(c) : [];
    });
  }

  function fields(node) {
    if (SKIP.has(node.tagName)) return [];
    if (node.tagName === "IMG") {
      const src = node.getAttribute("src") || "";
      return [
        row("Image", (id) => image(id, toRoot(src), (v) => {
          node.setAttribute("src", toPage(v));
          for (const a of ["srcset", "sizes", "height"]) node.removeAttribute(a);
          if (node.parentElement?.tagName === "PICTURE") for (const s of node.parentElement.querySelectorAll("source")) s.remove();
          done(true);
        }), node),
        row("Image description", (id) => typed(id, node.getAttribute("alt") || "", false, (v) => node.setAttribute("alt", v)))
      ];
    }
    const inner = hasText(node) ? texts(node) : children(node);
    if (node.tagName !== "A" || !node.hasAttribute("href")) return inner;
    return [...inner, row("Leads to", (id) => link(id, toRoot(node.getAttribute("href")), (v) => {
      if (!v) return "Choose a page or enter an address.";
      const to = toPage(v);
      if (!ADDRESS.test(to)) return "Enter an address that starts with https://.";
      node.setAttribute("href", to);
      done(true);
      return "";
    }))];
  }

  function children(node) {
    const kids = [...node.children].filter((n) => !SKIP.has(n.tagName));
    const tally = {};
    for (const k of kids) tally[k.tagName] = (tally[k.tagName] || 0) + 1;
    const repeats = (k) => REPEAT.has(k.tagName) && (tally[k.tagName] > 1 || k.tagName === "LI" || k.tagName === "DETAILS");
    return kids.flatMap((k) => (repeats(k) ? [item(k, kids.filter((x) => x.tagName === k.tagName))] : fields(k)));
  }

  // One of several: a card, a question, a list entry.
  function item(node, list) {
    const i = list.indexOf(node);
    const d = describe(node.outerHTML);
    const name = d.text === "No text" ? `Entry ${i + 1}` : d.text;
    const body = el("details", { class: "pg-sub", open: openItems.has(node) }, el("summary", { text: name }));
    const fill = () => {
      if (!body.open) return openItems.delete(node);
      openItems.add(node);
      if (body.children.length === 1) {
        const form = fields(node);
        body.append(el("div", { class: "pg-form" }, ...(form.length ? form : [el("p", { class: "muted small", text: "Nothing to fill in here." })])));
      }
      return undefined;
    };
    body.addEventListener("toggle", fill);
    fill();
    return el("div", { class: "pg-item wide" }, body, el("span", { class: "pg-tools" },
      small("↑", `Move up: ${name}`, () => { list[i - 1].before(node); again(); }, i === 0),
      small("↓", `Move down: ${name}`, () => { list[i + 1].after(node); again(); }, i === list.length - 1),
      small("Copy", `Copy: ${name}`, () => { const c = withoutIds(node.cloneNode(true)); node.after("\n", c); openItems.add(c); again(); }),
      small("✕", `Remove: ${name}`, () => { node.remove(); again(); })));
  }

  function draw() {
    const form = hasText(body) ? texts(body) : children(body);
    box.replaceChildren(
      el("p", { class: "muted small", text: form.length ? "**bold**, *italic* and [text](address) work in the text fields." : "There is no text or image to change here. Use the Builder for this section." }),
      el("div", { class: "pg-form" }, ...form)
    );
  }
  draw();
  return box;
}
