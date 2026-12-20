// The installer's screens. Everything that touches the server goes through window.xt (preload.js).
"use strict";
const $ = (id) => document.getElementById(id);
const ORDER = ["welcome", "server", "site", "install", "done"];
let facts = null;
let judged = null;
let trust = null;   // fingerprint the user confirmed
let dnsTimer = null;
let result = null;

function show(name) {
  for (const s of document.querySelectorAll("[data-screen]")) s.hidden = s.dataset.screen !== name;
  const at = ORDER.indexOf(name);
  for (const li of document.querySelectorAll("#steps li")) {
    const i = ORDER.indexOf(li.dataset.step);
    li.className = i < at ? "done" : i === at ? "now" : "";
  }
  window.scrollTo(0, 0);
}
const hide = (id, on = true) => $(id).classList.toggle("hidden", on);
function errors(form, map = {}) {
  for (const n of form.querySelectorAll(".err")) n.textContent = map[n.dataset.for] || "";
}
function status(text, kind = "") { const n = $("server-status"); n.textContent = text; n.className = `status ${kind}`; }
function li(text, kind) { const n = document.createElement("li"); n.className = kind; n.textContent = text; return n; }

// --- 1. welcome --------------------------------------------------------------------------------------
let devBuild = false; // only an unpacked dev run (XT_DEV=1) may use localhost; the main process checks this again
window.xt.info().then((info) => {
  devBuild = !!info.dev;
  $("version").textContent = info.release ? `XRPL TOOLS ${info.release}` : `${info.version} (not a release build)`;
  hide("not-pinned", info.pinned);
});
$("go-server").addEventListener("click", () => { show("server"); $("host").focus(); });
$("no-server").addEventListener("click", () => window.xt.help());
for (const b of document.querySelectorAll("[data-back]")) b.addEventListener("click", () => show(b.dataset.back));

// --- 2. server ---------------------------------------------------------------------------------------
for (const r of document.querySelectorAll('input[name="auth"]')) {
  r.addEventListener("change", () => {
    const key = document.querySelector('input[name="auth"]:checked').value === "key";
    $("pw-box").hidden = key;
    $("key-box").hidden = !key;
  });
}
$("choose-key").addEventListener("click", async () => {
  const r = await window.xt.chooseKey();
  if (r.ok) { $("key-name").textContent = r.name; errors($("server-form"), {}); }
  else if (r.error) errors($("server-form"), { key: r.error });
});

async function connect(e) {
  e?.preventDefault();
  const form = $("server-form");
  errors(form);
  hide("fingerprint-box");
  hide("facts-box");
  status("Connecting…");
  $("connect").disabled = true;
  try {
    const r = await window.xt.connect({
      host: $("host").value,
      port: $("port").value,
      username: $("username").value,
      useKey: document.querySelector('input[name="auth"]:checked').value === "key",
      password: $("password").value,
      passphrase: $("passphrase").value,
      trustFingerprint: trust
    });
    if (!r.ok) {
      if (r.code === "HOST_KEY_UNKNOWN") {
        status("");
        $("fingerprint").textContent = r.fingerprint;
        hide("fingerprint-box", false);
        $("trust").focus();
        return;
      }
      if (r.field) { errors(form, { [r.field]: r.error }); status(""); }
      else status(r.error, "bad");
      return;
    }
    status("");
    facts = r.facts;
    judged = r.judged;
    showFacts();
  } finally {
    $("connect").disabled = false;
  }
}
$("server-form").addEventListener("submit", connect);
$("trust").addEventListener("click", () => { trust = $("fingerprint").textContent; hide("fingerprint-box"); connect(); });
$("distrust").addEventListener("click", () => { trust = null; hide("fingerprint-box"); status("Stopped. Check the server address with your provider.", "warn"); });

function showFacts() {
  const list = $("facts");
  list.replaceChildren(
    li(facts.name, judged.problems.some((p) => p.includes("Ubuntu")) ? "bad" : "ok"),
    li(`${facts.memMb} MB RAM, ${facts.diskMb} MB free disk`, judged.problems.some((p) => p.includes("disk")) ? "bad" : "ok"),
    ...judged.problems.filter((p) => !p.includes("Ubuntu") && !p.includes("disk")).map((p) => li(p, "bad")),
    ...judged.problems.filter((p) => p.includes("Ubuntu") || p.includes("disk")).map((p) => li(p, "bad")),
    ...judged.warnings.map((w) => li(w, "warn"))
  );
  if (facts.running) list.append(li("An install is already running on this server. Next follows it.", "warn"));
  else if (facts.installed) list.append(li(`XRPL TOOLS is already installed here (${facts.domain || "unknown domain"}). Next repairs it and keeps all data and settings.`, "warn"));
  $("facts-title").textContent = judged.ok ? "Server checked" : "This server can't be used";
  $("facts-next").hidden = !judged.ok;
  $("facts-next").textContent = facts.running ? "Follow the install" : facts.installed ? "Repair the install" : "Next";
  hide("facts-box", false);
}
$("facts-back").addEventListener("click", () => hide("facts-box"));
$("facts-next").addEventListener("click", () => {
  if (facts.running || facts.installed) return startInstall({});
  show("site");
  $("domain").focus();
});

// --- 3. domain ---------------------------------------------------------------------------------------
function siteInput() { return { domain: $("domain").value, email: $("email").value, checkin: $("checkin").checked }; }

async function checkDns() {
  clearTimeout(dnsTimer);
  const r = await window.xt.dns($("domain").value);
  if (r.ok && r.ok === true && r.domainIps && r.serverIp && r.domainIps.includes(r.serverIp)) {
    hide("dns-box");
    return startInstall(siteInput());
  }
  $("dns-domain").textContent = r.domain;
  $("dns-name").textContent = r.domain;
  $("dns-ip").textContent = r.serverIp || "(the IP address of your server)";
  $("dns-now").textContent = r.domainIps?.length ? `Now it points to ${r.domainIps.join(", ")}.` : "Now it does not point anywhere yet.";
  hide("dns-box", false);
  dnsTimer = setTimeout(checkDns, 15000);
}
$("site-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const form = $("site-form");
  const d = $("domain").value.trim();
  const m = {};
  if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(d.replace(/^https?:\/\//, "").replace(/\/.*$/, "")) && !(devBuild && d === "localhost")) m.domain = "Enter a domain such as tools.example.com.";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test($("email").value.trim())) m.email = "Enter an e-mail address for the HTTPS certificate.";
  errors(form, m);
  if (Object.keys(m).length) return;
  checkDns();
});
$("dns-check").addEventListener("click", checkDns);
$("dns-skip").addEventListener("click", () => { clearTimeout(dnsTimer); hide("dns-box"); startInstall(siteInput()); });

// --- 4. install --------------------------------------------------------------------------------------
let lastStep = null;
function addStep(text) {
  if (lastStep) lastStep.className = "ok";
  lastStep = li(text, "now");
  $("progress").append(lastStep);
}
async function startInstall(input) {
  clearTimeout(dnsTimer);
  $("progress").replaceChildren();
  $("log").textContent = "";
  lastStep = null;
  $("install-title").textContent = facts.running ? "Following the install on your server" : facts.installed ? "Repairing the install" : "Installing on your server";
  show("install");
  const r = await window.xt.install(input);
  if (!r.ok) {
    if (r.field) { show("site"); errors($("site-form"), { [r.field]: r.error }); return; }
    finished({ ok: false, error: r.error });
  }
}
window.xt.onEvent((e) => {
  if (e.event === "phase") addStep(e.text);
  else if (e.event === "step") addStep(e.title);
  else if (e.event === "connection" && e.state === "lost") { const n = li("Connection lost, trying again… The install goes on on the server.", "warn"); $("progress").append(n); }
});
window.xt.onLog((text) => {
  const pre = $("log");
  pre.textContent += text;
  if (pre.textContent.length > 200000) pre.textContent = pre.textContent.slice(-150000);
  pre.scrollTop = pre.scrollHeight;
});
window.xt.onFinished(finished);

// --- 5. done -----------------------------------------------------------------------------------------
function finished(r) {
  result = r;
  if (lastStep) lastStep.className = r.ok ? "ok" : "bad";
  show("done");
  $("done-ok").hidden = !r.ok;
  $("done-bad").hidden = r.ok;
  if (!r.ok) { $("done-error").textContent = r.error; return; }
  $("site-url").textContent = r.url;
  hide("code-box", !r.setup_code);
  hide("admin-box", !r.admin_exists);
  $("setup-code").textContent = r.setup_code || "";
}
$("site-url").addEventListener("click", (e) => { e.preventDefault(); window.xt.open(result.url); });
$("open-setup").addEventListener("click", () => window.xt.open(`${result.url}/setup#code=${result.setup_code}`));
$("open-admin").addEventListener("click", () => window.xt.open(`${result.url}/admin`));
$("copy-code").addEventListener("click", async () => {
  await navigator.clipboard.writeText(result.setup_code);
  $("copy-code").textContent = "Copied";
  setTimeout(() => { $("copy-code").textContent = "Copy code"; }, 2000);
});
$("again").addEventListener("click", () => { facts = null; trust = null; hide("facts-box"); show("server"); });
