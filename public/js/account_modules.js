// My Account: tabs that installed modules bring. A tab is loaded when it is opened for the first time. If that fails, only
// this tab says so. The module's part: its page without layout, public/tab.js with open(root) and, if it wants, public/tab.css.
import { el } from "./api.js";

const message = (status) => (status === 401 ? "Your login has ended. Connect again." : status === 404 ? "This is not available any more." : "This could not be loaded. The rest of your account works.");

function stylesheet(href) {
  return new Promise((done) => {
    const link = el("link", { rel: "stylesheet", href });
    link.addEventListener("load", done);
    link.addEventListener("error", done); // without its styles the tab still works
    document.head.append(link);
  });
}

async function load(panel) {
  if (panel.dataset.state) return;
  panel.dataset.state = "loading";
  const { base, css, js } = panel.dataset;
  panel.replaceChildren(el("p", { class: "status", role: "status", text: "Loading…" }));
  let status = 0;
  try {
    const res = await fetch(`${base}/`, { headers: { Accept: "application/json, text/html", "X-Account-Tab": "1" }, cache: "no-store" });
    status = res.status;
    if (!res.ok || res.redirected || !/text\/html/.test(res.headers.get("content-type") || "")) throw new Error(`answer ${status}`);
    const again = panel.dataset.tries ? `&t=${panel.dataset.tries}` : ""; // browsers remember a script that failed to load
    const [html, script] = await Promise.all([res.text(), import(js + again), css && !document.querySelector(`link[href="${css}"]`) ? stylesheet(css) : null]);
    const part = document.createElement("template");
    part.innerHTML = html;
    panel.replaceChildren(part.content);
    await script.open(panel);
    panel.dataset.state = "ready";
  } catch (err) {
    console.warn(`[${base}]`, err);
    panel.dataset.state = "";
    panel.dataset.tries = Number(panel.dataset.tries || 0) + 1;
    const retry = el("button", { class: "btn small", type: "button", text: "Try again" });
    retry.addEventListener("click", () => load(panel));
    panel.replaceChildren(el("div", { class: "notice bad", role: "alert", text: message(status) }), retry);
  }
}

for (const panel of document.querySelectorAll("[data-module-tab]")) {
  panel.addEventListener("tab:open", () => load(panel));
  if (!panel.hidden) load(panel);
}
