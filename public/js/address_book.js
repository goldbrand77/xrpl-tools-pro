// My Account → Send: the address book. Saved recipients (name, address, tag, group, note), sorted by name under
// their first letter, with search. A click fills the payment form; the form shows the saved name of the address.
import { api, el, shortAddr } from "./api.js";

const $ = (id) => document.getElementById(id);
let entries = [];
let editing = null; // id of the entry in the form, or null for a new one
let loaded = false;

const tagKey = (t) => (t === null || t === undefined || t === "" ? "" : String(t));
const sortKey = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
const letterOf = (name) => {
  const c = sortKey(name).charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : "#";
};
const byName = (a, b) => sortKey(a.name).localeCompare(sortKey(b.name), "en", { sensitivity: "base" }) || a.id - b.id;

function setStatus(text, kind = "") {
  const node = $("book-status");
  node.textContent = text;
  node.className = `status ${kind}`;
}

/** The saved entry for this address (and tag, when given). */
export function bookEntryFor(address, tag) {
  const a = String(address || "").trim();
  if (!a) return null;
  const same = entries.filter((e) => e.address === a);
  return same.find((e) => tagKey(e.destination_tag) === tagKey(tag)) || same.find((e) => e.destination_tag === null) || null;
}

function showMatch() {
  const e = bookEntryFor($("send-dest").value, $("send-tag").value.trim());
  const node = $("send-dest-name");
  node.textContent = e ? `Saved as ${e.name}` : "";
  node.classList.toggle("hidden", !e);
  $("send-save").classList.toggle("hidden", !!e || !$("send-dest").value.trim());
}

function matches(e, q) {
  if (!q) return true;
  const hay = [e.name, e.address, tagKey(e.destination_tag), e.group || "", e.note || ""].join("\n");
  return sortKey(hay).toLowerCase().includes(sortKey(q).toLowerCase());
}

function row(e) {
  const use = el("button", { type: "button", class: "book-use", title: `Pay ${e.name}` },
    el("strong", { text: e.name }),
    el("span", { class: "mono", text: e.destination_tag === null ? shortAddr(e.address) : `${shortAddr(e.address)} · tag ${e.destination_tag}` }),
    e.group ? el("span", { class: "badge", text: e.group }) : null,
    e.note ? el("span", { class: "book-note", text: e.note }) : null);
  use.addEventListener("click", () => fillPayment(e));
  const edit = el("button", { type: "button", class: "btn small", text: "Edit", "aria-label": `Edit ${e.name}` });
  edit.addEventListener("click", () => openForm(e));
  return el("div", { class: "book-entry" }, use, edit);
}

function render() {
  const q = $("book-search").value.trim();
  const shown = entries.filter((e) => matches(e, q)).sort(byName);
  const out = [];
  let letter = null;
  for (const e of shown) {
    const l = letterOf(e.name);
    if (l !== letter) out.push(el("div", { class: "book-letter", text: (letter = l) }));
    out.push(row(e));
  }
  $("book-list").replaceChildren(...out);
  $("book-empty").classList.toggle("hidden", entries.length > 0);
  $("book-none").classList.toggle("hidden", !entries.length || shown.length > 0);
  $("book-search").classList.toggle("hidden", !entries.length);
  const groups = [...new Set(entries.map((x) => x.group).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  $("book-groups").replaceChildren(...groups.map((g) => el("option", { value: g })));
  showMatch();
}

async function load() {
  const res = await api("/address-book");
  if (!res.ok) return setStatus(res.error || "Could not load the address book.", "bad");
  entries = res.entries;
  loaded = true;
  render();
}

function fillPayment(e) {
  $("send-dest").value = e.address;
  $("send-tag").value = tagKey(e.destination_tag);
  for (const node of document.querySelectorAll("#send-form .err")) node.textContent = "";
  document.dispatchEvent(new Event("book:used"));
  showMatch();
  $("send-amount").focus();
}

function formErrors(errors = {}) {
  for (const node of document.querySelectorAll("#book-form .err")) node.textContent = errors[node.dataset.for] || "";
}

function openForm(e = null, prefill = {}) {
  editing = e?.id ?? null;
  formErrors();
  setStatus("");
  $("book-form-title").textContent = e ? `Edit ${e.name}` : "New recipient";
  $("book-name").value = e?.name ?? prefill.name ?? "";
  $("book-address").value = e?.address ?? prefill.address ?? "";
  $("book-tag").value = tagKey(e ? e.destination_tag : prefill.destination_tag);
  $("book-group").value = e?.group ?? "";
  $("book-note").value = e?.note ?? "";
  $("book-delete").classList.toggle("hidden", !e);
  $("book-browse").classList.add("hidden");
  $("book-add").classList.add("hidden");
  $("book-form").classList.remove("hidden");
  $("book-name").focus();
}

function closeForm() {
  editing = null;
  formErrors();
  $("book-form").classList.add("hidden");
  $("book-browse").classList.remove("hidden");
  $("book-add").classList.remove("hidden");
}

async function save(ev) {
  ev.preventDefault();
  formErrors();
  const body = {
    name: $("book-name").value,
    address: $("book-address").value.trim(),
    destination_tag: $("book-tag").value.trim(),
    group: $("book-group").value,
    note: $("book-note").value
  };
  $("book-save").disabled = true;
  try {
    const res = await api(editing ? `/address-book/${editing}` : "/address-book", { method: "POST", body });
    if (!res.ok) {
      if (res.field) formErrors({ [`book-${res.field}`]: res.error });
      else setStatus(res.error || "Could not save.", "bad");
      return;
    }
    entries = entries.filter((x) => x.id !== res.entry.id).concat(res.entry);
    closeForm();
    render();
    setStatus(`Saved ${res.entry.name}.`, "ok");
  } finally {
    $("book-save").disabled = false;
  }
}

async function remove() {
  const e = entries.find((x) => x.id === editing);
  if (!e || !confirm(`Delete ${e.name} from your address book?`)) return;
  const res = await api(`/address-book/${e.id}/delete`, { method: "POST" });
  if (!res.ok && res.status !== 404) return setStatus(res.error || "Could not delete.", "bad");
  entries = entries.filter((x) => x.id !== e.id);
  closeForm();
  render();
  setStatus(`Deleted ${e.name}.`, "ok");
}

$("book-add").addEventListener("click", () => openForm());
$("book-cancel").addEventListener("click", closeForm);
$("book-delete").addEventListener("click", remove);
$("book-form").addEventListener("submit", save);
$("book-search").addEventListener("input", render);
$("send-dest").addEventListener("input", showMatch);
$("send-tag").addEventListener("input", showMatch);
$("send-save").addEventListener("click", () => openForm(null, { address: $("send-dest").value.trim(), destination_tag: $("send-tag").value.trim() }));
$("send-save").classList.add("hidden");

// Load when the Send tab is first opened (Swap is the default tab).
const panel = $("panel-send");
if (!panel.hidden) load();
else panel.addEventListener("tab:open", () => { if (!loaded) load(); });
