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
    waiting = true;
    say("Sign in on the new tab and allow the access. Then copy the address of its last page (it starts with http://127.0.0.1) and paste it below.");
  } catch (err) {
    tab?.close();
    throw err;
  }
}

// Back from the sign-in tab: the field is ready for the paste.
let waiting = false;
window.addEventListener("focus", () => {
  if (!waiting || !address) return;
  address.focus();
  say("Now paste the address of the last page (Ctrl+V or ⌘+V, or the Paste button).");
});

const looksLikeAnswer = (v) => /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback\?/.test(v.trim()) && /[?&]state=/.test(v);

async function connect() {
  say("Connecting…");
  const { first } = await call("finish", { address: address.value });
  waiting = false;
  location.assign(`/admin/settings/agent?connected=${first ? "first" : "1"}#codex`);
}

const ACTIONS = {
  start: () => start(false),
  other: () => start(true),
  finish: connect,
  clip: async () => {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      address.focus();
      throw new Error("The browser did not allow reading the clipboard. Click into the field and press Ctrl+V or ⌘+V.");
    }
    address.value = text.trim();
    if (!looksLikeAnswer(address.value)) throw new Error("The clipboard does not hold the address of the last page. It starts with http://127.0.0.1 and contains code= and state=.");
    await connect();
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
// A pasted address connects by itself.
address?.addEventListener("paste", () => {
  setTimeout(() => {
    if (!looksLikeAnswer(address.value)) return;
    box.querySelector("[data-chatgpt=finish]").click();
  });
});
// Enter in the address field connects; it does not save the settings form around it.
address?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  box.querySelector("[data-chatgpt=finish]").click();
});
