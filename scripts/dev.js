// Development server with reload: `npm run dev`.
// Restarts src/server.js when a file under src/ or .env changes. It polls (once a second) instead of
// relying on file watchers: `node --watch` fails silently when the system is out of inotify watches
// (ENOSPC, common next to an IDE), and then the app quietly keeps running old code.
// Views need no restart: EJS reads templates on every request outside production.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { packageKeys } from "../src/registry/package_keys.js";
import { runModuleRequest } from "../src/modules/updater.js";
import { appHooks, run } from "../src/modules/updater_hooks.js";
import { modulesDir } from "../src/modules/store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WATCH = [path.join(ROOT, "src"), path.join(ROOT, ".env")];
const POLL_MS = 1000;
const STOP_TIMEOUT_MS = 8000;

function snapshot() {
  const parts = [];
  const walk = (p) => {
    let st;
    try { st = fs.statSync(p); } catch { return; }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p).sort()) walk(path.join(p, name));
    } else {
      parts.push(`${p}:${st.size}:${st.mtimeMs}`);
    }
  };
  WATCH.forEach(walk);
  return parts.join("|");
}

let child = null;
let stopping = false;

function start() {
  child = spawn(process.execPath, ["--dns-result-order=ipv4first", "src/server.js"], { cwd: ROOT, stdio: "inherit" });
  child.on("exit", (code, signal) => {
    if (!stopping && !restarting) console.log(`[dev] server exited (${signal || code}); waiting for a change to restart`);
    child = null;
  });
}

let restarting = false;
async function restart() {
  restarting = true;
  console.log("[dev] change detected, restarting…");
  if (child) {
    const c = child;
    const exited = new Promise((resolve) => c.once("exit", resolve));
    c.kill("SIGTERM");
    const timer = setTimeout(() => c.kill("SIGKILL"), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(timer);
  }
  start();
  restarting = false;
}

// The Coding Agent's service on localhost. On a server the root updater timer does this part (deploy/bin/xrpl-tools,
// agent_service_run): it reads the module's request, installs the pinned tools, starts or stops the service and
// writes its status. Here it runs as your own user, in the same sandbox.
const UPDATES = path.join(ROOT, ".dev", "updates");
const AGENT_REQUEST = path.join(UPDATES, "request", "agent.json");
const AGENT_STATUS = path.join(UPDATES, "status", "agent.json");
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
let agent = null;
let agentBusy = false;

function agentStatus(state, message = "") {
  fs.mkdirSync(path.dirname(AGENT_STATUS), { recursive: true });
  fs.writeFileSync(AGENT_STATUS, JSON.stringify({ state, message, at: new Date().toISOString() }) + "\n");
}

async function startAgent() {
  agentStatus("installing");
  console.log("[dev] coding agent: checking the pinned tools (.dev/agent-tools)…");
  const code = await new Promise((resolve) => {
    const p = spawn("bash", ["deploy/agent/install-tools.sh", ".dev/agent-tools"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
    p.once("error", () => resolve(1));
    p.once("exit", resolve);
  });
  if (code !== 0) return agentStatus("failed", "The coding agents could not be downloaded.");
  if (stopping) return;
  const a = spawn(process.execPath, ["--dns-result-order=ipv4first", "src/agent/daemon.js"], { cwd: ROOT, stdio: "inherit" });
  agent = a;
  a.once("exit", (c) => {
    if (agent !== a) return;
    agent = null;
    if (!stopping) agentStatus("failed", `The agent service ended (${c}).`);
  });
  agentStatus("active");
}

async function stopAgent() {
  const a = agent;
  agent = null;
  if (!a) return;
  const exited = new Promise((resolve) => a.once("exit", resolve));
  a.kill("SIGTERM");
  await exited;
}

async function agentTick(force = false) {
  if (agentBusy || stopping || process.env.UPDATES_DIR) return;
  agentBusy = true;
  try {
    const action = readJson(AGENT_REQUEST)?.action;
    if (action) fs.rmSync(AGENT_REQUEST, { force: true });
    if (action === "disable") {
      await stopAgent();
      agentStatus("inactive");
    } else if (action === "enable" || force) {
      await stopAgent();
      await startAgent();
    }
  } finally {
    agentBusy = false;
  }
}

// Module installs on localhost: the same code as on a server (scripts/module-updater.js), as your own user.
let modulesBusy = false;
async function moduleTick() {
  if (modulesBusy || stopping || process.env.UPDATES_DIR || !fs.existsSync(path.join(UPDATES, "request", "modules.json"))) return;
  modulesBusy = true;
  try {
    fs.mkdirSync(path.join(UPDATES, "status"), { recursive: true });
    const own = dotenv.config({ path: path.join(ROOT, ".env"), processEnv: {}, quiet: true }).parsed || {};
    const s = await runModuleRequest({
      paths: { modulesDir: modulesDir(), requestFile: path.join(UPDATES, "request", "modules.json"), statusFile: path.join(UPDATES, "status", "modules.json"), loadedFile: path.join(UPDATES, "modules-loaded.json") },
      keys: packageKeys(process.env.PACKAGE_PUBLIC_KEYS || own.PACKAGE_PUBLIC_KEYS),
      hooks: appHooks({ app: (args, opts) => run(process.execPath, args, { cwd: ROOT, env: process.env, ...opts }), restart })
    });
    if (s) console.log(`[dev] module ${s.id}: ${s.action} ${s.state}. ${s.message}`);
  } catch (err) {
    console.error(`[dev] module request failed: ${err.message}`);
  } finally {
    modulesBusy = false;
  }
}

let last = snapshot();
setInterval(() => {
  if (restarting || stopping) return;
  agentTick();
  moduleTick();
  const now = snapshot();
  if (now !== last) {
    last = now;
    restart();
    if (agent) agentTick(true);
  }
}, POLL_MS);

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    stopping = true;
    agent?.kill("SIGTERM");
    if (!child) process.exit(0);
    child.once("exit", () => process.exit(0));
    child.kill(sig);
  });
}

start();
// The module was active when the last dev session ended: start its service again.
if (["active", "installing"].includes(readJson(AGENT_STATUS)?.state)) agentTick(true);
