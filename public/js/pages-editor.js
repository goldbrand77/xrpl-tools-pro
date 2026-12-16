// Page editor (Admin -> Pages): forms for the ready-made blocks and for own content. Every change is saved into the draft and shown in the preview.
import { csrfToken, el } from "./api.js";
import { describe, sectionForm, split, twin } from "./page-content.js";

const $ = (id) => document.getElementById(`p-${id}`);
const { blocks: KINDS, max: MAX } = JSON.parse($("data").textContent);
let state = { pages: [], images: [] };
let page = null; // { file, title, sha, parts: [{ id, type, data } | { id, html, box } | { fixed }] }
let opened = new Set(); // ids of blocks whose form is open
let ids = 0;
let history = []; // earlier { title, parts } of this page, for Undo
let before = ""; // the state Undo goes back to
let timer = 0;
let saving = Promise.resolve();
let dirty = false;

const copy = (v) => JSON.parse(JSON.stringify(v));
const snapshot = () => JSON.stringify({ title: page.title, parts: page.parts });

function fail(err) {
  $("error").textContent = err ? err.message || String(err) : "";
  $("error").hidden = !err;
  if (err) $("error").scrollIntoView({ block: "nearest" });
}
function tell(text, cls = "") {
  $("status").textContent = text;
  $("status").className = `status ${cls}`;
}

async function call(path, body) {
  const opts = { headers: { Accept: "application/json" }, credentials: "same-origin" };
  if (body !== undefined) Object.assign(opts, { method: "POST", body: JSON.stringify(body), headers: { ...opts.headers, "Content-Type": "application/json", "X-CSRF-Token": csrfToken() } });
  const res = await fetch(`/admin/pages${path}`, opts);
  const json = await res.json().catch(() => ({}));
  if (!json.ok) throw new Error(json.error || (res.status === 413 ? "This page is too large." : `The server answered with status ${res.status}.`));
  return json;
}

// Saving ----------------------------------------------------------------------------------------------------
function changed({ step = false } = {}) {
  const now = snapshot();
  if (now === before) return;
  // Typing in one field is one step for Undo.
  if (step || !dirty) {
    history.push(before);
    if (history.length > 50) history.shift();
  }
  before = now;
  dirty = true;
  $("undo").disabled = false;
  tell("Saving…");
  clearTimeout(timer);
  timer = setTimeout(save, step ? 0 : 700);
}

function save() {
  clearTimeout(timer);
  if (!dirty) return saving;
  saving = saving.then(async () => {
    if (!dirty || !page) return;
    dirty = false;
    const mine = page;
    const blocks = [];
    const body = mine.parts.map((p) => p.fixed ?? p.html ?? `<!--xt-block:${blocks.push({ type: p.type, data: p.data }) - 1}-->`).join("\n");
    try {
      const r = await call("/save", { file: mine.file, title: mine.title, sha: mine.sha, body, blocks });
      mine.sha = r.sha;
      if (mine !== page) return;
      fail(null);
      state.images = r.images;
      if (!dirty) tell(`Saved in the draft${r.note ? `. ${r.note}` : ""}`, "ok");
      const entry = state.pages.find((x) => x.file === mine.file);
      if (entry && entry.title !== mine.title) { entry.title = mine.title; showPages(); }
      preview();
    } catch (err) {
      if (mine !== page) return;
      dirty = true; // the next change tries again
      tell(`Not saved: ${err.message}`, "bad");
    }
  });
  return saving;
}

$("undo").addEventListener("click", () => {
  const last = history.pop();
  if (!last) return;
  const old = JSON.parse(last);
  page.title = old.title;
  page.parts = old.parts;
  before = snapshot();
  dirty = true;
  $("title").value = page.title;
  $("undo").disabled = !history.length;
  showBlocks();
  tell("Saving…");
  save();
});

// Fields ----------------------------------------------------------------------------------------------------
let fieldId = 0;
function field(f, data, after) {
  const id = `f${++fieldId}`;
  const set = (v, step) => { data[f.key] = v; changed({ step }); after?.(); };
  const help = f.help ? el("div", { class: "help", text: f.help }) : null;
  const wrap = (...c) => el("div", { class: `field${f.type === "area" ? " wide" : ""}` }, ...c, help);
  if (f.type === "yes") {
    const box = el("input", { type: "checkbox", id, checked: data[f.key] === true });
    box.addEventListener("change", () => set(box.checked, true));
    return wrap(el("label", { class: "check", for: id }, box, ` ${f.label}`));
  }
  const label = el("label", { for: id, text: f.label });
  if (f.type === "choice") {
    const s = el("select", { id }, ...Object.entries(f.options).map(([v, text]) => el("option", { value: v, text })));
    s.value = data[f.key] || Object.keys(f.options)[0];
    s.addEventListener("change", () => set(s.value, true));
    return wrap(label, s);
  }
  if (f.type === "image") return wrap(label, imagePicker(id, data[f.key] || "", (v) => set(v, true)));
  if (f.type === "link") return wrap(label, ...linkPicker(id, data[f.key] || "", set));
  if (f.type === "date") {
    const i = el("input", { type: "datetime-local", id });
    if (data[f.key]) { const d = new Date(data[f.key]); i.value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
    i.addEventListener("change", () => set(i.value ? new Date(i.value).toISOString() : "", true));
    return wrap(label, i);
  }
  if (f.type === "video") {
    const i = el("input", { type: "url", id, maxlength: 290, placeholder: f.hint });
    i.value = data[f.key] || "";
    i.addEventListener("change", () => set(i.value.trim(), true));
    return wrap(label, i);
  }
  const input = f.type === "area" ? el("textarea", { id, rows: f.max > 1000 ? 5 : 3, maxlength: f.max }) : el("input", { type: "text", id, maxlength: f.max, placeholder: f.hint });
  input.value = data[f.key] || "";
  input.addEventListener("input", () => set(input.value));
  input.addEventListener("change", () => save());
  return wrap(label, input);
}

const safeName = (n) => n.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "");
function imagePicker(id, now, set, must = false) {
  const s = el("select", { id });
  const fill = (v) => {
    const list = [...new Set([...state.images, ...(v ? [v] : [])])];
    s.replaceChildren(...(must && v ? [] : [el("option", { value: "", text: "No image" })]), ...list.map((p) => el("option", { value: p, text: p.startsWith("data:") ? "Image inside the page" : p })));
    s.value = v;
  };
  fill(now);
  s.addEventListener("focus", () => fill(s.value));
  s.addEventListener("change", () => { if (s.value || !must) set(s.value); });
  const pick = el("input", { type: "file", class: "b-hidden-input", id: `${id}u`, accept: ".png,.jpg,.jpeg,.webp,.gif,.avif,.svg", "aria-label": "Upload an image" });
  pick.addEventListener("change", async () => {
    const file = pick.files[0];
    pick.value = "";
    if (!file) return;
    fail(null);
    try {
      const name = safeName(file.name).toLowerCase();
      if (file.size > 8 * 1024 * 1024) throw new Error(`${file.name} is larger than 8 MB.`);
      if (state.images.includes(name) && !confirm(`${name} exists in the draft. Replace it?`)) return;
      const res = await fetch(`/admin/builder/upload?path=${encodeURIComponent(name)}`, { method: "POST", headers: { Accept: "application/json", "X-CSRF-Token": csrfToken(), "Content-Type": "application/octet-stream" }, body: file });
      const json = await res.json().catch(() => ({}));
      if (!json.ok) throw new Error(json.error || "The upload failed.");
      if (!state.images.includes(name)) state.images.push(name);
      fill(name);
      set(name);
      preview();
    } catch (err) { fail(err); }
  });
  return el("div", { class: "pg-image" }, s, el("label", { class: "btn small", for: `${id}u`, text: "Upload" }), pick);
}

const SITE = [["/", "Home"], ["/account", "My Account"], ["/help", "Help"], ["/support", "Support"]];
function linkPicker(id, now, set) {
  const s = el("select", { id }, el("option", { value: "", text: "Nothing" }), ...state.pages.map((p) => el("option", { value: p.file, text: `Your page: ${p.title}` })), ...SITE.map(([v, text]) => el("option", { value: v, text })), el("option", { value: "link", text: "Other website…" }));
  const known = [...s.options].some((o) => o.value === now);
  const url = el("input", { type: "url", placeholder: "https://…", value: known ? "" : now, "aria-label": "Address", maxlength: 290 });
  s.value = known ? now : "link";
  url.hidden = known;
  s.addEventListener("change", () => {
    url.hidden = s.value !== "link";
    if (s.value !== "link") set(s.value, true);
    else url.focus();
  });
  url.addEventListener("change", () => set(url.value.trim(), true));
  return [s, url];
}

// Blocks ----------------------------------------------------------------------------------------------------
const small = (text, name, onClick, disabled) => {
  const b = el("button", { type: "button", class: "btn small", text, "aria-label": name, title: name, disabled });
  b.addEventListener("click", onClick);
  return b;
};
const move = (list, from, to) => list.splice(to, 0, ...list.splice(from, 1));

/** Fields of a block or entry. Description, button target and so on appear when they make sense. */
function form(list, data, after) {
  const shown = list.map((f) => [f, field(f, data, () => { update(); after?.(); })]);
  const update = () => { for (const [f, node] of shown) node.hidden = Boolean(f.with) && !data[f.with]; };
  update();
  return el("div", { class: "pg-form" }, ...shown.map(([, node]) => node));
}

function entries(part, kind) {
  const list = part.data.items;
  const box = el("div", { class: "pg-items" });
  const draw = (open = -1) => {
    box.replaceChildren(
      ...list.map((item, i) => {
        const name = el("span", { text: "" });
        const label = () => { name.textContent = `${kind.name} ${i + 1}${item.title || item.caption || item.image ? `: ${item.title || item.caption || item.image}` : ""}`; };
        label();
        const body = el("details", { open: open === i }, el("summary", {}, name), form(kind.fields, item, label));
        const again = (to) => { draw(to); changed({ step: true }); };
        return el("div", { class: "pg-item" }, body, el("span", { class: "pg-tools" },
          small("↑", `Move up: ${kind.name} ${i + 1}`, () => { move(list, i, i - 1); again(); }, i === 0),
          small("↓", `Move down: ${kind.name} ${i + 1}`, () => { move(list, i, i + 1); again(); }, i === list.length - 1),
          small("✕", `Remove: ${kind.name} ${i + 1}`, () => { list.splice(i, 1); again(); })));
      }),
      list.length < kind.max ? small(`+ ${kind.name}`, `Add: ${kind.name}`, () => { list.push({}); draw(list.length - 1); changed({ step: true }); }) : el("p", { class: "muted small", text: `Up to ${kind.max} entries.` })
    );
  };
  draw(list.length === 1 ? 0 : -1);
  return box;
}

// A block may stand anywhere. A section of own content stays in the element it came from, because its styles may need that.
// So if one of two neighbours is a block, the block moves around the other one.
const visible = () => page.parts.filter((p) => p.fixed === undefined);
const canSwap = (a, b) => Boolean(a && b && (a.type || b.type || a.box === b.box));
function swap(first, second) {
  const [mover, other, offset] = first.type || !second.type ? [first, second, 1] : [second, first, 0];
  page.parts.splice(page.parts.indexOf(mover), 1);
  page.parts.splice(page.parts.indexOf(other) + offset, 0, mover);
}
const blockCount = () => page.parts.filter((p) => p.type).length;

const ownTools = {
  small,
  image: (id, now, set) => imagePicker(id, now, set, true),
  link: (id, now, set) => linkPicker(id, now, (v) => { const problem = set(v); fail(problem ? new Error(problem) : null); })
};

function showBlocks() {
  const list = visible();
  $("list").replaceChildren(...list.map((part, i) => {
    const again = () => { showBlocks(); changed({ step: true }); };
    const kind = part.type && KINDS[part.type];
    const own = kind ? null : describe(part.html);
    const name = kind ? kind.name : own.name;
    const title = el("span", { class: "muted small" });
    const label = () => { title.textContent = !kind ? describe(part.html).text : part.data.title || (part.data.items ? `${part.data.items.length} × ${kind.items.name}` : ""); };
    label();
    const body = el("details", { open: opened.has(part.id) }, el("summary", {}, el("strong", { text: name }), title));
    const fill = () => {
      if (body.open && body.children.length === 1) {
        if (kind) body.append(form(kind.fields, part.data, label), ...(kind.items ? [entries(part, kind.items)] : []));
        else body.append(sectionForm(part.html, page.file, ownTools, (html, step) => { part.html = html; label(); changed({ step }); }));
      }
      if (body.open) opened.add(part.id); else opened.delete(part.id);
    };
    body.addEventListener("toggle", fill);
    fill();
    const copied = () => (kind ? { id: ++ids, type: part.type, data: copy(part.data) } : { id: ++ids, html: twin(part.html), box: part.box });
    return el("li", { class: `card pg-block${kind ? "" : " pg-own"}`, "data-kind": part.type || "own" }, body, el("span", { class: "pg-tools" },
      small("↑", `Move up: ${name}`, () => { swap(list[i - 1], part); again(); }, !canSwap(list[i - 1], part)),
      small("↓", `Move down: ${name}`, () => { swap(part, list[i + 1]); again(); }, !canSwap(part, list[i + 1])),
      small("Copy", `Copy: ${name}`, () => { page.parts.splice(page.parts.indexOf(part) + 1, 0, copied()); again(); }, Boolean(kind) && blockCount() >= MAX),
      small("✕", `Remove: ${name}`, () => { page.parts.splice(page.parts.indexOf(part), 1); again(); })));
  }));
}

const ICONS = {
  hero: "M3 6h12M3 10h8M3 15h5M17 5h4v12h-4z", text: "M3 6h18M3 10h18M3 14h18M3 18h11", slider: "M6 5h12v14H6zM3 9v6M21 9v6", gallery: "M3 4h8v7H3zM13 4h8v7h-8zM3 13h8v7H3zM13 13h8v7h-8z",
  faq: "M3 5h18v5H3zM3 14h18v5H3zM16 7l1.5 1.5L19 7", xrp: "M3 17l6-6 4 4 8-9M15 6h6v6", pricing: "M3 5h5v14H3zM9.5 3h5v18h-5zM16 5h5v14h-5z", team: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c0-3 2-5 5-5s5 2 5 5M16 11a2.5 2.5 0 1 0 0-5M16 14c3 0 5 2 5 5", countdown: "M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 9v4l3 2M9 2h6"
};
$("kinds").replaceChildren(...Object.entries(KINDS).map(([type, k]) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[type]);
  svg.append(path);
  const b = el("button", { type: "button", class: "pg-kind", "data-add": type }, svg, el("span", {}, el("strong", { text: k.name }), el("span", { class: "muted small", text: k.about })));
  b.addEventListener("click", () => {
    if (blockCount() >= MAX) return fail(new Error(`A page can have up to ${MAX} blocks.`));
    const part = { id: ++ids, type, data: copy(k.sample) };
    if (type === "countdown") { const d = new Date(Date.now() + 14 * 86400000); d.setMinutes(0, 0, 0); part.data.date = d.toISOString(); }
    page.parts.push(part);
    opened = new Set([part.id]);
    showBlocks();
    changed({ step: true });
    $("list").lastElementChild.scrollIntoView({ block: "start", behavior: "smooth" });
    return undefined;
  });
  return b;
}));

// Pages -----------------------------------------------------------------------------------------------------
function preview() {
  $("frame").src = $("frame").dataset.preview + page.file;
}
function showPages() {
  $("page").replaceChildren(...state.pages.map((p) => el("option", { value: p.file, text: p.file === "index.html" ? `${p.title} (start page)` : p.title })));
  if (page) $("page").value = page.file;
}
function newForm(on) {
  $("new-form").hidden = !on;
  $("new-cancel").hidden = !state.pages.length;
  $("pick").hidden = on || !state.pages.length;
  $("head").hidden = on || !page;
  if (on) $("new-title").focus({ preventScroll: true });
}

async function load(file) {
  try {
    const s = await call(`/state?page=${encodeURIComponent(file || "")}`);
    state = s;
    page = s.page && { ...s.page, title: s.page.title || s.page.file, parts: split(s.page.body).map((p) => (p.fixed !== undefined ? p : { id: ++ids, ...(p.block !== undefined ? s.page.blocks[p.block] : p) })) };
    history = [];
    dirty = false;
    $("undo").disabled = true;
    for (const id of ["view", "add"]) $(id).hidden = !page;
    newForm(!page);
    showPages();
    if (!page) return $("list").replaceChildren();
    before = snapshot();
    window.history.replaceState(null, "", `?page=${encodeURIComponent(page.file)}`);
    $("title").value = page.title;
    tell("");
    showBlocks();
    return preview();
  } catch (err) {
    return fail(err);
  }
}

$("title").addEventListener("input", () => { page.title = $("title").value; changed(); });
async function openPage(file) {
  await save();
  if (dirty) { $("page").value = page.file; return; } // not saved: stay here, the reason is shown
  opened.clear();
  fail(null);
  $("frame").parentElement.scrollTop = 0;
  await load(file);
}
$("page").addEventListener("change", () => openPage($("page").value));
// A link in the preview leads to another page: the editor goes there too.
$("frame").addEventListener("xt-page", (e) => {
  const file = [e.detail || "index.html", `${e.detail}.html`, `${e.detail.replace(/\/$/, "")}/index.html`].find((f) => state.pages.some((p) => p.file === f));
  if (!file) return;
  e.preventDefault();
  if (file !== page?.file) openPage(file);
});
$("new").addEventListener("click", () => newForm(true));
$("new-cancel").addEventListener("click", () => newForm(false));
$("new-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  fail(null);
  try {
    await save();
    const r = await call("/new", { title: $("new-title").value });
    $("new-title").value = "";
    opened.clear();
    await load(r.file);
    $("list").querySelector("details")?.setAttribute("open", "");
  } catch (err) { fail(err); }
});
$("publish").addEventListener("click", async (e) => {
  if (!dirty) return;
  e.preventDefault();
  await save();
  if (!dirty) location.assign($("publish").href);
});
window.addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });

load(new URLSearchParams(location.search).get("page"));
