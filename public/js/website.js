// Website Builder (Admin -> Website): design preview, logo upload, menu editor.
import { csrfToken, el } from "./api.js";

const $ = (id) => document.getElementById(`s-${id}`);
const data = JSON.parse($("data").textContent);
let menu = data.menu.map((e) => ({ ...e }));

function tell(ok, text) {
  $("ok").hidden = !ok;
  $("error").hidden = ok || !text;
  $(ok ? "ok" : "error").textContent = text;
  if (text) $(ok ? "ok" : "error").scrollIntoView({ block: "nearest" });
}

async function post(path, body, raw) {
  const res = await fetch(`/admin/website${path}`, {
    method: "POST",
    headers: { Accept: "application/json", "X-CSRF-Token": csrfToken(), "Content-Type": raw ? "application/octet-stream" : "application/json" },
    body: raw ? body : JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (!json.ok) throw new Error(json.error || `The server answered with status ${res.status}.`);
  return json;
}

// After saving, the page loads again so the whole site shows the result.
async function saveAndReload(path, body, raw, text) {
  try {
    await post(path, body, raw);
    sessionStorage.setItem("site-saved", text);
    location.reload();
  } catch (err) {
    tell(false, err.message);
  }
}
const saved = sessionStorage.getItem("site-saved");
if (saved) {
  sessionStorage.removeItem("site-saved");
  tell(true, saved);
}

// Design ----------------------------------------------------------------------------------------------------
const form = $("design");
const COLOR_IDS = ["bg", "panel", "text", "accent"];
const template = () => form.elements.template.value;
const design = () => ({ template: template(), colors: Object.fromEntries(COLOR_IDS.map((c) => [c, form.elements[c].value])), font: form.elements.font.value, corners: form.elements.corners.value });

function templateColors() {
  for (const c of COLOR_IDS) form.elements[c].value = data.templates[template()][c];
}

let asked = 0;
async function preview() {
  const mine = ++asked;
  try {
    const { vars } = await post("/preview", design());
    if (mine !== asked) return;
    for (const [k, v] of Object.entries(vars)) $("sample").style.setProperty(k, v);
    tell(false, "");
  } catch (err) {
    if (mine === asked) tell(false, err.message);
  }
}
form.addEventListener("input", (e) => {
  if (e.target.name === "template") {
    templateColors();
    form.elements.font.value = "";
    form.elements.corners.value = "";
  }
  preview();
});
$("reset").addEventListener("click", () => { templateColors(); preview(); });
form.addEventListener("submit", (e) => { e.preventDefault(); saveAndReload("/design", design(), false, "Design saved."); });
preview();

// Logo ------------------------------------------------------------------------------------------------------
$("logo-file").addEventListener("change", () => { if ($("logo-file").files[0]) saveAndReload("/logo", $("logo-file").files[0], true, "Logo saved."); });
$("logo-remove")?.addEventListener("click", () => saveAndReload("/logo/remove", {}, false, "The standard logo is back."));

// Menu ------------------------------------------------------------------------------------------------------
const choices = [...data.own.map((p) => ({ ...p, label: `Your page: ${p.label}` })), ...data.core];

function renderMenu() {
  $("menu").replaceChildren(
    ...menu.map((entry, i) => {
      const label = el("input", { type: "text", value: entry.label, maxlength: "24", "aria-label": "Name" });
      label.addEventListener("input", () => (entry.label = label.value));
      const known = choices.some((c) => c.href === entry.href);
      const select = el("select", { "aria-label": "Leads to" }, ...choices.map((c) => el("option", { value: c.href, text: c.label })), el("option", { value: "link", text: "Other website…" }));
      select.value = known ? entry.href : "link";
      const url = el("input", { type: "url", placeholder: "https://…", value: known ? "" : entry.href, "aria-label": "Address" });
      url.hidden = known;
      url.addEventListener("input", () => (entry.href = url.value.trim()));
      select.addEventListener("change", () => {
        url.hidden = select.value !== "link";
        entry.href = select.value === "link" ? url.value.trim() : select.value;
      });
      const move = (to, text, name) => {
        const b = el("button", { type: "button", class: "btn small", text, "aria-label": `${name}: ${entry.label || "entry"}`, disabled: to < 0 || to >= menu.length });
        b.addEventListener("click", () => { [menu[i], menu[to]] = [menu[to], menu[i]]; renderMenu(); });
        return b;
      };
      const remove = el("button", { type: "button", class: "btn small", text: "Remove" });
      remove.addEventListener("click", () => { menu.splice(i, 1); renderMenu(); });
      return el("li", {}, label, select, url, el("span", { class: "row" }, move(i - 1, "↑", "Move up"), move(i + 1, "↓", "Move down"), remove));
    })
  );
  $("add").disabled = menu.length >= data.max;
}
// The menu editor is there only with the Website Builder module.
if ($("menu")) {
$("add").addEventListener("click", () => {
  const free = choices.find((c) => !menu.some((m) => m.href === c.href));
  menu.push(free ? { label: free.label.replace(/^Your page: /, "").slice(0, 24), href: free.href } : { label: "", href: "" });
  renderMenu();
});
$("menu-save").addEventListener("click", () => saveAndReload("/menu", { menu }, false, "Menu saved."));
renderMenu();
}
