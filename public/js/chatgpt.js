// Connect a ChatGPT plan for Codex in the settings. The tokens stay on the server; this page only opens the sign-in.
import { csrfToken } from "./api.js";

const box = document.getElementById("chatgpt");
const status = box.querySelector("[data-chatgpt-status]");
const paste = box.querySelector("[data-chatgpt-paste]");
const address = document.getElementById("chatgpt-address");

const say = (text, cls = "") => {
  status.textContent = text;
  status.className = `status ${cls}`;
};

async function call(path, body = {}) {
  const res = await fetch(`/admin/chatgpt/${path}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": csrfToken() },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (!json.ok) throw new Error(json.error || `The server answered with status ${res.status}.`);
  return json;
}

async function start(other) {
  // A tab opened after waiting for the server would be blocked as a pop-up, so it is opened first.
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  const tab = local ? null : window.open("", "_blank");
  try {
    const { url, auto } = await call("start", { other });
    if (auto) return void location.assign(url); // comes back to this page by itself
    if (tab) {
      tab.opener = null;
      tab.location = url;
    } else window.open(url, "_blank", "noopener");
    paste.open = true;
    address.focus();
    say("Sign in on the new page and allow the access. Then copy the address of the last page and paste it below.");
  } catch (err) {
    tab?.close();
    throw err;
  }
}

const ACTIONS = {
  start: () => start(false),
  other: () => start(true),
  finish: async () => {
    say("Connecting…");
    const { first } = await call("finish", { address: address.value });
    location.assign(`/admin/settings/agent?connected=${first ? "first" : "1"}#codex`);
  },
  test: async () => {
    say("Testing…");
    const { models } = await call("test");
    say(`OK: the login works. Models you can use: ${models}.`, "ok");
  },
  disconnect: async () => {
    if (!confirm("Disconnect ChatGPT? Codex can't be used until you connect it again.")) return;
    const { confirmed } = await call("disconnect");
    if (!confirmed) alert("Disconnected here. OpenAI did not confirm it: please also remove this app in the ChatGPT settings.");
    location.assign("/admin/settings/agent?connected=no#codex");
  }
};

box.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-chatgpt]");
  if (!btn) return;
  btn.disabled = true;
  try {
    await ACTIONS[btn.dataset.chatgpt]();
  } catch (err) {
    say(err.message, "bad");
  } finally {
    btn.disabled = false;
  }
});
// Enter in the address field connects; it does not save the settings form around it.
address?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  box.querySelector("[data-chatgpt=finish]").click();
});
