// XRPL TOOLS Installer (Windows): a window that installs XRPL TOOLS on the user's own Ubuntu server over SSH.
// The page has no Node access (sandbox, context isolation); it talks to this process through a fixed list of
// commands (preload.js). Passwords and keys stay in this process's memory and are dropped after the install.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, ipcMain, dialog, shell, session: electronSession } = require("electron");
const { Session, HostKeyError } = require("./ssh");
const ins = require("./installer");
const { release } = require("./release");

app.enableSandbox();
let win = null;
let ssh = null;      // current Session
let login = null;    // { host, port, username, password?, privateKey?, passphrase? } while connected
let facts = null;
let installing = false;

const knownFile = () => path.join(app.getPath("userData"), "known-servers.json");
function knownServers() { try { return JSON.parse(fs.readFileSync(knownFile(), "utf8")); } catch { return {}; } }
function remember(key, data) {
  const all = knownServers();
  all[key] = { ...(all[key] || {}), ...data, saved_at: new Date().toISOString() };
  fs.mkdirSync(path.dirname(knownFile()), { recursive: true });
  fs.writeFileSync(knownFile(), JSON.stringify(all, null, 2), { mode: 0o600 });
}
const serverKey = (l) => `${l.username}@${l.host}:${l.port || 22}`;

function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }
const fail = (err) => ({ ok: false, error: err?.message || String(err), code: err?.code || "ERROR", fingerprint: err?.fingerprint, known: err?.known });

async function openSession(trustFingerprint) {
  const known = knownServers()[serverKey(login)]?.fingerprint;
  const s = new Session({ ...login, knownFingerprint: known, trustFingerprint });
  await s.connect();
  if (!known) remember(serverKey(login), { fingerprint: s.fingerprint, host: login.host, port: login.port || 22, username: login.username });
  return s;
}

function handlers() {
  ipcMain.handle("xt:info", () => ({
    version: app.getVersion(),
    release: release.version || null,
    pinned: !!release.install_sha256,
    dev: devMode,
    servers: Object.values(knownServers()).map((s) => ({ host: s.host, port: s.port, username: s.username, domain: s.domain || "" }))
  }));

  ipcMain.handle("xt:choose-key", async () => {
    const r = await dialog.showOpenDialog(win, { title: "Choose your SSH private key", properties: ["openFile", "showHiddenFiles"] });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    const file = r.filePaths[0];
    const stat = fs.statSync(file);
    if (stat.size > 64 * 1024) return { ok: false, error: "This is not an SSH key file." };
    const text = fs.readFileSync(file, "utf8");
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return { ok: false, error: "This is not a private SSH key (it should start with -----BEGIN … PRIVATE KEY-----)." };
    pendingKey = text;
    return { ok: true, name: path.basename(file) };
  });

  ipcMain.handle("xt:connect", async (e, input) => {
    if (installing) return { ok: false, error: "An install is running." };
    const bad = ins.checkServerInput(input || {});
    if (bad) return { ok: false, ...bad };
    ssh?.end();
    login = {
      host: String(input.host).trim().toLowerCase(),
      port: Number(input.port || 22),
      username: String(input.username).trim(),
      password: input.useKey ? undefined : String(input.password || ""),
      privateKey: input.useKey ? pendingKey : undefined,
      passphrase: input.useKey ? String(input.passphrase || "") || undefined : undefined
    };
    if (input.useKey && !pendingKey) return { ok: false, field: "key", error: "Choose your key file." };
    if (!input.useKey && !login.password) return { ok: false, field: "password", error: "Enter the password of the server." };
    try {
      ssh = await openSession(input.trustFingerprint || undefined);
      facts = await ins.readServer(ssh);
      const judged = ins.judgeFacts(facts);
      return { ok: true, fingerprint: ssh.fingerprint, facts, judged };
    } catch (err) {
      if (err instanceof HostKeyError) return fail(err);
      return fail(err);
    }
  });

  ipcMain.handle("xt:dns", async (e, domain) => {
    const d = ins.cleanDomain(domain);
    const r = await ins.checkDns(d, login?.host || "");
    return { ok: true, domain: d, ...r };
  });

  ipcMain.handle("xt:install", async (e, input) => {
    if (!ssh?.connected || !facts) return { ok: false, error: "Connect to your server first." };
    if (installing) return { ok: false, error: "An install is running." };
    const judged = ins.judgeFacts(facts);
    if (!judged.ok) return { ok: false, error: judged.problems.join(" ") };
    const repair = facts.installed && !facts.running;
    const follow = facts.running;
    if (!repair && !follow) {
      const bad = ins.checkSiteInput(input || {}, { allowLocalhost: devMode });
      if (bad) return { ok: false, ...bad };
    }
    installing = true;
    run({ repair, follow, judged, input: input || {} }).finally(() => { installing = false; });
    return { ok: true, repair, follow };
  });

  ipcMain.handle("xt:open", (e, url) => {
    let u;
    try { u = new URL(String(url)); } catch { return false; }
    if (!/^https?:$/.test(u.protocol)) return false;
    shell.openExternal(u.toString());
    return true;
  });

  ipcMain.handle("xt:help", () => { shell.openExternal("https://github.com/goldbrand77/xrpl-tools-pro/blob/main/docs/INSTALL.md"); return true; });
}

let pendingKey = null;
const devMode = !app.isPackaged && process.env.XT_DEV === "1";

async function run({ repair, follow, judged, input }) {
  try {
    if (!follow) {
      send("xt:event", { event: "phase", text: "Downloading XRPL TOOLS" });
      const localScript = devMode && process.env.XT_INSTALL_SH;
      const script = localScript ? fs.readFileSync(process.env.XT_INSTALL_SH) : await ins.fetchInstallScript(release);
      const extra = devMode && process.env.XT_INSTALL_ARGS ? process.env.XT_INSTALL_ARGS.split(" ").filter(Boolean) : [];
      const version = localScript ? undefined : release.version;
      const args = ins.installArgs({ domain: input.domain, email: input.email, checkin: input.checkin !== false, repair, version, extra });
      send("xt:event", { event: "phase", text: "Starting the install on your server" });
      await ins.startInstall(ssh, { script, sudo: judged.sudo, args });
    }
    const last = await ins.follow(ssh, {
      sudo: judged.sudo,
      onLog: (text) => send("xt:log", text),
      onEvent: (ev) => send("xt:event", ev),
      reconnect: async () => { ssh?.end(); ssh = await openSession(); return ssh; }
    });
    if (last?.event === "done") {
      remember(serverKey(login), { domain: ins.cleanDomain(input.domain || facts.domain || ""), url: last.url });
      send("xt:finished", { ok: true, url: last.url, setup_code: last.setup_code || null, admin_exists: last.admin_exists === true });
    } else {
      send("xt:finished", { ok: false, error: last?.message || "The install stopped. The log shows why." });
    }
  } catch (err) {
    send("xt:finished", { ok: false, error: err.message });
  } finally {
    // The secrets are not needed any more.
    if (login) { login.password = undefined; login.privateKey = undefined; login.passphrase = undefined; }
    pendingKey = null;
    ssh?.end();
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 940,
    height: 720,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: "#0b0f14",
    title: "XRPL TOOLS Installer",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged
    }
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(() => {
  // Nothing from the network inside the window: only the app's own files.
  electronSession.defaultSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith("file://") && !details.url.startsWith("devtools://") }));
  electronSession.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(false));
  handlers();
  createWindow();
});
app.on("window-all-closed", () => { ssh?.end(); app.quit(); });
