// The Builder (Admin -> Builder). Everything from the agent and the draft is shown as plain text.
import { csrfToken, el } from "./api.js";

const $ = (id) => document.getElementById(`b-${id}`);
const ready = document.getElementById("builder").dataset.ready === "1";
let state = null;
let following = null;
let shownDigest = "";

function fail(err) {
  $("error").textContent = err ? err.message || String(err) : "";
  $("error").hidden = !err;
  if (err) $("error").scrollIntoView({ block: "nearest" });
}

async function call(path, body, raw) {
  const opts = { headers: { Accept: "application/json" }, credentials: "same-origin" };
  if (body !== undefined) {
    opts.method = "POST";
    opts.headers["X-CSRF-Token"] = csrfToken();
    opts.headers["Content-Type"] = raw ? "application/octet-stream" : "application/json";
    opts.body = raw ? body : JSON.stringify(body);
  }
  const res = await fetch(`/admin/builder${path}`, opts);
  const json = await res.json().catch(() => ({}));
  if (!json.ok) throw new Error(json.error || `The server answered with status ${res.status}.`);
  return json;
}

const when = (iso) => (iso ? new Date(iso).toLocaleString() : "");
const kb = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const button = (text, onClick, cls = "btn small") => {
  const b = el("button", { type: "button", class: cls, text });
  b.addEventListener("click", () => act(onClick, b));
  return b;
};

async function act(fn, b) {
  fail(null);
  if (b) b.disabled = true;
  try {
    await fn();
  } catch (err) {
    fail(err);
  } finally {
    if (b) b.disabled = false;
    await refresh();
  }
}

// What the agent does ---------------------------------------------------------------------------------------
const TOOL = { Read: "Reads", Write: "Writes", Edit: "Changes", Glob: "Looks for files", Grep: "Searches" };
const END = {
  success: "Done.", stopped: "Stopped.", timeout: "Stopped: the time limit was reached.", interrupted: "The agent service was restarted during this task.",
  key_refused: "Anthropic does not accept the API key. Check it in the settings.", usage_limit: "Stopped: the usage limit of your ChatGPT plan, or the one you set for this app, is reached.", output_limit: "Stopped: too much output.", failed: "The task failed."
};
const endText = (r, agent) => `${agent === "codex" && r.state === "key_refused" ? "OpenAI does not accept the ChatGPT login. Connect it again in the settings." : END[r.state] || "Ended."}${r.message ? ` ${r.message}` : ""}`;
const NAME = { claude: "Claude Code", codex: "Codex" };
let shownAgent = "claude";

function line(cls, text) {
  const log = $("log");
  log.hidden = false;
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.append(el("div", { class: cls, text }));
  if (atEnd) log.scrollTop = log.scrollHeight;
}

function show(e) {
  if (e.type === "started") {
    shownAgent = e.agent || "claude";
    line("b-ask", e.prompt || "");
  }
  else if (e.type === "text") line("b-text", e.text);
  else if (e.type === "tool") line("b-tool", `${TOOL[e.tool] || e.tool} ${e.target}`);
  else if (e.type === "tool_error") line("b-tool bad", e.text.replace(/<\/?tool_use_error>/g, ""));
  else if (e.type === "result" && e.cost_usd !== null) line("b-tool", `Cost: $${e.cost_usd.toFixed(2)}`);
  else if (e.type === "done") {
    line(e.state === "success" ? "b-end ok" : "b-end bad", endText(e, shownAgent));
    if (e.state === "usage_limit") $("log").lastChild.append(" ", el("a", { href: "https://chatgpt.com/settings/usage", target: "_blank", rel: "noopener", text: "Manage usage" }));
  }
}

function follow(id) {
  if (following === id) return;
  following = id;
  $("log").replaceChildren();
  const es = new EventSource(`/admin/builder/runs/${id}/stream`);
  const end = () => {
    es.close();
    following = null;
    refresh();
  };
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    show(e);
    if (e.type === "done") end();
  };
  es.addEventListener("lost", end);
}

// State -----------------------------------------------------------------------------------------------------
function pages() {
  return state.files.filter((f) => f.change !== "removed" && /\.html$/i.test(f.path)).map((f) => f.path).sort((a, b) => (b === "index.html") - (a === "index.html") || a.localeCompare(b));
}

function renderPreview() {
  const list = pages();
  const select = $("page");
  const keep = list.includes(select.value) ? select.value : list[0];
  select.replaceChildren(...list.map((p) => el("option", { value: p, text: p })));
  if (keep) select.value = keep;
  $("empty").hidden = list.length > 0;
  $("preview").hidden = list.length === 0;
  if (keep && shownDigest !== state.digest && !state.running) loadPreview();
}

function loadPreview() {
  if (!$("page").value) return;
  shownDigest = state.digest;
  if ($("edit")) $("edit").href = `/admin/pages?page=${encodeURIComponent($("page").value)}`;
  $("frame").src = $("frame").dataset.preview + $("page").value;
}

async function showDiff(path) {
  const { rows } = await call(`/diff?path=${encodeURIComponent(path)}`);
  const box = $("diff");
  box.replaceChildren(el("div", { class: "b-diff-name", text: path }));
  if (!rows) box.append(el("div", { text: "Too many changes to show." }));
  else if (!rows.some((r) => r.t !== " " && r.t !== "…")) box.append(el("div", { text: "No changes." }));
  else for (const r of rows) box.append(el("div", { class: r.t === "+" ? "add" : r.t === "-" ? "del" : r.t === "…" ? "gap" : "", text: r.t === "…" ? "…" : `${r.t} ${r.s}` }));
  box.hidden = false;
}

const MARK = { added: ["new", "badge ok"], changed: ["changed", "badge warn"], removed: ["removed", "badge bad"] };

const CODE = /\.(css|m?js|json)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|ico)$/i;
const KIND = {
  page: (f) => /\.html$/i.test(f.path), image: (f) => IMAGE.test(f.path), code: (f) => CODE.test(f.path),
  other: (f) => !/\.html$/i.test(f.path) && !IMAGE.test(f.path) && !CODE.test(f.path), changed: (f) => Boolean(f.change), unused: (f) => unused.files.includes(f.path)
};
const chosen = new Set(); // ticked files
let unused = { digest: "", files: [] };
const present = () => state.files.filter((f) => f.change !== "removed");
const shown = () => {
  const find = $("find").value.trim().toLowerCase();
  return state.files.filter((f) => f.path.toLowerCase().includes(find) && (KIND[$("kind").value] || (() => true))(f));
};

function renderFiles() {
  const idle = !state.running;
  for (const p of chosen) if (!present().some((f) => f.path === p)) chosen.delete(p);
  const list = shown();
  $("tools").hidden = !state.files.length;
  $("files").replaceChildren(
    ...list.map((f) => {
      const mark = MARK[f.change] ? el("span", { class: MARK[f.change][1], text: MARK[f.change][0] }) : null;
      const box = el("input", { type: "checkbox", checked: chosen.has(f.path), disabled: !idle || f.change === "removed", "aria-label": `Select ${f.path}` });
      box.addEventListener("change", () => { if (box.checked) chosen.add(f.path); else chosen.delete(f.path); renderChosen(); });
      return el("li", {}, el("label", { class: "b-file" }, box, el("span", { class: "mono", text: f.path })), mark, el("span", { class: "muted small", text: kb(f.size) }), el("span", { class: "b-space" }),
        f.text && f.change ? button("Show changes", () => showDiff(f.path)) : null);
    }),
    ...(list.length || !state.files.length ? [] : [el("li", { class: "muted", text: "No files match." })]),
    ...state.skipped.map((s) => el("li", {}, el("span", { class: "mono muted", text: s.path }), el("span", { class: "muted small", text: `not published: ${s.reason}` })))
  );
  const n = state.files.filter((f) => f.change).length;
  const all = present();
  $("changes").textContent = !state.files.length ? "No files yet." : `${all.length} file${all.length === 1 ? "" : "s"}, ${kb(all.reduce((sum, f) => sum + f.size, 0))} · ${n ? `${n} changed compared with the online version` : "same as the online version"}`;
  $("undo").hidden = !(state.undo && idle);
  $("discard").hidden = !(state.dirty && state.version && idle);
  $("clean").hidden = !(all.length && idle);
  renderChosen();
}
function renderChosen() {
  const can = shown().filter((f) => f.change !== "removed");
  const ticked = can.filter((f) => chosen.has(f.path)).length;
  $("all").disabled = !can.length || Boolean(state.running);
  $("all").checked = can.length > 0 && ticked === can.length;
  $("all").indeterminate = ticked > 0 && ticked < can.length;
  $("all-text").textContent = can.length === present().length ? "Select all" : `Select these ${can.length}`;
  $("remove").disabled = !chosen.size || Boolean(state.running);
  $("remove").textContent = chosen.size ? `Remove ${chosen.size} file${chosen.size === 1 ? "" : "s"}` : "Remove";
}

// New pages the admin can put into the menu while publishing. What was typed or unticked stays until the draft changes.
let menuFor = "";
function renderMenu(menu) {
  $("menu").hidden = !menu?.pages.length;
  if (!menu?.pages.length) return $("menu-list").replaceChildren();
  if (menuFor === state.digest && $("menu-list").children.length) return undefined;
  menuFor = state.digest;
  let free = menu.free;
  $("menu-list").replaceChildren(...menu.pages.map((p) => {
    const on = p.added && free > 0;
    if (on) free--;
    const box = el("input", { type: "checkbox", checked: on, "aria-label": `Add ${p.href} to the menu` });
    const name = el("input", { type: "text", value: p.label, maxlength: "24", "aria-label": `Menu name of ${p.href}` });
    const li = el("li", { "data-href": p.href }, box, name, el("span", { class: "muted small mono", text: p.href }));
    box.addEventListener("change", limit);
    return li;
  }));
  $("menu-list").dataset.free = menu.free;
  return limit();
}
function limit() {
  const boxes = [...$("menu-list").querySelectorAll("input[type=checkbox]")];
  const left = Number($("menu-list").dataset.free) - boxes.filter((b) => b.checked).length;
  for (const b of boxes) b.disabled = !b.checked && left <= 0;
  $("menu-hint").textContent = left > 0 ? "Change the order later under Website → Design and menu." : "The menu is full. Remove entries under Website → Design and menu to make room.";
}
const menuEntries = () => [...$("menu-list").children].filter((li) => li.querySelector("input[type=checkbox]").checked).map((li) => ({ href: li.dataset.href, label: li.querySelector("input[type=text]").value }));

async function renderReview() {
  let menu = null;
  const items = [];
  let can = false;
  if (state.running) items.push(el("li", { class: "muted", text: "The agent is working. You can publish when it is done." }));
  else if (!state.dirty) items.push(el("li", { class: "muted", text: "Nothing to publish: the draft is the same as the online version." }));
  else {
    const r = await call("/review");
    can = r.errors.length === 0 && r.digest === state.digest;
    menu = r.menu;
    for (const e of r.errors) items.push(el("li", { class: "bad", text: `${e.path ? `${e.path}: ` : ""}${e.message}` }));
    for (const w of r.warnings) items.push(el("li", { class: "warn", text: `${w.path ? `${w.path}: ` : ""}${w.message}` }));
    if (!items.length) items.push(el("li", { class: "ok", text: "All checks passed. Look at the preview, then publish." }));
  }
  $("review").replaceChildren(...items);
  $("publish").disabled = !can;
  renderMenu(menu);
}

function renderHistory() {
  $("go").classList.toggle("primary", state.dirty && !state.running);
  const online = $("online");
  online.className = state.version ? "badge ok" : "badge";
  online.textContent = state.version ? `version ${state.version} online` : "nothing online";
  $("versions").replaceChildren(
    ...(state.versions.length ? [] : [el("li", { class: "muted", text: "Nothing published yet." })]),
    ...state.versions.map((v) => {
      const li = el("li", {}, el("strong", { text: `Version ${v.version}` }), el("span", { class: "muted small", text: `${when(v.at)} · ${v.files} files${v.note ? ` · ${v.note}` : ""}` }), el("span", { class: "b-space" }));
      if (v.version === state.version) {
        li.append(
          el("a", { class: "btn small", href: "/p/", target: "_blank", rel: "noopener", text: "Open" }),
          button("Take offline", async () => { if (confirm("Take your pages offline? You can put them back online at any time.")) await call("/offline", {}); })
        );
      } else {
        li.append(button("Put online", async () => { if (confirm(`Put version ${v.version} online? It replaces what visitors see now. Your draft stays as it is.`)) await call("/restore", { version: v.version }); }));
      }
      return li;
    })
  );
  $("runs").replaceChildren(
    ...(state.runs.length ? [] : [el("li", { class: "muted", text: "No tasks yet." })]),
    ...state.runs.map((r) =>
      el("li", {}, el("span", { class: "b-clip", text: r.prompt || "…" }), el("span", { class: "muted small", text: `${when(r.at)} · ${NAME[r.agent] || r.agent}${r.cost_usd === null ? "" : ` · $${r.cost_usd.toFixed(2)}`} · ${r.state === "running" ? "running" : endText({ state: r.state }, r.agent)}` }), el("span", { class: "b-space" }),
        r.state === "running" ? null : button("Show", async () => follow(r.id))))
  );
}

async function refresh() {
  try {
    state = await call("/state");
  } catch (err) {
    return fail(err);
  }
  $("run").disabled = !ready || Boolean(state.running);
  $("stop").hidden = !state.running;
  if (state.running) follow(state.running);
  renderFiles();
  renderHistory();
  renderPreview();
  await renderReview().catch(fail);
}

// Actions ---------------------------------------------------------------------------------------------------
$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  act(async () => {
    await call("/run", { prompt: $("prompt").value, agent: $("agent").value });
    $("prompt").value = "";
  });
});
$("agent")?.addEventListener("change", () => {
  for (const s of document.querySelectorAll("[data-agent]")) s.hidden = s.dataset.agent !== $("agent").value;
});
$("stop").addEventListener("click", () => act(() => call("/stop", { id: state.running })));
$("page").addEventListener("change", loadPreview);
// A link in the preview leads to another page: the page list follows.
$("frame").addEventListener("xt-page", (e) => {
  const file = [e.detail || "index.html", `${e.detail}.html`, `${e.detail.replace(/\/$/, "")}/index.html`].find((f) => [...$("page").options].some((o) => o.value === f));
  if (!file) return;
  e.preventDefault();
  $("page").value = file;
  loadPreview();
});
$("reload").addEventListener("click", loadPreview);
$("find").addEventListener("input", renderFiles);
$("kind").addEventListener("change", () => act(async () => {
  if ($("kind").value !== "unused" || unused.digest === state.digest) return;
  unused = { digest: state.digest, files: [] };
  unused.files = (await call("/unused")).files;
}));
$("all").addEventListener("change", () => {
  for (const f of shown()) if (f.change !== "removed") { if ($("all").checked) chosen.add(f.path); else chosen.delete(f.path); }
  renderFiles();
});
$("remove").addEventListener("click", () => act(async () => {
  const list = [...chosen];
  const names = list.slice(0, 8).join("\n") + (list.length > 8 ? `\n… and ${list.length - 8} more` : "");
  if (!confirm(`Remove from the draft?\n\n${names}\n\nThe online version does not change until you publish.`)) return;
  await call("/remove", { paths: list });
  chosen.clear();
}));
$("clean").addEventListener("click", () => act(async () => {
  const n = present().length;
  if (!confirm(`Start over with an empty draft? This removes all ${n} files from the draft. ${state.version ? "Visitors still see the online version." : "Nothing is online, so there is no other copy."} "Undo the last step" brings the files back until you change something else.`)) return;
  await call("/remove", { paths: present().map((f) => f.path) });
}));
$("undo").addEventListener("click", () => act(async () => { if (confirm("Put the draft back to how it was before the last task or removal?")) await call("/undo", {}); }));
$("discard").addEventListener("click", () => act(async () => { if (confirm("Discard all changes? The draft goes back to the online version.")) await call("/discard", {}); }));
$("upload").addEventListener("change", () =>
  act(async () => {
    const files = [...$("upload").files];
    $("upload").value = "";
    for (const f of files) {
      const name = f.name.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "");
      if (f.size > 8 * 1024 * 1024) throw new Error(`${f.name} is larger than 8 MB.`);
      if (state.files.some((x) => x.path === name && x.change !== "removed") && !confirm(`${name} exists in the draft. Replace it?`)) continue;
      await call(`/upload?path=${encodeURIComponent(name)}`, f, true);
    }
  })
);
$("publish").addEventListener("click", () =>
  act(async () => {
    if (!confirm("Publish the draft? Visitors see it right away.")) return;
    const r = await call("/publish", { digest: state.digest, note: $("note").value, menu: $("menu").hidden ? [] : menuEntries() });
    $("note").value = "";
    $("published").className = "status ok";
    $("published").replaceChildren(`Version ${r.version} is online. `, el("a", { href: "/p/", target: "_blank", rel: "noopener", text: "Open" }));
  })
);

await refresh();
if (location.hash === "#b-publish-card") $("publish-card").scrollIntoView(); // the lists above have their size only now
