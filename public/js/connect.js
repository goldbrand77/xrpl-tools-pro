// Connect modal: Xaman, WalletConnect, passkey login, create passkey wallet, join with X or Google.
import { api, apiOk, sleep, el, loadWebAuthnBrowser, passkeyErrorMessage, showPasskeyStoreHint } from "./api.js";

const $ = (sel) => document.querySelector(sel);
const modal = $("#connect-modal");
const choices = $("#connect-choices");
const flow = $("#connect-flow");
const qrImg = $("#connect-qr");
const links = $("#connect-links");
const statusEl = $("#connect-status");
let flowToken = 0; // increments to cancel polling loops

function setStatus(text, kind = "") {
  statusEl.textContent = text || "";
  statusEl.className = `status ${kind}`;
}

function nextUrl() {
  const n = new URLSearchParams(location.search).get("next") || "";
  return n.startsWith("/") && !n.startsWith("//") ? n : "";
}

function finishLogin() {
  setStatus("Connected. Loading…", "ok");
  const target = nextUrl();
  if (target) location.assign(target);
  else location.reload();
}

function showChoices() {
  flowToken += 1;
  flow.classList.add("hidden");
  choices.classList.remove("hidden");
  qrImg.classList.add("hidden");
  qrImg.removeAttribute("src");
  links.replaceChildren();
  setStatus("");
}

function showFlow() {
  choices.classList.add("hidden");
  flow.classList.remove("hidden");
}

async function openModal() {
  modal.classList.remove("hidden");
  showChoices();
  try {
    const cfg = await api("/connect/config");
    const show = (id, on) => choices.querySelector(`[data-provider="${id}"]`)?.classList.toggle("hidden", !on);
    show("xaman", !!cfg.xaman?.enabled);
    show("walletconnect", !!cfg.walletconnect?.enabled);
    show("passkey", !!cfg.webauthn?.ready);
    show("create", !!cfg.webauthn?.ready && !!cfg.webauthn?.wallet_enabled);
    show("social-x", !!cfg.social?.x);
    show("social-google", !!cfg.social?.google);
    const any = cfg.xaman?.enabled || cfg.walletconnect?.enabled || cfg.webauthn?.ready;
    $("#connect-none").classList.toggle("hidden", !!any);
    if (cfg.webauthn?.ready) showPasskeyStoreHint($("#connect-passkey-hint"));
    socialNote();
  } catch {
    $("#connect-none").classList.remove("hidden");
  }
}

/** Back from X or Google (Sprint 15): an error, or "this account belongs to wallet r…: log in with its passkey". */
function socialNote() {
  const q = new URLSearchParams(location.search);
  const note = $("#connect-social-note");
  if (!note) return;
  const who = q.get("provider") === "google" ? "Google" : "X";
  let text = "";
  if (q.get("social_error")) text = q.get("social_error").slice(0, 200);
  else if (q.get("social") === "linked") {
    const w = String(q.get("wallet") || "");
    const short = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(w) ? `${w.slice(0, 6)}…${w.slice(-4)}` : "a wallet";
    text = `Your ${who} account ${String(q.get("name") || "").slice(0, 60)} already belongs to wallet ${short}. Log in with that wallet's passkey on the device where you created it. On another device, use the wallet's seed.`;
    choices.querySelector('[data-provider="passkey"]')?.classList.add("highlight");
  }
  note.textContent = text;
  note.className = `notice ${q.get("social_error") ? "bad" : "warn"}${text ? "" : " hidden"}`;
}

async function startSocial(provider) {
  showFlow();
  setStatus(`Opening ${provider === "google" ? "Google" : "X"}…`);
  try {
    const out = await apiOk("/onboarding/social/start", { method: "POST", body: { provider } });
    location.assign(out.url);
  } catch (err) {
    setStatus(err.message || "Could not start.", "bad");
  }
}

function closeModal() {
  flowToken += 1;
  modal.classList.add("hidden");
}

async function poll(url, token, onDone, onExpired = () => setStatus("Request expired. Go back and try again.", "bad")) {
  const started = Date.now();
  while (token === flowToken && Date.now() - started < 10 * 60 * 1000) {
    await sleep(2000);
    if (token !== flowToken) return;
    const res = await api(url);
    if (token !== flowToken) return;
    if (res.connected) return onDone(res);
    if (res.rejected) return setStatus("Request declined in the wallet.", "bad");
    if (res.expired) return onExpired();
    if (res.error && res.status >= 400) return setStatus(res.error, "bad");
    if (res.error === true) return setStatus(res.message || "Wallet error.", "bad");
  }
  if (token === flowToken) setStatus("Timed out. Go back and try again.", "bad");
}

async function startXaman() {
  showFlow();
  const token = ++flowToken;
  setStatus("Creating sign-in request…");
  const res = await api("/connect/xaman", { method: "POST", body: {} });
  if (!res.ok) return setStatus(res.error || "Xaman unavailable.", "bad");
  qrImg.src = res.qr;
  qrImg.classList.remove("hidden");
  if (res.open_url) links.append(el("a", { class: "btn small", href: res.open_url, target: "_blank", rel: "noopener", text: "Open in Xaman" }));
  setStatus("Scan with Xaman and approve the sign-in.");
  await poll(`/connect/xaman/${encodeURIComponent(res.uuid)}`, token, finishLogin, () => {
    qrImg.classList.add("hidden");
    links.replaceChildren();
    setStatus("The Xaman request timed out after 60 seconds. Go back and try again.", "bad");
  });
}

async function startWalletConnect() {
  showFlow();
  const token = ++flowToken;
  setStatus("Creating WalletConnect pairing…");
  const res = await api("/connect/wc", { method: "POST", body: {} });
  if (!res.ok) return setStatus(res.error || "WalletConnect unavailable.", "bad");
  if (res.qr) {
    qrImg.src = res.qr;
    qrImg.classList.remove("hidden");
  }
  const copy = el("button", { class: "btn small", type: "button", text: "Copy link" });
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(res.uri); copy.textContent = "Copied"; } catch { copy.textContent = "Copy failed"; }
  });
  links.append(copy);
  setStatus("Scan with your XRPL wallet and approve the connection.");
  await poll(`/connect/wc/${encodeURIComponent(res.payloadId)}`, token, finishLogin);
}

async function startPasskeyLogin() {
  showFlow();
  flowToken += 1;
  setStatus("Waiting for your passkey…");
  try {
    const { startAuthentication, browserSupportsWebAuthn } = await loadWebAuthnBrowser();
    if (!browserSupportsWebAuthn()) throw Object.assign(new Error("This browser does not support passkeys."), { code: "" });
    const start = await apiOk("/connect/webauthn/start", { method: "POST", body: {} });
    const response = await startAuthentication(start.options);
    await apiOk("/connect/webauthn/finish", { method: "POST", body: { challenge_uid: start.challenge_uid, response } });
    finishLogin();
  } catch (err) {
    setStatus(passkeyErrorMessage(err, "Passkey login failed."), "bad");
  }
}

async function logout() {
  await api("/session/logout", { method: "POST", body: {} });
  location.assign("/");
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-action], [data-provider]");
  if (!t) return;
  const action = t.getAttribute("data-action");
  const provider = t.getAttribute("data-provider");
  if (action === "open-connect") openModal();
  else if (action === "close-connect") closeModal();
  else if (action === "connect-back") showChoices();
  else if (action === "logout") logout();
  else if (provider === "xaman") startXaman();
  else if (provider === "walletconnect") startWalletConnect();
  else if (provider === "passkey") startPasskeyLogin();
  else if (provider === "social-x") startSocial("x");
  else if (provider === "social-google") startSocial("google");
});

modal?.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.classList.contains("hidden")) closeModal(); });

if (new URLSearchParams(location.search).get("connect") === "1" && !document.querySelector('[data-action="logout"]')) openModal();
